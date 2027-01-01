# 从 GraphQL SDL 导入只读工具

`import-graphql` 离线编译用户提供的本地 SDL 文件。每个支持的查询根字段对应一个 `graphql_` 前缀的 MCP 工具。适用对象是已经确认可公开读取、无需登录的本机服务。SDL 描述了字段类型，无法保证服务端的解析函数没有副作用。

## 运行时刻表示例

安装项目依赖后，在仓库根目录执行下面的命令。

```sh
npm run build
node examples/graphql/demo.mjs
```

[演示脚本](../../examples/graphql/demo.mjs) 启动使用 graphql-js 执行查询的[本地服务](../../examples/graphql/service.mjs)，导入[时刻表 SDL](../../examples/graphql/timetable.graphql)，通过 MCP 查询车次，再把出发站传给站台工具。服务只接受示例预先登记的四份查询。示例结束时会关闭服务并删除临时清单。

| SDL 根字段 | 结果 | 用途或原因 |
| --- | --- | --- |
| `trip` | `graphql_trip` | 按 ID 查询一趟车，展开嵌套的出发站和站台 |
| `departures` | `graphql_departures` | 把展开的输入还原为结构化过滤条件，返回匹配车次列表 |
| `directions` | `graphql_directions` | 按站名返回单个字符串 |
| `routes` | `graphql_routes` | 无参数，返回线路名列表 |
| `byTags` | `UNSUPPORTED_LIST` | 输入含列表参数 |
| `reserve`、`changed` | `NOT_A_QUERY` | 分别是写入和订阅操作 |

## 手动导入和调用

在第一个终端运行 `npm run build` 和 `node examples/graphql/service.mjs`。将它打印的 `base=http://127.0.0.1:...` 变量赋值行复制到第二个终端，在仓库根目录执行下列命令。

```sh
tools=$(mktemp -d)
node dist/cli.js import-graphql examples/graphql/timetable.graphql \
  --url "$base/graphql" --tools "$tools" \
  --operation trip --operation departures --operation directions

node dist/cli.js call graphql_departures \
  '{"filter_region":"COAST","filter_criteria_limit":"2","filter_criteria_minRating":"4.1","filter_criteria_includeFull":"false"}' \
  --tools "$tools" --allow-origin "$base" --only graphql_departures

node dist/cli.js pipe graphql_trip.start_station graphql_directions.station \
  '{"code":"T1"}' --tools "$tools" --allow-origin "$base" \
  --only graphql_trip --only graphql_directions
```

第一次调用只返回一趟仍有余位的车。`count` 是 `"1"`，`start_station` 是 `"海港"`。第二次调用通过 `pipe` 传递字段，返回 `{"value":"海港 · 3 号站台"}`。结束后可以用 Ctrl+C 关闭服务。

`--operation` 可重复，值为原始根字段名。省略该选项时，报告会列出所有根字段的处理结果。`report.summary` 给出 `accepted`、`rejected` 和 `skipped` 数量。没有可安装工具时命令退出码非零，不会生成文件。重复导入不会覆盖已有同名清单。导入不授予调用权限，运行时必须指定 `--allow-origin`，可用 `--only` 限定工具。

## 数据如何映射

- 调用方只传入命名字符串字段。程序按类型还原 `String`、`ID`、32 位有符号 `Int`、有限 `Float`、`Boolean` 和枚举。布尔值只接受 `"true"` 或 `"false"`。嵌套输入对象用下划线展开，例如 `filter_criteria_limit` 会还原到 `filter.criteria.limit` 的整数值。
- 所有被导入的参数和输入对象字段都要显式提供，包括在 SDL 中可以省略或带默认值的字段。当前工具不表达 `null`。即使 SDL 允许空值，实际返回 `null` 也会导致调用失败。
- 单个标量通过 `value` 输出。对象的嵌套属性展开为字符串字段，例如 `start.platform` 变为 `start_platform`。同名冲突时拒绝整个根字段。
- 根列表的 `count` 是十进制字符串，`rows` 是 JSON 数组字符串。数组内容保留数值和布尔类型，单个标量行使用 `value` 键。只有一条结果时填入快捷字段，零条或多条时快捷字段为空字符串。每次最多 50 行，序列化后最多 4096 个 UTF-16 代码单元。
- 最多 16 个展开输入和 16 个输出，列表的 `count`、`rows` 占用两个输出名额。对象最多展开四层。递归对象、包含参数的嵌套字段、自定义标量、接口或联合类型、嵌套列表和依赖指令的字段不在支持范围内。

## 查询与验证边界

导入只解析本地 SDL，拒绝包含可执行操作或片段的文件。编译器用 graphql-js 构造并验证单一根字段的查询语法树，禁止内省、写入和订阅。清单记录精确端点、字段、变量类型、投影映射、规范化 SDL 摘要 `source.documentDigest` 和固定查询摘要 `source.queryDigest`。接口不接受自定义请求头或查询文本。参数只进入 JSON 的 `variables` 对象。

端点限于 `http://127.0.0.1:端口/固定路径`，端口至少为 1024。服务连接使用固定的 HTTP POST 发送 GraphQL 查询，不带凭证，不跟随重定向。每次请求限时 5 秒，响应最多 512 KiB。仅接受 HTTP 200、UTF-8 编码的 `application/json` 或 `application/graphql-response+json`。响应必须只有 `data` 且所有字段及类型都与投影一致。包含 `errors`、额外字段、缺失字段或部分结果的响应会整体失败。错误消息不会回显远端响应或变量值。

运行 `npm run build` 和 `node --test test/graphql.test.mjs` 可复现[集成测试](../../test/graphql.test.mjs)。实现参考 [graphql-js 16 API](https://www.graphql-js.org/api-v16/graphql/)、[SDL 与模式工具](https://www.graphql-js.org/api-v16/utilities/) 和 [GraphQL HTTP 请求说明](https://graphql.org/learn/serving-over-http/)。
