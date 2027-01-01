# 从 OpenRPC 文档生成只读 MCP 工具

`import-rpc` 从本地 JSON 文件离线编译逐项选中的方法。它不会查询服务、调用 `rpc.discover`、读取外部引用或自动批准执行。每个工具绑定一个固定的 JSON-RPC 2.0 方法和一个本机 HTTP 地址。

只适用于你有权使用并已独立核实的本机纯计算或只读测试服务。方法名称和文档里的只读声明都不能保证服务端无副作用。不要使用生产服务、登录接口、凭据、个人数据或能够执行脚本和查询表达式的服务。

## 一次跑完

安装开发依赖后在仓库根目录运行 `npm run build && node examples/rpc/demo.mjs`。[演示](../../examples/rpc/demo.mjs) 用 [json-rpc-2.0](https://github.com/shogowada/json-rpc-2.0) 的 `JSONRPCServer` 启动[本机合成馆藏服务](../../examples/rpc/service.mjs)，离线导入[三项方法](../../examples/rpc/openrpc.json)，检查导入阶段的请求数为零，再通过 stdio MCP 执行。服务和临时目录用完即清理。

| 工具 | 参数形式 | 实测返回 |
| --- | --- | --- |
| `lookupBook` | 按名称发送 `{"code":"002"}` | `{"title":"海风","hall":"H-20"}` |
| `lookupHall` | `pipe` 将上一步的 `hall` 交给 `code`，按位置发送 `["H-20"]` | `{"name":"西馆"}` |
| `formatTitle` | 按声明顺序发送 `["海风","book"]`，样式限定为 `book` 或 `plain` | `{"formatted":"《海风》"}` |

演示还会让 `generate` 根据示例推断两步流程，详见下文。

## 单独导入和授权

若要使用同一演示服务手动复现，在第一个终端运行下列命令，保留进程。输出的地址仅在这个进程运行时有效。

```sh
node --input-type=module -e '
  import { startLibrary } from "./examples/rpc/service.mjs"
  const app = await startLibrary()
  console.log(app.origin)
'
```

在第二个终端，把 `origin` 设为上一步打印的实际地址。下面的端口是示例。

```sh
npm run build
origin=http://127.0.0.1:38591
tools=$(mktemp -d)
node dist/cli.js import-rpc examples/rpc/openrpc.json --url "$origin/rpc" \
  --method lookupBook --method lookupHall --tools "$tools"
node dist/cli.js call lookupBook '{"code":"002"}' --tools "$tools" \
  --allow-origin "$origin" --allow-rpc lookupBook --only lookupBook
node dist/cli.js pipe lookupBook.hall lookupHall.code '{"code":"002"}' --tools "$tools" \
  --allow-origin "$origin" --allow-rpc lookupBook --allow-rpc lookupHall \
  --only lookupBook --only lookupHall
```

- `--method` 必须逐个给出，没有通配符。每次选择 1 至 64 个方法。选中的任一方法缺失、不受支持或与其他选中名称仅有大小写差异时，整个选择在编译阶段失败。未选择的方法只按索引报告 `skipped`。
- 导入报告中的 `authorization` 为 `none`。调用时同时要求 `--allow-origin` 批准来源和 `--allow-rpc` 逐项批准工具名。`--only` 能进一步缩小范围。工具名和文档方法名完全相同。
- 必须使用 `http://127.0.0.1:端口/固定路径`，端口为 1024 至 65535，路径只含字母、数字、下划线、连字符和分隔斜线。拒绝用户信息、查询串、片段、路径规范化及重定向。若文档提供 `servers`，最多一个且地址须完全匹配。方法不能覆盖地址。
- 清单保留端点、方法名、参数顺序、结果形状、枚举、长度约束、版本、从零计数的方法索引和文档摘要。摘要按解析后重新序列化的 JSON 计算。空白变化不影响摘要，属性顺序变化可能影响。清单不复制说明文字或整份文档。导入只检查接口，服务端逻辑变化仍需复测。

## 文档子集

[OpenRPC 规范](https://spec.open-rpc.org/)规定了方法描述、`paramStructure`、内容描述符和 `x-` 扩展。这里的 **`x-any2mcp-read-only` 是本项目的扩展**。服务维护者核实无写入、无敏感数据和无外部访问后，才应在每个拟导入的方法上明确写入布尔值 `true`。例如下面是一个按位置传参的方法。

```json
{
  "name": "lookupHall",
  "x-any2mcp-read-only": true,
  "paramStructure": "by-position",
  "params": [
    {
      "name": "code",
      "required": true,
      "schema": { "type": "string", "minLength": 3, "maxLength": 8 }
    }
  ],
  "result": {
    "name": "name",
    "schema": { "type": "string", "minLength": 1, "maxLength": 32 }
  }
}
```

[编译器](../../src/rpc/compile.ts) 实现以下严格子集。可从[完整示例](../../examples/rpc/openrpc.json)开始。

- 文档为不超过 1 MiB 的 UTF-8 JSON，支持 OpenRPC 1.2.x 至 1.4.x。要求 `info.title`、`info.version` 和 1 至 256 个不重名的方法。独立导入和内嵌到项目文件时都会拒绝重复 JSON 属性。仅解析直接指向 `#/components/contentDescriptors/名称` 和 `#/components/schemas/名称` 的本地引用。
- 方法采用小写动词加大写开头的名称，或用下划线分词。动词限 `get`、`lookup`、`read`、`find`、`list`、`count`、`measure`、`format`、`convert`、`calculate`、`compute`、`describe` 和 `normalize`。方法名和字段名须以 ASCII 字母开头，总长至多 63 个字母、数字或下划线。另有保守的[名称检查](../../src/rpc/binding.ts)，会拒绝常见登录、凭据、写入、脚本、动态查询和网络控制名称，也可能拒绝个别无害名称。
- 1 至 16 个必填字符串参数，不能重复。支持 `by-name` 和 `by-position`。省略或指定 `either` 时按名称发送。输入为 1 至 512 个字符的标签或代码，仅允许 Unicode 字母、组合标记、数字、普通空格、下划线、连字符和句点。不能有首尾空白或连续句点。可用 `minLength`、`maxLength` 和最多 32 项的非空字符串枚举进一步收紧。枚举单项最多 64 个 UTF-16 代码单元。
- 结果为单个字符串，或含 1 至 16 个必填字符串属性的扁平对象。对象必须声明 `additionalProperties: false`，`required` 覆盖所有属性。单字符串输出使用结果描述符的名称，对象输出使用每个属性的名称。每个结果字符串最多 4096 个 UTF-16 代码单元，不接受控制字符。最小长度按 Unicode 码点校验，最大长度同时受 MCP 字段的 UTF-16 长度约束。
- 不支持通知、批量请求、可选参数、任意 JSON 数据、嵌套结果、模板、方法级服务地址、身份认证、弃用的方法及未支持的约束。MCP 调用参数不能改变方法、请求体结构、地址或请求头。

[调用器](../../src/rpc/index.ts) 按照 [JSON-RPC 2.0 请求和响应规范](https://www.jsonrpc.org/specification)生成独立的字符串 `id`，以一次 HTTP POST 发送固定方法与已验证参数。超时 5 秒，响应最多 128 KiB，仅接受 HTTP 200、UTF-8 的 `application/json` 及精确的 `jsonrpc`、`id`、`result` 三个成员。校验版本、对应的请求编号和每个返回值。重复属性、额外字段、缺失字段、类型变化或服务端错误均会失败，异常不会转发原始响应。

## 根据输入输出示例生成工作流

[内联项目](../../examples/rpc/project.mjs) 为每个来源声明 `kind: "rpc"`、`url`、完整的 `document` 对象和相同的 `name` 与 `operation`。它只选择 `lookupBook` 和 `lookupHall`，提供编号到馆名的三组样例，不指定工具顺序或中间字段。

`node examples/rpc/demo.mjs` 执行这项生成任务。独立运行时，`generate` 需要 `--confirm-samples`、`--allow-origin` 以及每个来源各自的 `--allow-rpc`。批准前检查所有示例和中间值都可以交给这些方法。系统用前两组推断出 `input.id → lookupBook.code`、`lookupBook.hall → lookupHall.code`、`lookupHall.name → hall`，将第三组留到验证阶段。生成的配置只对外提供 `locateBook`。

运行 `npm run build && node --test test/rpc.test.mjs`。[专项测试](../../test/rpc.test.mjs) 会从导出的配置重新启动 MCP，用训练和验证都没用过的 `004` 查询到 `南馆`，并验证未授权时不会向服务发送示例。
