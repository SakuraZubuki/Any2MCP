# 提交前后独立回读

网页显示“已保存”时，服务器里的讲者或场次可能仍然有误。反过来，服务器已完成提交时，网页也可能没显示确认。`--readback` 把一个已授权写动作和一个只读查询组合成一个 MCP 工具，分别报告是否收到确认、当前能否查到符合预期的记录。

适合“缺少才新增”的操作，要求应用能按稳定主键精确查询。存在冲突时不会覆盖记录。

## 用临时应用复现

在具备项目浏览器环境的机器上，从仓库根目录运行以下命令。

```sh
npm run build
node examples/readback/demo.mjs
```

[演示脚本](../../examples/readback/demo.mjs)在本机启动日程网页与独立查询服务。两次教学提交后，脚本通过两个独立的 MCP 客户端请求同一场会议。第一次调用先查、提交、再查。第二次发现记录已存在。统计只包含教学结束后的业务操作。

```json
{
  "first": { "status": "verified", "confirmation": "received" },
  "again": { "status": "already_present", "confirmation": "not_called" },
  "observations": 3,
  "submissions": 1
}
```

查询服务通过另一条 GET 请求读取日程集合。它只接收会议标题，讲者和轨道必须从存储记录中读取。多条同名记录会让查询失败。实验结束后关闭服务并清理临时文件。

## 定义回读规则

[ensure-session.json](../../examples/readback/ensure-session.json) 组合浏览器动作 `schedule` 和[独立查询](../../examples/readback/observer.openapi.json) `find_session`。

```json
{
  "version": 1,
  "action": "schedule",
  "observer": "find_session",
  "lookup": { "session": "title" },
  "presence": { "field": "state", "present": "found", "absent": "missing" },
  "match": { "title": "title", "presenter": "owner", "track": "track" }
}
```

- `action` 指向已授权的写工具。对外工具沿用它的输入契约。文件名去掉 `.json`，连字符改为下划线，得到 `ensure_session`。重名或覆盖底层工具名会阻止启动。
- `observer` 必须明确声明只读，并提供可校验的结构化输入和输出。它应查询实际目标，能够区分唯一记录、明确缺失和读取失败。
- 两个映射的左侧都是查询工具的字段，右侧都是写动作的原始输入名。`lookup` 把 `title` 传给查询参数 `session`。`match` 逐项核对返回值，例如将 `presenter` 与原始 `owner` 精确比较。未列入 `match` 的业务字段不会被核验。
- `lookup` 可以指定复合主键，每个主键都必须出现在 `match` 中并由观察端回显。映射不能为空，映射来源必须是必填输入，同一映射内不可重复。空白字符串不能用作主键。保留字段 `requestId` 不会传给观察端。
- `presence.field` 是必填状态字段，两个标记必须不同且符合该字段契约，可用字符串或布尔值。状态字段不得兼作比对字段。返回缺失时必须回显正确的主键，其他待比对字段须为空字符串或省略可选字段。没有结果的 HTTP 404、超时、未知状态、错误主键和自相矛盾的数据都会阻止写入。

本例两种有效响应分别如下。

```json
{ "state": "missing", "title": "Readback design", "presenter": "", "track": "" }
```

```json
{ "state": "found", "title": "Readback design", "presenter": "Lin", "track": "systems" }
```

## 连接自己的工具目录

已有这两个工具时，将 `TOOLS`、`APP`、`LOOKUP`、`JOURNAL` 分别设置为工具目录、写入网页源、查询服务源、持久化日志目录。两个源均须为各自授权的完整本机源。先用 `list` 确认对外目录，也可将它换为 `config` 生成 MCP 客户端配置。

```sh
node dist/cli.js list --tools "$TOOLS" \
  --allow-origin "$APP" --allow-origin "$LOOKUP" --allow-write schedule \
  --only schedule --only find_session --write-journal "$JOURNAL" \
  --readback examples/readback/ensure-session.json
```

同一组参数可配合 `call ensure_session '<JSON>'` 使用。输入含 `title`、`owner`、`track`，启用日志时还需为每个独立意图生成一个唯一的 `requestId`。`--readback` 可重复。只向客户端公开声明过的组合工具，底层写动作和观察工具均不可直接调用。所有声明需在启动时通过角色、授权、字段与约束校验。组合工具仍标记为写入工具。

如需多个步骤，可将 `action` 的值替换为内联的完整[工作流 JSON](../workflows/workflows.md)。只允许最后一步写入一次。映射始终引用工作流原始输入，请选择经过转换后仍能精确比对的字段。启用日志时需把 `input.requestId` 直接且仅传给末步的 `requestId`，并将末步的 `delivery` 以原名放入工作流输出。外层 `--workflow` 与 `--readback` 互斥。

## 结果与重试

| 观察结果                         | 对外状态                        | 确认状态                                                |
| -------------------------------- | ------------------------------- | ------------------------------------------------------- |
| 写前已存在且字段相符             | `already_present`               | `not_called`，本次没有调用写工具                        |
| 写工具返回当前确认，写后核对相符 | `verified`                      | `received`                                              |
| 未收到当前确认，但写后核对相符   | `observed_without_confirmation` | `unknown`，或 `prior_confirmation` 表示日志只有历史确认 |

- 写前发现记录不符时报 `READBACK_CONFLICT`。查询失效或无法判断存在性时报 `READBACK_UNAVAILABLE`。两种情况都不会执行写动作。
- 写后读取失败、仍不存在或任一比对字段不符时报 `READBACK_UNCERTAIN`，即使写工具已确认也一样。错误只含固定状态和确认类别。没有自动重试。先检查实际记录和[写入日志](journal.md)，不要为同一意图更换请求 ID。
- 进程内从第一次查询到最终核验只允许一项调用，重叠调用返回 `READBACK_BUSY`。跨进程或重启后，建议使用共享的 `--write-journal` 和同一请求 ID。回读不会把日志中的未决状态改成已确认。写前已存在时不会创建或校验日志槽。
- 两次查询和写入没有跨服务事务锁。其他写入者、缓存和延迟可见性仍可能影响判断，尤其在未启用日志或使用不同请求 ID 时。应用自身应约束主键唯一性。回读只能证明查询时可见的字段状态，无法证明是谁完成了写入或状态将持续多久。

## 把观察工具交给独立团队角色

运行 `node examples/team-readback.mjs` 可复现三个独立 MCP 进程间的核验。与本页的单个组合工具共用同一套存在性判断、字段比对和确认状态。团队使用 `--team` 和文件内部的 `readback` 声明，写动作由原工作流最后一步指定。

[团队样例](../../examples/teams/verified-session.json)的查询键来自上游编辑角色生成的会议标题。团队模式中，映射右侧指向最终写入参数。独立观察角色只收到查找键，协调器本地比对其余业务字段。该模式需要共享的 `--write-journal`。详见[团队分工与审核](../workflows/teams.md)。
