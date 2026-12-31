# 从示范学会查网页表格

只知道几个产品编号和对应的单价、仓区，也能从本机静态网页生成一个只读 MCP 工具。给出 3 至 12 组输入和期望输出，`learn-table --examples` 会寻找对应的表、唯一键和结果列。示例中的字段名就是工具的公开参数名。工具只返回选定字段。要让系统在多种来源中寻找查找路径，可使用[路线发现](#路线发现)。

## 比较两条新记录

安装依赖并准备好本机 Chrome 或 Chromium 后，在仓库根目录运行 `npm run table-examples`。[示例页](../../examples/table-examples/catalog.html)包含上季度和现货两张价格表，两表的第一条报价相同。[三组示范](../../examples/table-examples/samples.json)如下。

```json
[
  { "input": { "key": "A10" }, "output": { "price": "42", "zone": "West" } },
  { "input": { "key": "B20" }, "output": { "price": "63", "zone": "North" } },
  { "input": { "key": "C30" }, "output": { "price": "35", "zone": "South" } }
]
```

前两组共同指向“现货报价”。工具把 `key` 对应到“产品编号”，`price` 对应到“单价（元）”，`zone` 对应到“配送仓区”。再用第三组独立验证。通过后，[演示程序](../../examples/table-examples/demo.mjs)通过标准输入输出 MCP 客户端连续查询两个示范以外的产品。

| 调用输入 | MCP 输出 |
| --- | --- |
| `{"key":"D40"}` | `{"price":"80","zone":"East"}` |
| `{"key":"E50"}` | `{"price":"51","zone":"West"}` |

演示程序在客户端将两个单价转成数字并相减，得到 29 元。每次查询读取当前页面，所以两次结果可能来自不同时间。需要一致快照的比较，请在数据源保持稳定时执行。

## 使用命令行

在第一个终端启动[本机合成页面](../../examples/table-examples/app.mjs)，保持服务运行。

```sh
npm run build
node examples/table-examples/app.mjs
```

在第二个终端执行服务打印的三条命令。下面用端口 43123 演示，请使用实际端口，并选择空目录。

```sh
origin=http://127.0.0.1:43123
dir=.any2mcp/quotes-43123
node dist/cli.js learn-table "$origin/catalog" --name quote \
  --examples examples/table-examples/samples.json --tools "$dir"
node dist/cli.js call quote '{"key":"D40"}' --tools "$dir" --allow-origin "$origin" --only quote
node dist/cli.js call quote '{"key":"E50"}' --tools "$dir" --allow-origin "$origin" --only quote
```

学习与调用分开授权。调用时用 `--allow-origin` 指定完整来源，`--only` 限定公开的工具。示例模式不能与 `--key` 或 `--caption` 同用。如已知道键列表头且需要整行，可单独使用[原有的按键查表命令](table.md)。

## 怎么判定唯一映射

1. 示例文件是 3 至 12 项的 JSON 数组，文件上限 512 KiB。每项仅含 `input` 和 `output`。所有组使用相同的一个输入名及 1 至 15 个输出名。名字以 ASCII 字母开头，后续只用字母、数字或下划线，最长 63 个字符，忽略大小写后互不重复，避开原型保留名及敏感字段名。
2. 所有值均为字符串。键非空，最长 256 个 UTF-16 码元，各组键值互不重复。结果字段最长 4096 个码元，可以为空。可见文本与样例按 Unicode NFC 规范化，折叠连续空白并去除首尾空白。按大小写精确比较，`"042"` 和 `"42"` 含义不同。
3. 学习只取一次初始 HTML，检查受支持的各张表。任一列都可以成为键，条件是所有可见行的该列都非空、合规且唯一。把最后一组留出，分别找出其余键指向的行，再逐列核对每一组期望值。输出列不得重复，也不得占用键列。表头和别名无需相似。
4. 只有一个完整解释时，固定表标题、列位置及字段映射，再重新读取原地址，使用新浏览器环境查询最后一组。训练数据存在多种解释时直接拒绝，即使最后一组能够将它们区分开。可以加入更有区分度的训练数据，并保留独立验收记录。
5. 每次调用重新读取一次 HTML，复查可见行、键唯一性和完整有序表头。可读取最新的单元格值。列名、数量或顺序变化会中断旧工具，包括未输出的列。请核对页面变更，在新目录用已审阅的示范重新学习和复验。

## 读取与保存的范围

- 仅用于本人已审阅、有权读取、无登录和无副作用的合成本机页面。地址必须为规范的 `http://127.0.0.1:端口/路径`，端口至少 1024，路径各段限 ASCII 字母、数字、连字符和下划线。排除查询串、片段、凭据与重定向。
- 使用一次匿名 GET 获取不超过 512 KiB 的自包含 UTF-8 HTML。全新[离线浏览器上下文](https://playwright.dev/docs/api/class-browser#browser-new-context)禁用页面脚本、Service Worker 及下载，只渲染取得的 HTML。不会跟随链接、提交表单或请求外部资源。可用内联 CSS。外部样式表、CSS 导入、框架和跳转会使检查失败。
- 每页最多 12 张可见顶层表。多表时，候选表须有唯一可见的 `caption`。只接受单个 `tbody`、单行普通 `th` 表头、2 至 16 列及至多 1000 行数据，行数包含隐藏行。数据行由等宽的 `td` 组成。合并单元格、列组、表尾和嵌套表格超出当前范围。具体元素语义参见 [WHATWG 表格模型](https://html.spec.whatwg.org/multipage/tables.html#table-model)。
- 整行隐藏时跳过，单元格或其内部内容隐藏、含输入控件时拒绝该表。网页文本的提取先检查渲染状态，再读取 [HTML innerText](https://html.spec.whatwg.org/multipage/dom.html#the-innertext-idl-attribute)。发现口令、令牌、邮箱、电话等敏感标题或表头会排除整张候选表，即使该列没有出现在示例里。检测无法识别所有视觉伪装和敏感信息，请先人工审阅整页。
- `learn-table --examples` 在离线页面内匹配单元格，训练阶段只传回列位置和表结构，查询阶段只传回选定的结果值及表结构。工具清单保存目标、表标题、所选表头和别名、列位置、训练与留出数量及摘要。摘要覆盖完整表头和绑定关系。清单不会复制示范记录或保存数据行。用户提供的样例文件仍在本机，请自行妥善保存。摘要无法证明数据来源可信，也无法判断同名列是否改变了业务含义。

## 路线发现

[线性路线学习](../workflows/discover.md)可把同一份报价页和其他获准来源组合起来。它需要 4 至 12 组单输入、单输出示范。倒数第二组复验来源，最后一组复验完整任务。若只想从一张表返回多个字段，用上面的 `learn-table --examples` 即可。

本例只声明一个报价页，最多查一步。在[使用命令行](#使用命令行)的第二个终端继续，保持页面服务在线，确认 `origin` 是服务打印的本机来源，不含 `/catalog`。运行前核准页面读取、示范试算及候选间的数据传递。多来源任务中，最终未入选的工具也可能收到中间值。

```sh
work=$(mktemp -d)
cat > "$work/quote.json" <<JSON
{
  "version": 1,
  "name": "find_price",
  "sources": [{ "kind": "table", "url": "$origin/catalog" }],
  "maxSteps": 1,
  "examples": [
    { "input": { "item": "A10" }, "output": { "price": "42" } },
    { "input": { "item": "B20" }, "output": { "price": "63" } },
    { "input": { "item": "C30" }, "output": { "price": "35" } },
    { "input": { "item": "D40" }, "output": { "price": "80" } }
  ]
}
JSON
node dist/cli.js discover "$work/quote.json" --allow-origin "$origin" \
  --confirm-read --confirm-samples --confirm-handoffs --out "$work/bundle"
```

两张表中 `A10` 的报价都是 `42`，只有第二张表中 `B20` 的报价是 `63`。这两条训练记录确定用第二张表第 3 列查第 4 列。`C30` 和 `D40` 依次通过两次复验后，报告显示 `published`。训练值相同的列仍是不同候选，复验记录不参与消歧。

- [内存查询](../../src/table/relations.ts)沿用上述页面和可见性限制。它把合规行留在进程内存中，以每个合法唯一键列查找其他各列。空值返回 `""`，键不存在返回 `undefined`。每页最多 16,000 个可见数据单元格、262,144 个 UTF-16 码元和 512 个列对。超过预算报 `TABLE_LIMIT`，不以部分结果推断。
- `position` 中的 `table`、`key`、`column` 从 1 开始。表序号按所有可见顶层表计数。`schema` 和工具的 `projection.schemaDigest` 共用标题和全部有序表头的摘要。确定路线后重新学习，核对目标、列位置和摘要。
- 默认报告不列出行值或枚举出的键。`--suggest-keys` 允许歧义报告显示一个新键。`--keep-examples` 会额外保存示范和中间值，使用前请确认允许保留这些数据。

## 常见失败

| 错误代码 | 处理办法 |
| --- | --- |
| `TABLE_SOURCE_OPTIONS`、`TABLE_EXAMPLES` | 检查互斥参数、示范数量、各组字段名、字符串格式和键的唯一性 |
| `TABLE_TARGET`、`TABLE_PAGE`、`TABLE_LIMIT` | 检查目标、响应类型、外部依赖和页面规模 |
| `TABLE_NO_MATCH` | 检查所有训练答案、敏感字段、键唯一性及可见表格结构 |
| `TABLE_AMBIGUOUS` | 补充有区分度的训练示范，区分表、键列或相同取值的输出列 |
| `TABLE_HOLDOUT_FAILED` | 核对最后一组及重新载入时的页面变化 |
| `TABLE_DRIFT`、`TABLE_DUPLICATE_KEY`、`TABLE_CELL` | 检查表头、重复键或隐藏内容，确认更新后重新学习 |
| `TABLE_NOT_FOUND` | 检查键的大小写及记录当前是否可见 |

构建后可运行 `node --test test/table-examples.test.mjs test/table-relations.test.mjs`，覆盖真实 CLI、MCP 调用、权限、歧义、留出失败、表格变化及路线发现的读取限制。
