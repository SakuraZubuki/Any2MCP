# 先限制跨软件传值，再学习任务

当一个文件里同时有作品名、展厅和内部草稿代号，往往只希望排版服务收到作品名和展厅。只把最终工具的权限缩小仍可能太迟，学习期间也会真实试算。`--flow-policy` 为[分支发现](graph-discovery.md)逐项限定可用的直接连接。它可以用于单字段任务，也可以用于多输入、多输出任务。

## 审阅来源

用自己批准的文件摘要或服务声明准备示范。每个 `dataset` 必须指定独立的 `snapshot`，即原始文件的 SHA-256。一个文件用一条声明。目录工具需已导入本机清单。单独预览并保存审阅结果。

```sh
node dist/cli.js preview-discovery request.json --tools tools
```

[预览器](../../src/discover/graph/flow.ts)读取任务和本机工具声明，列出来源顺序、任务输入与输出、训练行数，以及 `policy` 模板。不会读取候选数据文件、打开网页或执行工具。预览需要读取请求本身，其中可能包含示范。输出不包含示范值。它不验证在线服务当前是否可用。

`scope` 是版本、任务名、输入名、输出名和有序来源身份的摘要。文件使用快照摘要，网页使用 URL，OpenAPI 使用来源地址、候选操作和文档摘要，已学工具使用提供方、来源、参数、结果和清单指纹。调换来源、换用同名服务、修改接口声明都会使旧范围失效。补充示范、调整预算、修改尚未核对的中间值不改变范围。预览只说明将检查哪些来源，不能证明清单由谁制作。

## 编写单独的策略文件

复制已审阅结果里的 `policy` 对象，保留 `version` 和 `scope`，填写 `rules` 并另存为 `policy.json`。初始空规则不可执行。策略不能放在示范请求内。不要自动信任来自示范提供者的策略文件。

