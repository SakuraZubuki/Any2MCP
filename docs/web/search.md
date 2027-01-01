# 从两个示范学习跨页面查询

有些本机应用首页只有一个查询框，结果在提交后的新页面才出现。`learn-search` 可以从这种 HTML 表单学习一个只读 MCP 工具。它会把你给出的两组示范实际提交到站点，核对浏览器发送的字段、结果结构和两组数据的差异。后续调用会在新的浏览器上下文里重新提交输入。

需要写入时，按页面结构选择[单页多步提交](flows.md)或[跨页预览和确认](journey.md)。已有查询因按钮文案变化而失效时，可[用样例复验并修复](../maintenance/repair.md)。

## 用纸上美术馆试一次

完成依赖安装，在仓库根目录执行以下命令。默认使用本机 Chrome。已有 Playwright Chromium 时，可设置 `ANY2MCP_BROWSER=chromium`。

```sh
npm run build
node examples/search/serve.mjs
```

[演示站点](../../examples/search/serve.mjs) 随机选择本地端口，打印地址及三条可直接运行的命令。保持服务运行，用第二个终端执行。以下假设端口是 43124。

```sh
origin=http://127.0.0.1:43124
dir=.any2mcp/exhibitions-43124
node dist/cli.js learn-search "$origin" --form 展览检索 --name search_art --examples examples/search/queries.json --tools "$dir"
node dist/cli.js inspect --tools "$dir"
node dist/cli.js call search_art '{"q":"星图"}' --tools "$dir" --allow-origin "$origin" --only search_art
```

[示范文件](../../examples/search/queries.json) 查询“海岸”和“山谷”。每次都会打开首页，填写名为 `q` 的搜索框，点击“查询”，再读取 `/results` 的结果表。第一次调用使用示范之外的“星图”，返回一条展览。

```json
{
  "count": "1",
  "rows": "[{\"column_1\":\"冬夜星图\",\"column_2\":\"北馆\"}]",
  "column_1": "冬夜星图",
  "column_2": "北馆"
}
```

把参数改为 `{"q":"展"}` 会命中三条，改为 `{"q":"不存在"}` 会命中零条。

| 结果数量 | `count` | `rows` | 各列别名字段 |
| --- | --- | --- | --- |
| 零条 | `"0"` | `"[]"` | 空字符串 |
| 一条 | `"1"` | 含一个对象的 JSON 数组字符串 | 对应列值 |
| 多条 | 数量的十进制字符串 | 按页面顺序排列的 JSON 数组字符串 | 空字符串 |

工具返回的所有字段都是字符串。下游程序可用 `JSON.parse(result.rows)` 读取完整列表。把某一列用于后续写入前，先确认 `count` 为 `"1"`，同时核对列值和目标。列名使用[表格工具](table.md#试用中文馆藏目录)的规则转换，`count`、`rows` 为保留字段。实际对应关系见 `inspect` 输出的 `contract.columns`。

## 换成自己的查询页

1. 选择授权范围内的本机站点。确认两个页面和样式表的 GET 都没有写入副作用，并允许读取结果表的所有列。GET 请求的参数可能进入站点日志。请使用不含隐私或凭据的示范值和查询词。
2. 确认有一个可见的普通 HTML 查询表单。多表单时用 `--form` 指定唯一的 `aria-label`。字段使用 HTML 的 `name`，与显示标签可能不同。
3. 创建包含两个对象的 JSON 数组。两个对象必须完整提供相同的字段，至少一项取值不同。例如作者与书架分别叫 `author`、`shelf`，可写成下列形式。

```json
[
  { "author": "César", "shelf": "12" },
  { "author": "山本", "shelf": "16" }
]
```

4. 将示例命令中的地址、工具名、示范文件、表单名和输出目录换成自己的值。两次查询必须得到同一表单和结果结构，且结果行内容有差异。一次零条、一次有结果也可学习。两次观察只能确认这两组输入和返回结果，不足以证明每个字段对业务逻辑的独立作用。

## 适用范围

- 入口须为规范的 `http://127.0.0.1:端口/路径`，端口至少 1024。入口和目标路径各段仅接受 ASCII 字母、数字、下划线和连字符，不带凭据、查询串或片段。实际提交后由浏览器添加查询参数。目标必须是同源的另一路径。
- 每个示范和每次调用都使用空白上下文。页面脚本和 Service Worker 禁用。只接受入口文档、核对后的单次原生 GET 和同源样式表。拒绝重定向，文档与样式表应分别返回 `text/html` 和 `text/css`。不跟随结果链接、不翻页、不复用登录状态。
- 选定表单包含 1 至 4 个空白的可见 `text` 或 `search` 输入及一个无名提交按钮。每个字段都有不同的合法名称和独立的可见标签或 `aria-label`。调用时所有字段均需提供非空字符串，遵守页面的长度限制，每项最多 256 个 UTF-16 码元，不能有首尾空白或控制字符。不支持隐藏、禁用、只读、预填、密码、复杂校验、附加提交参数或提交目标覆盖。敏感字段名检查具有局限，请只用可信查询页。
- 结果页应保留一个可见的普通表格，有稳定的 `<caption>` 和一行 1 至 14 列的 `<th>` 表头。零条时保留表头即可。每个数据行由相同数量的普通 `<td>` 组成。隐藏行、隐藏内容、输入控件、合并单元格、全空行或嵌套表都会使查询失败。可见性检查无法识别所有视觉遮挡。最多 50 行，每格最多 1,024 个 UTF-16 码元，整个 `rows` 字符串最多 4,096 个码元，超限拒绝整次查询。
- 工具清单保存地址、表单标签和字段约束、提交路径、按钮文字、表标题及列映射。不会保存示范查询参数或结果行。示范文件仍保存在你指定的位置。标签和表头属于结构，需确保这些文字本身可以保存。

## 失败时怎么处理

| 错误 | 建议 |
| --- | --- |
| `SEARCH_TARGET`、`SEARCH_PAGE`、`SEARCH_BROWSER` | 检查地址、浏览器、服务状态、文档类型、跳转和样式表来源 |
| `SEARCH_EXAMPLES`、`SEARCH_INPUT` | 核对两组示范及字段的名称、长度和非空约束 |
| `SEARCH_FORM`、`SEARCH_ACTION`、`SEARCH_CONTROL`、`SEARCH_LABEL`、`SEARCH_BUTTON` | 检查表单选择、GET 目标、标签和控件 |
| `SEARCH_RESULTS`、`SEARCH_ROW`、`SEARCH_CELL`、`SEARCH_LIMIT` | 检查标题、列、行、可见性和返回长度 |
| `SEARCH_UNVERIFIED` | 两次返回了相同行，请选择能产生不同结果的示范 |
| `SEARCH_CONTRACT`、`SEARCH_FORM_DRIFT`、`SEARCH_RESULT_DRIFT` | 核对页面变化，在新目录重新学习并[审阅差异](../maintenance/maintenance.md) |

已有构建可直接运行 `node --test test/web-search.test.mjs`，覆盖两个不同网站、真实 CLI 和 MCP、跨源拒绝、重定向、字段变化及异常结果。
