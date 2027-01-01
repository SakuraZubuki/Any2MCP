# 把一个工作流分给多个 Agent

工作流决定执行顺序和字段映射。团队文件还规定每个工具归哪个角色、允许哪些字段跨角色传递。可以把团队当成一个组合工具交付，也可以导出单个角色的 MCP 启动配置。运行时采用确定性调度，不需要启动语言模型。

## 生成团队

已安装 Node 和依赖后，下面的例子使用本机的 `sort` 与 `wc`。需要尚未创建的输出路径。

```sh
npm run build
node dist/cli.js learn-kit --out .any2mcp/team-kit
team_cli() {
  node dist/cli.js "$@" --tools .any2mcp/team-kit --allow-pack sort --allow-pack wc
}
team_cli draft-team examples/workflows/line-review.json --out .any2mcp/line-review.json
team_cli team-plan .any2mcp/line-review.json
team_cli call line_review '{"text":"red\nblue\nred\n"}' --team .any2mcp/line-review.json
team_cli config --team .any2mcp/line-review.json
```

`draft-team` 从已写好、[建议生成](suggest.md)或[从样例合成](synthesis.md)的工作流开始。它通过 MCP 检查依赖图和参数，将相同来源、提供方和读写属性的工具归到同一个角色。原生测试面板按源码摘要分开，文本程序按批准的配置摘要分开。分析步骤不会调用业务工具。两行不同的颜色经排序去重后，统计应返回 `{"uniqueLines":"2","utf8Bytes":"9"}`，包含两个换行符。

生成的第一组拥有 `sort_unique`，只接收 `input.text`。第二组拥有 `wc_lines` 和 `wc_bytes`，只接收 `unique.text`。角色名可以手动改为易读的名称，见[可直接使用的样例](../../examples/teams/line-review.json)。`team-plan` 用真实子进程检查配置，显示职责、交接字段、依赖和版本。只输出计划，不执行步骤。

| 发布方式                          | 谁可见什么                                                                       | 合适的用法                          |
| --------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------- |
| `config --team 文件`              | 客户端只看到一个组合工具，工具名由团队文件名去掉 `.json`、将连字符改为下划线得出 | 对外提供固定步骤与字段交接          |
| `agent-config 文件 --role 角色名` | 客户端直接看到该角色获准使用的基础工具                                           | 让独立 Agent 在其工具范围内自主调用 |

例如可在以上 shell 会话执行 `team_cli agent-config .any2mcp/line-review.json --role read_pack_1`。只把该角色的启动配置交给对应的受信任客户端。启用团队回读后，受核验的写入角色不能单独导出。**独立配置允许其持有人自行提供输入**。需要强制数据来源和顺序时，只交付组合工具，不分发直接写入角色的配置。

## 带写入的协作

```sh
node examples/team.mjs
```

[笔记示例](../../examples/team.mjs)先在本机网页示范一次，再从 OpenAPI 学习只读标题接口。[研究角色](../../examples/teams/reading-note.json)接收主题，写入角色只接收生成的标题和调用者提供的请求编号。两个新主题在独立 MCP 会话中提交，再重启一次并复用首次请求编号。示例独立读回持久化列表，检查示范之外恰好有两条新增笔记。

该文件要求启用 [`--write-journal`](../maintenance/journal.md)。同一个写入意图在重试时需要保留日志目录、原工具版本、参数与编号。结果未知时先到业务系统核对，协调器不会自动重试或补偿。

## 由第三个角色独立核验写入

`node examples/team-readback.mjs` 在本机启动标题服务、活动日程网页和独立查询服务。临时目录中有三项工具。协调器通过三个独立的 stdio MCP 进程运行它们。每个角色有自己的工具白名单、来源授权和版本锁。[演示](../../examples/team-readback.mjs)从两个新客户端提交同一意图，首次返回 `verified`，第二次返回 `already_present`。教学结束后，实际新增一场活动，共查询三次。

[完整团队文件](../../examples/teams/verified-session.json)保留写工作流，在 `roles` 中增加独立的 `checker`，并在团队顶层增加 `readback`。

```json
{
  "observer": "find_session",
  "lookup": { "session": "title" },
  "presence": { "field": "state", "present": "found", "absent": "missing" },
  "match": { "title": "title", "presenter": "owner", "track": "track" }
}
```

这里的映射右侧引用**最终写工具的实参名**，可以使用上游步骤生成的值。协调器将 `lookup.session` 解析为写入参数 `title` 的来源 `lookup.title`。它只把这个标题发给查询服务。观察角色返回真实记录，协调器再用写入参数核对讲者、轨道和标题。

| 角色      | 工具           | `receives` 必须列出的来源                                         |
| --------- | -------------- | ----------------------------------------------------------------- |
| `editor`  | `make_title`   | `input.topic`                                                     |
| `writer`  | `schedule`     | `lookup.title`、`input.speaker`、`input.track`、`input.requestId` |
| `checker` | `find_session` | `lookup.title`                                                    |

### 审查并运行

