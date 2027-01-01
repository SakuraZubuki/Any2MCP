# 接入自有的只读 MCP 服务

`peer` 把你已经审核过的独立本机 SDK 服务接到 Any2MCP。适合单位转换、代码表、内部计费规则等纯计算功能。先检查对方暴露的工具，再逐项选择、用样例验证并授予本地别名，最后可以同其他工具组成工作流。

**只运行自己信任的服务。** 发现和学习都会执行入口代码。[MCP 的工具标注](https://modelcontextprotocol.io/specification/2025-11-25/schema#toolannotations)只提供提示，声明只读不能证明实际行为。运行前应检查整个入口、自身安装的 SDK 及其依赖，确认代码只做本机纯计算，不访问网页、文件、个人信息或其他程序。不要向它提供密钥或私密样例。进程和模块限制无法安全运行不受信任的代码。

## 运行馆藏配送示例

安装依赖后，在仓库根目录运行 `npm run build && node examples/peer/demo.mjs`。[示例](../../examples/peer/demo.mjs) 启动[单文件服务](../../examples/peer/service.mjs)，发现三项方法。两个方法具有明确的只读和封闭环境声明。第三个 `legacyLabel` 缺少标注，仅显示拒绝原因 `PEER_EFFECT`。前两个方法各使用两组训练样例和一组独立留出样例。

| 步骤 | 输入 | 结果 |
| --- | --- | --- |
| `hall_code` 读取[合成展品 CSV](../../examples/dataset/works.csv) | 展品编号 `002` | 展厅代码 `H-20` |
| `delivery_zone` 调用 `deliveryZone` | 展厅代码 `H-20` | 配送区 `West`、时效 `2` 天 |
| `freight_cost` 调用 `estimateFreight` | 配送区 `West`、重量 `1501` 克 | 每 500 克 180 分，向上取整至 4 份，共 `720` 分 |

[工作流](../../examples/peer/quote.json) 实际经过 stdio MCP。最终结果为 `{"zone":"West","days":"2","cents":"720"}`。示例只使用虚构费率，退出后清理临时目录。

## 逐项学习和授权

```sh
npm run build
peer=examples/peer/service.mjs
tools=$(mktemp -d)

node dist/cli.js discover-peer "$peer" --confirm-peer
node dist/cli.js learn-peer "$peer" --confirm-peer --operation deliveryZone \
  --name delivery_zone --examples examples/peer/zones.json --tools "$tools"
node dist/cli.js call delivery_zone '{"hall":"H-40"}' --tools "$tools" \
  --allow-peer "$peer" --allow-peer-tool delivery_zone --only delivery_zone
```

这里的 `H-40` 未参与学习，返回 `{"zone":"South","days":"4"}`。继续执行以下命令即可保留第二个方法，复现跨来源工作流。

```sh
node dist/cli.js learn-peer "$peer" --confirm-peer --operation estimateFreight \
  --name freight_cost --examples examples/peer/freight.json --tools "$tools"
node dist/cli.js learn-dataset examples/dataset/works.csv --name hall_code \
  --column 展厅代码 --tools "$tools"
node dist/cli.js run examples/peer/quote.json '{"item":"002","grams":"1501"}' \
  --tools "$tools" --allow-dataset examples/dataset/works.csv \
  --allow-peer "$peer" --allow-peer-tool delivery_zone --allow-peer-tool freight_cost \
  --only hall_code --only delivery_zone --only freight_cost
```

- `--confirm-peer` 仅确认本次启动。发现读取[初始化信息](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)和工具目录，报告工具名、可支持的字段与限制，或拒绝原因。不会执行 `tools/call`，也不会转发服务说明、行为指令或原始 Schema。
- `--operation` 选择对方的确切方法，`--name` 为该方法设置本地工具名。每次只学习一项。示例文件为 `[{ "input": {...}, "output": {...} }]`，每组包含该方法的所有字段。参见[配送区样例](../../examples/peer/zones.json)和[计费样例](../../examples/peer/freight.json)。
- 一共需要 3 至 12 组互异的输入。训练组的期望输出至少有两种。最后一组只在前面各组全部通过后交给新的服务进程。只发送输入值，不把期望答案告诉服务。任何结果不符都停止学习。
- 学习不会赋予运行权限。会话启动时 `--allow-peer <file>` 绑定入口内容摘要，`--allow-peer-tool <name>` 逐一批准**本地别名**。两者缺一不可，`--only` 可继续缩小范围。单独解析文件授权不会启动服务。多个别名共享一个入口时只需批准该文件一次。
- 清单保留本地别名、对方方法名、服务名和版本、文件及工具定义摘要、字段类型约束和验证组数。它不保存本机路径、服务源码、样例、启动命令或服务提供的提示。字段名和枚举属于公开接口，请勿在其中填写私密数据。

## 支持的单文件接口

[工具协议](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)允许不同形式的返回值。本适配器接受其中可严格复核的子集。

- 一个 UTF-8 `.mjs` 普通文件，最多 256 KiB，不接受入口符号链接。须能自行连接 `StdioServerTransport`。不支持服务工作区、外部配置、用户启动参数、相邻脚本、动态导入和网络传输。
- 可静态导入本项目提供的 `@modelcontextprotocol/sdk/server/mcp.js` 的 `McpServer`、`server/index.js` 的 `Server`、`server/stdio.js` 的 `StdioServerTransport`、`types.js` 的 `ListToolsRequestSchema` 和 `CallToolRequestSchema`，以及 `zod` 的 `z`。SDK 子路径均以 `@modelcontextprotocol/sdk/` 开头。
- 方法须明确声明 `readOnlyHint: true`、`destructiveHint: false` 和 `openWorldHint: false`。拒绝需异步任务协议的方法。工具名、本地别名和字段名仅允许以英文字母开头的 1 至 63 个字母、数字或下划线。名称检查保守地排除常见的命令、凭据、查询、网络和写入接口，可能误拒绝部分名称。
- 输入、输出各为 1 至 16 个必填字符串字段的对象。要求 `additionalProperties: false`，并在 `required` 中列出全部属性。支持字符串的 `minLength`、`maxLength` 和最多 32 个互异的非空短枚举值。字段值最多 4096 个 UTF-16 代码单元，枚举单项最多 64 个。允许字母、组合标记、数字、空格、下划线、百分号、加号、减号、逗号、圆括号及普通十进制小数。不能传入脚本、路径、命令或网址作为执行配置。
- 只采用通过完整字段验证的 `structuredContent`。允许空的 `content`，也可按 MCP 兼容建议附带一个内容等价的 JSON 文本块。错误标记、缺失或多余字段、类型错误、枚举不符、文本回退不一致以及其他媒体块都会导致调用失败。
- 服务版本、方法标注和输入输出定义均参与复核。每次调用重新读取入口并核对摘要，在新的进程内比较服务版本及方法签名。调用结束后再复查方法和源文件。目录变更通知、方法移除或内容漂移都会中止操作。更新后应重新审阅和学习。版本和结构相同也不能保证所有业务结果都正确。

## 进程边界与验证

[宿主](../../src/peer/session.ts)通过官方 SDK 的 [stdio 传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)启动 `process.execPath` 和固定的项目[加载器](../../src/peer/runner.ts)。它将已核对的入口字节复制到独立的临时目录，在此目录启动子进程。子进程环境覆盖 SDK 默认继承的变量，主目录和临时目录重定向到本次运行的目录。不会转发原始标准错误。

加载器启用 [Node 权限模型](https://nodejs.org/api/permissions.html)，允许读取加载器、服务快照、当前包的 package.json 以及 SDK 和 Zod 所在的 node_modules 目录。安装器提升依赖时，这可能是上层项目的依赖目录。它以 [SourceTextModule](https://nodejs.org/api/vm.html#class-vmsourcetextmodule) 链接固定的 SDK 模块，不向服务上下文注入 `process`、`require` 或 `fetch`。**Node 明确说明 vm 不能充当安全沙箱**。这些措施减少意外访问，不能替代对服务源码和本机依赖的审核。使用项目支持的 Node 运行环境，须具备权限模型及 VM 模块支持。

单次 SDK 请求超时 2.5 秒，单个会话 12 秒后开始关闭。目录最多 4 页、128 项，传输接收缓冲区上限 512 KiB，单个宿主至多同时启动 4 个子进程。每次退出服务后清理临时目录。

运行 `npm run build && node --test test/peer.test.mjs` 可复现[专项测试](../../test/peer.test.mjs)，覆盖高层与低层 SDK、分页、单独留出验证、双重授权、版本与工具变化、入口移除、超时和后续重试。
