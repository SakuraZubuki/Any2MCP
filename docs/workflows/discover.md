# 从起点和终点自动发现流程

有一张票号和正确展厅的对照表，另外有几份数据文件、一个网页和获准使用的查询程序。`discover` 从这些来源中选择可解释示范的最短只读流程，推断每一步应读取哪一列、将什么值交给下一个程序。生成的 MCP 只公开一个业务工具。

本文介绍单输入、单输出的线性发现。多字段任务会自动使用[分支发现](graph-discovery.md)，支持一次取多列、同一数据源用多个键查询和多参数工具。也可显式指定 `"topology":"graph"`。

## 两分钟看懂补充示范

在仓库根目录安装依赖。需要 Node.js 20.19+、npm 和 Chrome 或 Playwright Chromium。每次使用新的输出目录。

```sh
npm ci --ignore-scripts
npm run build
node examples/routes/window.mjs --out .any2mcp/visitor
```

1. 检查右侧列出的四个合成文件。点击「自动发现并验证」。两份分区表都能解释 T16 和 T27，系统会列出两条流程。此时没有发布任何工具。页面不会显示模型猜出的答案。
2. 点击「补充这条示范」。窗口显示来自合成参考票据的提示。给 T50 填入「星空厅」，再次验证。补充的训练行放在两个验收样本之前。
3. 试 `T61`，应得到「雪松厅」。这个输入没有参与流程选择。再试不存在的 `T00`，错误时页面清空前一笔答案。
4. 关闭窗口。检查 `.any2mcp/visitor/bundle/mcp.json`，再将其中的条目交给支持 stdio 的客户端。它只需要票号，不接受文件路径、列号或命令。实际授权列表里没有落选的 `alternate.tsv`。

使用自己的数据时，可以重复提供 `--file` 和 `--page`，或指定一份 `--spec` 文档、`--origin` 和逐项 `--candidate`。例如把下面三个文件换成已确认可用的本地快照。表单为空时可先照 [find.json](../../examples/routes/find.json) 输入四对值。

```sh
node examples/routes/window.mjs --out .any2mcp/my-fair \
  --file examples/routes/halls.json --file examples/routes/tickets.csv \
  --file examples/routes/sections.tsv
```

自选来源默认不会把枚举出的候选键显示在窗口。允许时加 `--suggest-keys`。`--icu icu_upper` 等参数可以批准 ICU 文本操作接收不同候选的中间值。自选模式至少要有一份文件、页面或文档。授权在启动时给出。窗口不能临时改路径、指定程序或追加授权。只使用已经审阅过的非敏感输入。

## 不打开窗口

以下仅使用本地文件。文件顺序刻意打乱，没有提供列号、步骤名和中间值。

```sh
npm run build
node dist/cli.js discover examples/routes/find.json \
  --allow-dataset examples/routes/halls.json \
  --allow-dataset examples/routes/tickets.csv \
  --allow-dataset examples/routes/sections.tsv \
  --confirm-samples --confirm-handoffs --out .any2mcp/three
```

[票号表](../../examples/routes/tickets.csv)第二列查第三列，[分区表](../../examples/routes/sections.tsv)第一列查第二列，[场馆文件](../../examples/routes/halls.json)中按 `place` 取 `hall`。服务配置为 `.any2mcp/three/mcp.json`。在新的 MCP 客户端调用 `locate_hall`，传 `{"ticket":"T50"}`，得到 `{"hall":"星空厅"}`。

若希望试一次多解，在命令里增加 `--allow-dataset examples/routes/alternate.tsv --suggest-keys` 并选择新目录。`ambiguous` 响应会列出候选和建议，CLI 退出码为 2，目标目录保持不存在。把 `{"input":{"ticket":"T50"},"output":{"hall":"星空厅"}}` 插在 T38 之前再运行。只有在能独立确认正确答案时才将建议输入加入训练。

## 让真实软件完成中间操作

```sh
node examples/routes/demo.mjs --out .any2mcp/mixed --live
```

还需可信的本机 [ICU uconv](../tools/icu.md)。不传 `--live` 时运行完整验收后退出。示例启动自己的 HTTP 服务，使用本机真实浏览器和 ICU。模拟目录按合成数据返回 HTML 和 JSON。`request.json` 的来源顺序为 OpenAPI、转小写、网页表格、转大写、CSV。给出的答案和上一例完全相同，这次网页只接受大写分区。

| 顺序 | 学习出的操作 | 以 T50 为例 |
| --- | --- | --- |
| 1 | 文件第 2 列查第 3 列 | `T50 → star-park` |
| 2 | 真正调用 `icu_upper` | `star-park → STAR-PARK` |
| 3 | 网页第 2 列查第 1 列 | `STAR-PARK → H64` |
| 4 | `current_halls` 的 `code` 查 `tag` | `H64 → 星空厅` |

