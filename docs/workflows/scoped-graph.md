# 美术馆展牌实验如何核对 RPC 的实际参数

美术馆在 CSV 里同时维护作品名、展厅和草稿代号。老式显示屏需要一行去掉拉丁字母重音的展牌文字。排版服务只需要作品名和展厅，草稿代号不应离开文件读取环节。即使最后一块展牌完全正确，学习期间也可能把草稿交给排版服务试算。

[可执行实验](../../examples/scoped-graph/demo.mjs)分别用宽授权和独立字段策略学习同一个任务，在排版服务端记录每次真实 JSON-RPC 请求的两个参数。实验只接受随仓库提供的虚构数据。**宽授权对照会刻意把合成草稿传给本机服务，明文记录也会落盘。请勿换用真实业务文件。**

## 运行

需要项目依赖和本机 [ICU `uconv`](../tools/icu.md)。脚本要求 `discover-icu` 在本机实测通过 `icu_latin_ascii`。用新的输出目录运行，已有目录会被拒绝。

```sh
npm ci --ignore-scripts
npm run build
node examples/scoped-graph/demo.mjs --out .any2mcp/museum
```

也可直接使用 `npm run scoped-graph -- --out .any2mcp/museum`。脚本创建只绑定 `127.0.0.1` 随机端口的只读服务，导入[固定的 OpenRPC 文档](../../examples/scoped-graph/openrpc.json)，执行两次学习和一组拒绝检查，再用真实 stdio MCP 客户端调用发布结果，执行 `refresh`，最后关闭服务。输出中的 `bundle/mcp.json` 指向本次服务地址。实验结束后若要再试，请换一个新目录重新运行。

在独立测试目录已安装本地打包的 `node_modules/any2mcp` 时，可从该目录运行以下命令。请保留仓库依赖。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/scoped-graph/demo.mjs" --out ./museum-installed --installed
```

## 哪些数据能传给谁

`request.json` 使用 `topology: "graph"`。[五组业务示范](../../examples/scoped-graph/museum.mjs)只提供藏品编号和最后一行文字，其中前三组用于搜索，第四组用于来源复验，第五组用于独立任务复验。例如，`M-32` 的目标是 `Musee H-2 / Ete bleu`。输入中不带中间值、列映射或步骤顺序。

| 来源编号 | 已授权的操作 | 范围 |
| --- | --- | --- |
| 1 | 只读 RPC `formatPlaque` | 只能在本次本机站点按名称提交 `title` 和 `hall` |
| 2 | [art.csv](../../examples/scoped-graph/art.csv) | 由文件内容的 SHA-256 固定 `snapshot`，列号从 1 起算 |
| 3 | 本机 ICU `icu_latin_ascii` | 只运行目录中核验过的 Latin-ASCII 转换 |

两个 RPC 参数采用相同的字符串约束，草稿、藏品编号、作品名和展厅都满足这些约束。只核对参数类型无法区分用途。

脚本先执行带 `--confirm-handoffs` 的宽授权对照。随后用 `preview-discovery request.json --tools tools` 获取来源身份和独立的策略模板。预览不调用候选工具。脚本核对来源顺序与摘要，将以下七条规则写进 `policy.json` 的 `rules`，沿用模板中的 `version` 和 `scope`。受限发现只传 `--flow-policy policy.json` 和必要的来源、样例授权。

```json
[
  { "from": "input.piece", "to": 2, "argument": "key" },
  { "from": 2, "field": 2, "to": 1, "argument": "title" },
  { "from": 2, "field": 3, "to": 1, "argument": "hall" },
  { "from": 1, "field": "caption", "to": 3, "argument": "text" },
  { "from": 3, "field": "text", "to": "output.sign" },
  { "from": 2, "field": 2, "to": 3, "argument": "text" },
  { "from": 1, "field": "caption", "to": "output.sign" }
]
```

这些规则允许直接转换作品名，也允许直接输出带重音的排版文字。系统必须根据示范淘汰这两种做法。学出的步骤依次是按编号查第 2、3 列，调用排版服务生成 `Musée H-2 / Été bleu`，再用 ICU 去除重音。第 4 列没有获准流向任何操作。策略限制字段的直接传递，文件读取器在本机仍然会解析完整 CSV。

## 如何核对证据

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

接收端记录证明本次合成实验中排版服务所收到的具体参数。实验没有监控其他进程的全部通信，也无法判断真实业务中哪些值有保密要求。接入新来源时，需要由数据所有者独立审阅工具身份、字段用途与授权范围。
