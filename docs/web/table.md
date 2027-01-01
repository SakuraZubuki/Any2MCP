# 从本机网页表格生成只读查询工具

`learn-table` 可从已授权的静态目录、库存页或报价单生成按键查行的 MCP 工具。两种方式不能混用。

| 选择方式 | 页面要求 | 查询结果 |
| --- | --- | --- |
| [手动指定键](#试用中文馆藏目录) `--key`，多表加 `--caption` | 1 至 16 列。允许 GET 指定的 HTML 和同源 `text/css` 样式表 | 命中整行，自动生成列名 |
| [按示范选列](#按示范选列) `--examples` | 2 至 16 列，最多 12 张可见顶层表。一次匿名 GET 取得不超过 512 KiB 的自包含 UTF-8 HTML，只允许内联样式，拒绝样式导入和框架 | 只返回示范指定的字段，沿用示范中的名字 |

安装依赖后，在仓库根目录运行 `npm run build`。默认使用本机 Chrome，已有 Playwright Chromium 时可设置 `ANY2MCP_BROWSER=chromium`。下列两个示例各自启动本机服务，保持所选服务运行，在第二个终端执行它打印的三条命令。请用实际端口替换 `43123`，并选择空目录。学习与调用分开授权，调用时用 `--allow-origin` 指定完整来源，`--only` 限定工具。

## 试用中文馆藏目录

运行 `node examples/table/serve.mjs` 启动[馆藏目录](../../examples/table/serve.mjs)。`--key` 指向可见表头。只有一张可见顶层表时可省略 `--caption`，多表时需精确指定唯一可见的 `<caption>` 文本。

```sh
origin=http://127.0.0.1:43123
dir=.any2mcp/books-43123
node dist/cli.js learn-table "$origin" --name find_book --key 编号 --caption 馆藏目录 --tools "$dir"
node dist/cli.js inspect --tools "$dir"
node dist/cli.js call find_book '{"column_1":"BK-013"}' --tools "$dir" --allow-origin "$origin" --only find_book
```

学习命令显示表头与参数的映射。`Item ID` 这类名称转为 `item_id`，无有效 ASCII 标识符时按列序号生成 `column_N`，从 1 开始。冲突时追加 `_2`、`_3`。本例的编号、书名、馆区、可借册数依次返回为

```json
{"column_1":"BK-013","column_2":"沿河散步","column_3":"东馆","available_copies":"3"}
```

运行 `node examples/library.mjs` 可在[跨应用示例](../../examples/library.mjs)中将书名交给单独授权的笔记表单，并核对重复提交结果。单独查书不需要写权限。

## 按示范选列

### 比较两条新记录

运行 `node examples/table-examples/demo.mjs`。[示例页](../../examples/table-examples/catalog.html)包含上季度和现货两张价格表。[三组示范](../../examples/table-examples/samples.json)中的前两组用于选表和选列，最后一组独立验收。

```json
[
  { "input": { "key": "A10" }, "output": { "price": "42", "zone": "West" } },
  { "input": { "key": "B20" }, "output": { "price": "63", "zone": "North" } },
  { "input": { "key": "C30" }, "output": { "price": "35", "zone": "South" } }
]
```

`A10` 在两张表上都报 42 元。`B20` 上季度报 75 元，现货报 63 元，因此选中“现货报价”。`key` 对应“产品编号”，`price` 对应“单价（元）”，`zone` 对应“配送仓区”。`C30` 验收通过后，[演示程序](../../examples/table-examples/demo.mjs)通过标准输入输出 MCP 客户端连续查询两条新记录。

| 调用输入 | MCP 输出 |
| --- | --- |
| `{"key":"D40"}` | `{"price":"80","zone":"East"}` |
| `{"key":"E50"}` | `{"price":"51","zone":"West"}` |

客户端将两个单价转成数字并相减，得到 29 元。两次查询会分别读取页面，需要一致快照时请确保数据源保持稳定。

### 使用命令行

运行 `node examples/table-examples/app.mjs` 启动[报价页](../../examples/table-examples/app.mjs)，再执行以下命令。

```sh
origin=http://127.0.0.1:43123
dir=.any2mcp/quotes-43123
node dist/cli.js learn-table "$origin/catalog" --name quote \
  --examples examples/table-examples/samples.json --tools "$dir"
node dist/cli.js call quote '{"key":"D40"}' --tools "$dir" --allow-origin "$origin" --only quote
node dist/cli.js call quote '{"key":"E50"}' --tools "$dir" --allow-origin "$origin" --only quote
```

### 怎么判定唯一映射

1. 示范文件为 3 至 12 项 JSON 数组，最多 512 KiB。每项仅含 `input` 和 `output`，各组使用相同的 1 个输入名和 1 至 15 个输出名。名字以 ASCII 字母开头，后续只用字母、数字或下划线，最长 63 个字符，忽略大小写后互不重复，避开原型保留名及敏感字段名。值均为字符串，示范键不得重复。
2. 多表时，候选表须有唯一可见的标题。标题或任一表头含口令、令牌、邮箱、电话等敏感标记时排除整表。浏览器在同一份 HTML 上逐列尝试合法唯一键，按训练组的键找到各行，逐列比对期望值。输出列不能重复或占用键列，别名无需与表头相似。
3. 只有一组映射符合全部训练记录时，才会固定表和列，用全新浏览器重新读取原地址验证最后一组。若有多种解释，需另加能区分候选的训练数据，不能用验收记录消歧。训练阶段浏览器只传回列位置和表结构，查询阶段只传回选定值及结构。

## 接入自己的页面

- 只授权已审阅、无需登录、GET 无写入副作用的本机页面。使用规范的 `http://127.0.0.1:端口/路径`，端口至少 1024，路径各段限 ASCII 字母、数字、下划线和连字符，根路径可省略斜杠。拒绝查询串、片段、凭据与重定向。每次学习或调用新建[空浏览器上下文](https://playwright.dev/docs/api/class-browser#browser-new-context)，禁用脚本和 Service Worker，只读 `text/html`，不点击、翻页或提交表单。样式表规则见页首。
- 按 [HTML 表格模型](https://html.spec.whatwg.org/multipage/tables.html#table-model)使用一行普通 `<th>` 表头、一个 `<tbody>` 和等宽的 `<td>` 数据行，可省略 `<thead>`。不支持合并单元格、列组、表尾、嵌套表、交互控件或可编辑单元格。标题和表头各限 120 个 UTF-16 码元，表头经 NFKC 和小写转换后不得重名。
- 每表至多 1,000 行数据，含隐藏行，至少一行可见。跳过整行隐藏的记录，拒绝缺列、单元格或内部文本隐藏的表格。渲染检查无法识别所有遮挡和敏感内容，请确认允许读取全部可见列。
- [可见文本](https://html.spec.whatwg.org/multipage/dom.html#the-innertext-idl-attribute)与示范均按 NFC 规范化，折叠连续空白、去除首尾空白，区分大小写和前导零。键非空，在可见行中唯一，最多 256 个 UTF-16 码元。其他字段最多 4,096 个码元，空值返回 `""`。
- 清单保存目标、表标题、列映射与结构证据，示范模式还保存训练与验收数量、完整有序表头及绑定关系的摘要。清单不保存数据行或示范，原示范文件仍留在本机。每次调用复查全部可见行、键和表头，未输出列的结构变化也会使查询中断。同名列的业务含义变化无法靠摘要识别，交给其他工具前请审阅映射和权限。

## 路线发现

[线性路线学习](../workflows/discover.md)可组合多个获准来源，需 4 至 12 组单输入、单输出示范。在[报价页命令行](#使用命令行)的第二个终端继续，保持服务在线，`origin` 不含 `/catalog`。本例最多查一步。请事先核准页面读取、示范试算和候选间的数据传递，多来源任务中未入选的工具也可能收到中间值。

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

`A10`、`B20` 确定用第二张表第 3 列查第 4 列。倒数第二组 `C30` 复验来源，最后一组 `D40` 复验完整任务，成功后报告 `published`。训练值相同的列仍是不同候选。

- [内存查询](../../src/table/relations.ts)沿用示范模式的页面限制，合规行只留在进程内存，用每个唯一键列查其他列，空值返回 `""`，缺键返回 `undefined`。每页最多 16,000 个可见数据单元格、262,144 个 UTF-16 码元和 512 个列对。超限报 `TABLE_LIMIT`，不使用部分结果。
- `position` 的 `table`、`key`、`column` 从 1 开始，表序号按所有可见顶层表计数。`schema` 与 `projection.schemaDigest` 共用标题和全部有序表头的摘要。确定路线后重新学习并核对目标、列位置和摘要。
- 默认报告不列行值和枚举的键。`--suggest-keys` 允许歧义报告显示一个新键，`--keep-examples` 会额外保存示范和中间值，请确认允许保留。

## 诊断与维护

| 错误 | 检查项 |
| --- | --- |
| `TABLE_TARGET`、`TABLE_BROWSER`、`TABLE_PAGE` | 地址、浏览器、服务状态、响应类型、重定向和样式表来源 |
| `TABLE_SELECTION`、`TABLE_CAPTION`、`TABLE_HEADER` | 可见表格数量、标题和唯一键表头 |
| `TABLE_STRUCTURE`、`TABLE_ROW_SHAPE`、`TABLE_CELL` | 复杂结构、缺列、隐藏内容和交互控件 |
| `TABLE_EMPTY`、`TABLE_LIMIT`、`TABLE_KEY`、`TABLE_DUPLICATE_KEY` | 可见行、读取预算、长度、空键和重复键 |
| `TABLE_INPUT`、`TABLE_NOT_FOUND` | 只传一个键，确认别名、大小写和记录当前可见 |
| `TABLE_SOURCE_OPTIONS`、`TABLE_EXAMPLES` | 互斥参数、示范数量、各组字段、字符串格式和键唯一性 |
| `TABLE_NO_MATCH`、`TABLE_AMBIGUOUS` | 核对敏感表头和训练答案，补充能区分表、键列或同值输出列的训练记录 |
| `TABLE_HOLDOUT_FAILED` | 最后一组答案及重新载入时的页面变化 |
| `TABLE_DRIFT` | 选表、标题、列名、数量或顺序变化，请在新目录学习并[审阅差异](../maintenance/maintenance.md) |

构建后运行 `node --test test/web-table.test.mjs test/table-examples.test.mjs test/table-relations.test.mjs`，验证 CLI、MCP、授权、异常表格、歧义、验收失败、页面变化和路线读取限制。
