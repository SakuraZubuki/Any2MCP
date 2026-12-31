# 从本地网页表格学会按键查行

表格学习器适用于你有权读取的本机目录、库存页或状态清单。如果只知道几组输入与期望结果，可以使用[按示例推断列](table-examples.md)。手动指定时，指明页面、唯一键的可见表头和工具名，即可生成一个只读 MCP 工具。页面没有公开 API 也可以使用。

## 试用中文馆藏目录

在仓库根目录完成依赖安装后，运行以下命令。默认用本机 Chrome，已有 Playwright Chromium 时可以设置 `ANY2MCP_BROWSER=chromium`。

```sh
npm run build
node examples/table/serve.mjs
```

[示例服务](../../examples/table/serve.mjs) 只在本机的随机端口监听，输出页面地址和三条完整命令。保持服务运行，在第二个终端执行输出的命令。以下假设端口为 43123。

```sh
origin=http://127.0.0.1:43123
dir=.any2mcp/books-43123
node dist/cli.js learn-table "$origin" --name find_book --key 编号 --caption 馆藏目录 --tools "$dir"
node dist/cli.js inspect --tools "$dir"
node dist/cli.js call find_book '{"column_1":"BK-013"}' --tools "$dir" --allow-origin "$origin" --only find_book
```

学习时会显示表头与参数名的映射。编号、书名、馆区分别对应 `column_1`、`column_2`、`column_3`，可借册数对应 `available_copies`。查询成功返回一行，所有值均为字符串。

```json
{
  "column_1": "BK-013",
  "column_2": "沿河散步",
  "column_3": "东馆",
  "available_copies": "3"
}
```

可运行 `npm run books` 体验[跨应用示例](../../examples/library.mjs)。该示例在临时服务中学习查书工具和笔记表单，将查到的书名交给单独授权的写入工具，并核对重复提交的结果。单独使用 `find_book` 不需要写权限。

## 接入自己的页面

- 目标必须是规范的 `http://127.0.0.1:端口/路径`，端口至少 1024。路径各段只接受 ASCII 字母、数字、下划线和连字符。省略根路径的斜杠也可以。请勿使用查询串、片段、凭据或重定向。
- 只支持静态 HTML。每次学习或调用都会新建浏览器和空上下文，禁用页面脚本和 Service Worker，只允许指定文档和同源样式表的 GET。响应类型分别为 `text/html` 和 `text/css`。不会点击链接、翻页、提交表单或复用已登录的浏览器。只对可信且 GET 没有写入副作用的站点使用。
- 默认选择唯一可见的顶层 `<table>`。多表页面需要 `--caption` 精确指定唯一可见的 `<caption>` 文本。首行由 1 至 16 个普通 `<th>` 组成，后续数据行使用等宽的 `<td>`，全表只有一个 `<tbody>`。允许省略 `<thead>`。不支持多层表头、合并单元格、嵌套表、列组、表尾、交互控件或可编辑单元格。
- 识别常规隐藏属性和浏览器渲染状态。整行隐藏时跳过，单元格或其内部文本隐藏时拒绝查询。表格最多 1,000 行数据，含隐藏行，至少有一行可见数据。可见性判断无法保证识别所有 CSS 遮挡或视觉伪装，不能充当访问控制。只授权允许读取全部可见列的表格。
- 标题和表头各限 120 个 UTF-16 码元。表头经 Unicode NFKC 和小写转换后不得重名。参数名采用 ASCII 下划线格式，如 `Item ID` 变为 `item_id`。无法转换为有效标识符的列回退为从 1 开始的 `column_N`。别名冲突依次追加 `_2`、`_3`。以学习命令返回的映射为准。
- 使用可见文本，按 NFC 规范化、折叠连续空白并去掉首尾空白，查询区分大小写。键非空且全表可见行内唯一，长度上限 256。非键字段最多 4,096，空单元格返回 `""`。缺少单元格会导致整次查询失败。
- 清单保存目标地址、表标题、表头、列映射和结构证据，不保存数据行或示例键。请确认结构本身可以保留。每次查询重新载入页面并检查所有可见行，只有命中的一行会交给调用方。结果仍属于外部数据，交给其他工具前请审阅字段映射与权限。

## 诊断与维护

| 错误 | 检查项 |
| --- | --- |
| `TABLE_TARGET`、`TABLE_BROWSER`、`TABLE_PAGE` | 核对地址、浏览器、服务状态、MIME 类型、重定向及样式表来源 |
| `TABLE_SELECTION`、`TABLE_CAPTION`、`TABLE_HEADER` | 核对可见表格数量、标题和唯一键表头 |
| `TABLE_STRUCTURE`、`TABLE_ROW_SHAPE`、`TABLE_CELL` | 检查复杂结构、缺列、隐藏内容及输入控件 |
| `TABLE_EMPTY`、`TABLE_LIMIT`、`TABLE_KEY`、`TABLE_DUPLICATE_KEY` | 检查可见行、长度、空键和重复键 |
| `TABLE_INPUT`、`TABLE_NOT_FOUND` | 查询只能传一个键字段，确认别名、值和大小写 |
| `TABLE_DRIFT` | 表格选择、标题或列顺序及名称发生变化。请在新目录学习并[审阅差异](../maintenance/maintenance.md) |

在已有构建上执行 `node --test test/web-table.test.mjs`，可验证真实 CLI、MCP、请求范围、页面变化及异常表格。