[展牌实验](#美术馆实测)把排版服务、文件、ICU 转换器分别编号为 1、2、3。下面是该实验允许的七种连接。最后两种也可尝试，具体路线仍由示范决定。

```json
[
  {"from":"input.piece","to":2,"argument":"key"},
  {"from":2,"field":2,"to":1,"argument":"title"},
  {"from":2,"field":3,"to":1,"argument":"hall"},
  {"from":1,"field":"caption","to":3,"argument":"text"},
  {"from":3,"field":"text","to":"output.sign"},
  {"from":2,"field":2,"to":3,"argument":"text"},
  {"from":1,"field":"caption","to":"output.sign"}
]
```

每条规则按以下方式解释。

| 属性 | 含义 |
| --- | --- |
| `from` | `input.字段名` 或从 1 开始的来源编号 |
| `field` | 可选。来源为文件或可见表格时用从 1 开始的结果列号。OpenAPI 和目录工具用结果字段名。任务输入已指明字段，不可再填 |
| `to` | 接收方来源编号，或 `output.字段名`。不允许将输入原样直连到输出 |
| `argument` | 可选。目录工具的参数名，或查表的 `key`。目标为公开结果时不可再填 |

同一条规则内的条件须同时满足，多条规则允许不同连接。省略 `field` 时该来源的所有结果字段均可用，省略 `argument` 时可送到该接收方的所有参数。只选需要的列，更利于核查。最多 256 条不同规则。

```sh
node dist/cli.js discover request.json --tools tools \
  --flow-policy policy.json --confirm-samples \
  --only formatPlaque --only icu_latin_ascii --allow-icu \
  --allow-rpc formatPlaque --allow-origin "$MUSEUM_ORIGIN" \
  --allow-dataset art.csv --out exhibit
```

此例需要与预览完全相同的本机服务和文件。仅需一份 CSV 的自包含示例在[安装说明](../installation.md)。

## 各阶段执行什么检查

1. 逐一核对普通来源授权、范围和规则。未传策略时仍需 `--confirm-handoffs` 明确允许跨来源试算。两个选项一起传入也不会放宽策略。
2. [图搜索](../../src/discover/graph/search.ts)先按每个参数允许的字段过滤，再组合参数和执行工具。公开答案也检查输出规则。只有满足规则的图才可用于探测问题和复验。最多判断 100 万次规则适用性，超限停止。
3. 唯一候选会被编译成只包含选中来源的项目。[参数绑定](generate-bindings.md)逐一记录每个参数和答案使用的生产方字段。重新学习后，在下轮 MCP 推断前再次检查来源身份。按绑定试算，禁用枚举常量猜测，再核对实际图和中间值。部署时只导出通过验证的图。
4. `report.json` 中 `discovery.flow` 保存范围、解析后策略的摘要、规则数、检查数 `checks` 和过滤次数 `filtered`。后两项按候选连线判断统计，不等于调用数。`--keep-examples` 才会另存含原始示范的项目。`refresh` 检查项目内保留的绑定与原有图是否仍相符。它不会自动重新读取外部策略，授权变化后请在新目录重新发现和审核。

## 多种解释时补证

出现多个同样短的解释时仍返回退出码 2，不写目标目录。`observationQuestion` 若非空，给出建议核查的来源编号 `source` 与训练行号 `rows`，不显示预测金额或其他值。只考虑每个候选都用到、且两行数值不同的中间字段。`largest` 是按这一次问题的值分组后，最坏情况下保留的候选数。没有合适的两行时返回 `null`。原有 `probes` 和 `recommendation` 用于整体任务的新输入。

在请求根部加入 `observations`，见[剧场改签的两条结算金额](observe-graph.md#观察值如何参与选择)。`name` 是自定标签。省略 `source` 可在所有来源中匹配。每个 `values` 数组只对应训练区，缺少记录时该位置填 `null`。至少要有两个不同且非 `null` 的记录，最多 8 组观察。观察值只用于本机比较。不要把保留验收行的答案填进去。

[匹配器](../../src/discover/graph/observations.ts)只认真实交给下游的字段。不同标签必须能同时对应不同连线，不能拿同一列重复作证。未参与后续调用的列、原始输入或只有最终答案的字段不算。`discovery.observations` 记录行号和满足整体约束的可能字段，不记录原始值。若观察恰好对应另一个合理流程，程序无法判断哪一个才符合业务。需要独立核对原始记录。

## 美术馆实测

[可执行实验](../../examples/scoped-graph/demo.mjs)对比 `--confirm-handoffs` 和上面的七条字段规则，在接收端记录每次 JSON-RPC 请求。**宽授权对照会把合成草稿传给本机服务，明文记录也会落盘。仅使用随仓库提供的虚构数据。**

需要本机 [ICU `uconv`](../tools/icu.md)，且 `discover-icu` 实测通过 `icu_latin_ascii`。从仓库根目录运行，使用新目录。

```sh
npm ci --ignore-scripts
npm run build
node examples/scoped-graph/demo.mjs --out .any2mcp/museum
```

脚本导入[固定的 OpenRPC 文档](../../examples/scoped-graph/openrpc.json)，将 `formatPlaque` 限制在本次 `127.0.0.1` 随机端口。实验后服务会关闭，`bundle/mcp.json` 中的地址随之失效。再次运行需换目录。

在独立测试目录已安装本地打包的 `node_modules/any2mcp` 时，可从该目录运行以下命令。请保留仓库依赖。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/scoped-graph/demo.mjs" --out ./museum-installed --installed
```

`request.json` 使用 `topology: "graph"`。[五组业务示范](../../examples/scoped-graph/museum.mjs)只提供藏品编号和最后一行文字，其中前三组用于搜索，第四组用于来源复验，第五组用于独立任务复验。例如，`M-32` 的目标是 `Musee H-2 / Ete bleu`。输入中不带中间值、列映射或步骤顺序。

[art.csv](../../examples/scoped-graph/art.csv) 用 SHA-256 固定快照。排版参数均为字符串，草稿列也符合类型。这些规则允许直接转换作品名，也允许直接输出带重音的排版文字。系统必须根据示范淘汰这两种做法。学出的步骤依次是按编号查第 2、3 列，调用排版服务生成 `Musée H-2 / Été bleu`，再用 ICU 去除重音。第 4 列没有获准流向任何操作。策略限制字段的直接传递，文件读取器在本机仍然会解析完整 CSV。

### 核对服务端日志

一次本机实测使用 `uconv v2.1 ICU 79.1`。源码版与离线安装版得到相同的观察结果。

| 阶段 | 接收端 RPC 总数 | 参数带草稿标记的次数 |
| --- | ---: | ---: |
| 宽授权发现与发布复验 | 97 | 27 |
| 独立策略发现与发布复验 | 13 | 0 |
| 已发布任务处理新输入 | 2 | 0 |
| 独立维护检查 | 5 | 0 |

在仓库根目录运行以下命令，可直接对照一条含合成草稿的试算请求和两条正式任务请求。

```sh
node -e '
  const rows = require("./.any2mcp/museum/rpc-calls.json")
  console.log(rows.find(r => Object.values(r.params).some(v => v.startsWith("DRAFT-"))))
  console.log(rows.filter(r => r.phase === "deployed"))
'
```

- 在 `checks.json` 比较 `baseline.withDraft` 和 `scoped.withDraft`。对照组至少要有一次草稿传输，受限组必须为零。两组应学出完全相同的图。
- 在 `rpc-calls.json` 检查每条请求的 `phase`、`method` 和 `params`。脚本按阶段对照原表，逐条检查作品名和展厅是否来自同一行、是否放在正确参数位，还要求每个预期样本确实出现。受限发现阶段包含搜索、来源复验、重新推断与发布前的独立 MCP 验证。调用数会随搜索和缓存实现变化。
- `bundle/evidence/project.json` 由 `--keep-examples` 导出，含示范和中间数据。脚本检查其中 `bindings.arguments.formatPlaque` 限制了每个参数的唯一来源，且没有草稿标记。维护检查使用该项目、原任务摘要和显式授权，预期 `refresh.json` 的状态为 `healthy`。另用一份调换了作品名和展厅参数映射的副本做反向检查，要求 `refresh` 在发出 RPC 前拒绝。
- 实际部署只公开只读任务 `exhibit_sign`。两件未参加学习的作品应分别得到 `Musee H-5 / Cafe du port` 和 `Musee H-4 / Coracao`。缺失编号和直接调用内部排版工具都要失败，且不会触发额外 RPC。
- 没有交接授权、缺少 RPC 授权、调换来源却沿用旧策略、撤掉展厅参数的规则，四种情况下都不能发布，接收端必须看到零次调用。

## 适用边界

规则限制的是字段的直接去向，允许的转换仍可把信息传递给其获准的下游。同一个工具被多次调用时共享规则。未获准传递的列仍可能被本机读取器加载，按列号定义的规则无法判断列内数据的真实含义。同一份网页声明的多个可见表格、同一 OpenAPI 来源中的多个候选操作会共用来源编号。授权时应缩小这些范围并核对结构。规则不会隔离软件进程、识别所有敏感内容或判断服务器内部行为。只对可信来源、可供试算的非敏感数据使用这一功能。