1. 从已有写工作流和角色表开始。写入和观察各独占一个角色、一个工具。观察工具不能再出现在普通步骤中。角色总数为 3 至 8。新增观察角色的 `receives` 必须精确列出查询键的来源。常量不能用作查找键。
2. 使用 `--write-journal` 指定所有协调器共享的日志目录。工作流的 `input.requestId` 只允许直接传给末步 `requestId`。原工作流输出只引用末步，并以原名保留 `delivery`。外部组合工具的实际输出收窄为 `status` 和 `confirmation`，即使动作未执行也能准确报告状态。
3. 在已有工具目录中，用原有来源与写授权运行 `team-plan <团队文件>`。检查 `roles`、`steps`、`readback.lookup`、`readback.match` 和最终输出。规划不会调用业务工具。确认后用相同权限运行 `config --team <团队文件>`。生成的版本锁覆盖工作流、观察规则、工具版本与日志路径。
4. `--team` 读取团队内的回读规则，不再传外层 `--readback`。没有回读规则的团队维持原有输出。`draft-team` 默认生成基础分工。提供已审核的独立回读文件时，可自动接入观察角色。

### 如何判断结果

只有预查明确返回缺失并回显正确主键，协调器才会调用一次写工具。预查失败、状态未知或已有记录冲突都会停止。收到当前确认且写后回读一致时返回 `verified`，写前已存在且一致时返回 `already_present`。如果确认丢失，观察进程仍会独立查询。读回一致时返回 `observed_without_confirmation`，不修改未决日志。写后查询异常或字段不符时返回 `READBACK_UNCERTAIN`，即使已有网页确认也一样。

出现不确定结果时，请先核对目标系统和[请求日志](../maintenance/journal.md)。不要为同一意图更换请求 ID。请求日志覆盖写入工具，重启后上游只读步骤仍会重新计算。跨服务查询与写入没有事务锁，其他写入者和缓存仍可能影响结果。详细规则见[独立回读](../maintenance/readback.md)。

## 校验与边界

- 一个团队包含 2 到 8 个角色，沿用最多 64 步的[工作流限制](workflows.md)。自动分组超界时可以手动编排。每个工具恰属一个角色，不能有未使用的工具。每个角色的 `receives` 必须精确列出从调用者或其他角色传入的字段，角色内部中间字段无需重复列出。
- 协调器按角色启动不同 stdio MCP 进程。每个进程只注册所分配的工具，使用按需缩减的来源授权、`--only` 和工具指纹。每步重新检查工具目录，调用只传递步骤指定的参数。原生 AppKit 工具只向所属角色转发与工具摘要相符的 `--allow-native` 源文件，其他角色不继承该授权。外部只能取得声明的输出。
- `config --team` 生成的 `--pin` 覆盖团队名、流程、角色和所分配工具的版本，也绑定写入日志目录。文件改变后应重新审核并生成配置。手动调用 `--team` 未传 `--pin` 时使用当前文件。版本摘要用于识别变化，不能替代对文件来源和本机账户的信任。
- 命令行的授权是上限，文件无法授予未开放的工具。`--team` 使用基础目录，不能和 `--workflow` 或 `--readback` 同时发布。计划中仅最后一步可写，仍需明确的来源与写权限。
- 所有进程使用同一操作系统账户，共享本机文件访问权限。角色间的限制作用于 MCP 调用和受控交接。掌握本机文件、可执行程序或启动参数的用户仍能修改策略。不要把它用于隔离互不信任的租户。

[团队回读测试](../../test/team-readback.test.mjs)覆盖查询失败、确认丢失、业务字段偏差与日志重启。[原生来源测试](../../test/team-native.test.mjs)检查来源按角色分配。[基础集成测试](../../test/team.test.mjs)覆盖角色目录、未授权调用、漏报和多报字段、版本变化、读失败、写后确认丢失和重启重试。

## 由工作流和规则自动生成三角色配置

假定运行中的日程应用已有 `make_title`、`schedule` 和 `find_session` 三个授权工具，可用下列命令组合现有写流程与[单项写入的回读规则](../../examples/readback/ensure-session.json)。将 `TITLE_ORIGIN`、`PLANNER_ORIGIN`、`READER_ORIGIN` 设为三个已知来源，清单放在 `.any2mcp/session-tools`。

```sh
node dist/cli.js draft-team session-workflow.json \
  --readback examples/readback/ensure-session.json \
  --tools .any2mcp/session-tools --out .any2mcp/verified-session.json \
  --allow-origin "$TITLE_ORIGIN" --allow-origin "$PLANNER_ORIGIN" \
  --allow-origin "$READER_ORIGIN" --allow-write schedule \
  --write-journal .any2mcp/session-journal
```

`session-workflow.json` 的内容可以取自[示例团队文件](../../examples/teams/verified-session.json)中的 `workflow` 对象。回读文件里的 `action` 必须是末步同名工具。生成器将查询键追溯到实际来源，补上 `checker` 角色，通过真实的独立 MCP 进程检查各个角色的目录与规则。检查失败时不会写入草案，也不会执行写操作。`--readback` 在生成时最多传入一个文件，运行已生成的团队只需要 `--team` 和相应授权。
