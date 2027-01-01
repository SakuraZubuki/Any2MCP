# 从已知查询和结果学习 JSON 工具

当接口没有完整的 OpenAPI 文档，或[文档导入器](spec.md)不支持它的数组结果时，可以提供已有的只读查询地址、几组输入和预期结果。`learn-json` 访问用户指定的单一端点，尝试从响应中找出与每个业务字段相符的唯一路径。所有训练样例必须满足同一映射。最后一组只用于检验，不能用来消除训练阶段的歧义。

只使用已明确授权、没有写入效果的本地 GET 服务和虚构测试数据。请求参数会出现在 URL 及服务访问日志中。程序不会查找其他端点、处理登录、携带 Cookie、跟随跳转或读取客户端的现有连接。

## 运行独立软件验证

```sh
npm ci --ignore-scripts
npm run build
node examples/json/demo.mjs
```

这个命令启动受限的 [JSON Server 测试实例](../../examples/json/warehouse.mjs)，仅让本机 GET 请求访问临时商品集合。分页、筛选和 JSON 返回格式由安装的 JSON Server 1.0.0-beta.3 提供。示例通过 CLI 学习，再通过官方 SDK 发起实际 MCP 调用。

| 步骤 | 用户提供 | 程序推断或验证 |
| --- | --- | --- |
| 输入映射 | `input.aisle` 和对应查询 `query.bin` 在各组样例里的实际值 | 两列值一致，建立 `aisle → bin` 的对应关系 |
| 结果投影 | 每件商品的名称 `label` 和数量 `stock` | 结果集位于 `/data`，两个字段在每行的 `/product/details/name`、`/inventory/units` |
| 分页 | 页码参数和页长参数、每页条数、总页数与总条数所在位置、行的唯一键、页数上限 | 固定端点从第一页起步。每页数量、总量及各行唯一性都需符合声明 |
| 复验 | 单独留出南区记录 | 既定映射匹配全部预期结果。另用未提供的区域查到 5 条、1 条和 0 条记录 |

[完整样例文件](../../examples/json/examples.json)中有三组样例。前两组一共请求三页，最后一组请求一页。一次训练最多接收八组样例。只读工具生成后仍须明确授权。

## 接入自己的测试服务

例如服务已有过滤参数 `bin`，目标查询地址为 `http://127.0.0.1:4310/products`。先根据真实业务规则准备非敏感测试样例，替换下面的服务地址和样例路径。

```sh
node dist/cli.js learn-json http://127.0.0.1:4310/products --name inventory \
  --examples examples/json/examples.json --confirm-read --tools .any2mcp/products
node dist/cli.js inspect --tools .any2mcp/products
node dist/cli.js call inventory '{"aisle":"Drawer"}' --tools .any2mcp/products \
  --allow-origin http://127.0.0.1:4310 --only inventory
```

- 每个输入需绑定一个查询参数，所有样例采用相同键集。参数与业务输入同名时可省略所有 `query`。名称不同时，程序按多组值逐列匹配，不根据名称相似度猜测。输入为 1 至 256 字符的字符串，无控制字符和首尾空白。仅接受简单字段名。
- `output` 为一个非空对象或同类对象数组。列值为字符串、布尔值或有限数值，要求类型稳定。选取至少两组非空训练样例，每个输入和输出列应有不同值。不要使用动态时间或包含个人信息的列。数值按 JavaScript Number 表示，超出安全整数范围会被拒绝，需要精确表示的小数或编号应由服务返回字符串。
- 单条对象输出直接映射为 MCP 字符串字段。数组输出附带字符串 `count` 和 `rows`。`rows` 是仅含所选列、保留原始基本类型的 JSON 数组文本，最多 4096 个字符。单独的列字段只有在恰好一条记录时才有值，其他情况均为空字符串。使用者应检查 `count` 或让后续步骤明确拒绝空值。
- 需要分页时，`pagination` 指定页码与页长的参数名 `page` 和 `perPage`、页长 `size`、最多访问的页数 `maxPages`，以及页数 `pages`、总记录数 `total`、行内唯一键 `key` 的路径。必须有一次训练跨页。只支持从 1 开始的数字页码，页长最多 50，最多 10 页、100 条记录。每页最多 512 KiB，每次查询累计最多 2 MiB，查询总时限 7.5 秒。记录会变动的服务仍需提供一致性快照才能保证完整性。
- 映射只选择具名对象属性，最多八层，允许根数组。路径使用 [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901.html) 的简单名称子集。拒绝数组下标、重复映射和任何训练阶段无法区分的候选。不会把示范值、完整响应或未选择的字段写入工具。

## 从查询接到原生应用

在有本地图形会话和 Swift 工具链的 macOS 上，先审阅 [StockDesk.swift](../../examples/native/StockDesk.swift) 和[原生代码信任边界](../desktop/native.md)。然后执行 `node examples/stock.mjs`。

[库存演示](../../examples/stock.mjs)将商品数量命名为 `inventory`，再通过训练样例学习原生应用怎样从库存中扣除预留。用户只指定目标工具与两个输入 `aisle`、`held`。程序匹配中间字段，生成两个角色及固定版本的 MCP 配置。客户端只获得 `available_stock`。示例用 20 个未参与学习的货位与独立计算结果逐一比较。零匹配和多匹配都会因缺少唯一数量而停止。

## 失效处理

`JSON_AMBIGUOUS_QUERY`、`JSON_AMBIGUOUS_OUTPUT` 表示存在多个匹配，需增加能区分业务字段的训练组。`JSON_HOLDOUT` 表示训练匹配未通过独立样本。`JSON_FIELD_DRIFT`、`JSON_COLLECTION`、`JSON_PAGINATION`、`JSON_DUPLICATE` 表示响应已偏离学习时的约定，操作停止，不返回截断的部分结果。`JSON_RESPONSE` 只报告请求或解析失败，不回显业务内容。学习会核对已选字段，未选字段发生变化时可以继续运行。

详见[真实服务、异常响应与拒绝用例](../../test/json.test.mjs)。