[脚本](../../examples/routes/demo.mjs)先查 T50，再模拟缺行和表头变更，恢复后查 T61。随后用保存的示范运行 `refresh`，关闭旧服务，按 `task.json` 启动独立客户端查 T72、T83 和 T94。这个示例的 `task.json` 会临时重启同端口的测试服务，一次只打开一个。原始 `bundle/mcp.json` 需要保持测试服务在线。用户自选来源不会启动模拟服务。

## 声明和授权

`version` 为 1。`name` 为合法工具名。`examples` 有 4 到 12 行，各含单个字符串字段的 `input` 和 `output`。各行使用同样的字段名和不同的输入。训练输出应有变化。`sources` 是无序数组，包含 1 到 16 项，可混合下列类型。

| 来源 | 声明字段 | 命令行批准方式 |
| --- | --- | --- |
| [六种文件](../files/dataset-examples.md#跨文件查找) | `kind: dataset`，可选 `snapshot` 指定 SHA-256。不写则覆盖全部批准的文件 | 每个文件各传一次 `--allow-dataset` |
| [静态网页表格](../web/table.md#路线发现) | `kind: table`、`url` | `--allow-origin` 和 `--confirm-read` |
| [OpenAPI 数组](../api/spec-examples.md#路线查询视图) | `kind: spec`、`origin`、内嵌 JSON 对象 `document`、操作名数组 `candidates` | `--allow-origin`、`--confirm-read`，逐项 `--allow-operation` |
| 已学习的只读工具 | `kind: catalog`、`name`，单个必需字符串输入，输出为必需字符串字段 | `--tools` 给定已审核目录，`--only` 逐项与声明对齐，再授权对应程序或来源 |

线性模式必须批准 `--confirm-samples` 和 `--confirm-handoffs`。若要逐项限制中间值的去向，可改用[分支模式的独立授权文件](flow-policy.md)。学习会真实调用候选工具，某个程序可能收到来自其他已批准来源、最终未采用的中间值。网页和 API 只接受 `http://127.0.0.1` 上的非特权端口。OpenAPI 只读取已审核、无需认证的无参数 GET 对象数组，整份返回在本机处理。声明、工具清单和浏览器表单本身都无法授权。

## 怎样判断解释是否足够

运行 `node examples/routes/compare.mjs`，用四组合成数据对比只给出起点和终点、补充交接值、指定操作顺序三种条件下的结果。

- 搜索只看最后两行之前的示范。原始数据文件和查询列表可以包含验收行，选择器不会使用保留行的期望值。若提供 `via`，每个有标注的训练行按顺序写出全部中间值，标注长度必须一致。最后两行禁止写 `via`。
- 从一步开始逐层扩展，默认 `maxSteps` 为 4。每条路径内，同一文件、同一张网页表格、同一 API 操作和同一目录工具各最多用一次。中间值要有训练差异。不同路径即使得到相同值也分别保留。最短是选择偏好，存在更长的合理解释时仍需人工核对。
- 多解时可在请求中附加 `"probes":["T61","T50"]`。这些无答案输入不能与示范重复。只比较每条候选都能执行的输入，按最坏情况下剩下的候选数量排序。`recommendation.probe` 从 1 起计，预测答案不写进报告。`--suggest-keys` 还允许从候选入口枚举新键，至多共试 32 个，可能显示一个原始键。没有可区分的输入时返回 `null`。
- 唯一候选先接受倒数第二行检查。系统按推断出的交接值重新学习每个操作，从新客户端核对参数连接、列位置、来源摘要和操作身份。最后一行只参与最终任务复验。验收失败、候选读错、预算耗尽或身份改变时停止发布。
- `maxCalls` 控制探索中目录工具的调用数，默认 128，上限 512。与文件读取、来源复验、工作流推断和最终 MCP 验收分开计数。最多展开 32 个来源、32768 个候选映射、每层 4096 个后继状态、总计 200000 次扩展检查、64 个最短解释。超过限制应缩小候选范围。

## 结果和维护

`report.json` 记录来源编号（从 1 开始）、`discovery.path`、列位置或操作名、选定指纹、搜索计数和核验统计。`tools/` 与业务流程清单用于启动，`mcp.json` 含绝对路径，请留在本机。默认不额外导出原始示范。若使用 `--keep-examples`，将另存 `evidence/project.json`，包含示范值、派生交接值和所需文档。可将它交给 [`refresh`](../maintenance/refresh.md)，使用原版本摘要、`--confirm-samples`、所选来源权限和相应的 `--allow-operation`。书展示例保留这些合成数据以演示维护。

需要在已有能力及人工限定的参数来源中推断时，可用 [`generate`](generate.md)。已知软件顺序并需要并行来源核对时，可用 [`learn`](lesson.md)。这三个学习入口都限定只读任务。
