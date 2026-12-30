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

`draft-team` 从已写好、[建议生成](suggest.md)或[从样例合成](synthesis.md)的工作流开始。它通过 MCP 检查依赖图和参数，将相同来源、提供方和读写属性的工具归到同一个角色。分析步骤不会调用业务工具。两行不同的颜色经排序去重后，统计应返回 `{"uniqueLines":"2","utf8Bytes":"9"}`，包含两个换行符。

生成的第一组拥有 `sort_unique`，只接收 `input.text`。第二组拥有 `wc_lines` 和 `wc_bytes`，只接收 `unique.text`。角色名可以手动改为易读的名称，见[可直接使用的样例](../examples/teams/line-review.json)。`team-plan` 用真实子进程检查配置，显示职责、交接字段、依赖和版本。只输出计划，不执行步骤。

| 发布方式 | 谁可见什么 | 合适的用法 |
| --- | --- | --- |
| `config --team 文件` | 客户端只看到一个组合工具，工具名由团队文件名去掉 `.json`、将连字符改为下划线得出 | 对外提供固定步骤与字段交接 |
| `agent-config 文件 --role 角色名` | 客户端直接看到该角色获准使用的基础工具 | 让独立 Agent 在其工具范围内自主调用 |

例如可在以上 shell 会话执行 `team_cli agent-config .any2mcp/line-review.json --role read_pack_1`。只把该角色的启动配置交给对应的受信任客户端。**独立配置允许其持有人自行提供输入**。需要强制数据来源和顺序时，只交付组合工具，不分发直接写入角色的配置。

## 带写入的协作

```sh
npm run team
```

[笔记示例](../examples/team.mjs)先在本机网页示范一次，再从 OpenAPI 学习只读标题接口。[研究角色](../examples/teams/reading-note.json)接收主题，写入角色只接收生成的标题和调用者提供的请求编号。两个新主题在独立 MCP 会话中提交，再重启一次并复用首次请求编号。示例独立读回持久化列表，检查示范之外恰好有两条新增笔记。

该文件要求启用 [`--write-journal`](journal.md)。同一个写入意图在重试时需要保留日志目录、原工具版本、参数与编号。结果未知时先到业务系统核对，协调器不会自动重试或补偿。

## 校验与边界

- 一个团队包含 2 到 8 个角色，沿用最多 64 步的[工作流限制](workflows.md)。自动分组超界时可以手动编排。每个工具恰属一个角色，不能有未使用的工具。每个角色的 `receives` 必须精确列出从调用者或其他角色传入的字段，角色内部中间字段无需重复列出。
- 协调器按角色启动不同 stdio MCP 进程。每个进程只注册所分配的工具，使用按需缩减的来源授权、`--only` 和工具指纹。每步重新检查工具目录，调用只传递步骤指定的参数。外部只能取得声明的输出。
- `config --team` 生成的 `--pin` 覆盖团队名、流程、角色和所分配工具的版本，也绑定写入日志目录。文件改变后应重新审核并生成配置。手动调用 `--team` 未传 `--pin` 时使用当前文件。版本摘要用于识别变化，不能替代对文件来源和本机账户的信任。
- 命令行的授权是上限，文件无法授予未开放的工具。`--team` 使用基础目录，不能和 `--workflow` 或 `--readback` 同时发布。计划中仅最后一步可写，仍需明确的来源与写权限。
- 所有进程使用同一操作系统账户，共享本机文件访问权限。角色间的限制作用于 MCP 调用和受控交接。掌握本机文件、可执行程序或启动参数的用户仍能修改策略。不要把它用于隔离互不信任的租户。

[集成测试](../test/team.test.mjs)覆盖角色目录、未授权调用、漏报和多报字段、版本变化、读失败、写后确认丢失和重启重试。
