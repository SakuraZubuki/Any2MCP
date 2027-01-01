# 从编辑器内置语言服务生成 MCP 工具

从应用路径接入时，使用[桌面入口](desktop.md)的 `analyze`。该入口检查应用标识、内置扩展的语言激活声明、服务包和程序文件，兼容单文件 ES 模块和带编号分片的 CommonJS 包。只加载选定语言的内置服务副本，不扫描用户扩展。程序文件变化会使旧服务失效。仅选择可信软件，摘要可识别变化，无法证明来源可信。

## 旧版固定安装入口

`discover-lsp` 独立启动本机 VS Code 的 JSON、CSS 和 HTML 语言服务器。Any2MCP 先通过标准输入输出协商能力，再用两份合成文档校验每项结果。只有服务器声明支持且实际通过校验的操作才会生成工具。发现报告中，`advertised` 表示声明的能力，`verified` 表示验证通过的能力。

### 试用

当前支持 macOS 的稳定版 Visual Studio Code 1.151.0，安装位置为 `/Applications/Visual Studio Code.app`。本机实测 Node.js 20.20.2。安装项目依赖后运行 `npm run build && node examples/lsp/demo.mjs`，即可通过[演示程序](../../examples/lsp/demo.mjs)在临时目录内完成发现和独立 MCP 调用。本机验证了 9 个工具。

要保留清单，可以在仓库根目录使用新的工具目录。

```sh
npm run build
node dist/cli.js discover-lsp --confirm-lsp --tools .any2mcp/lsp
node dist/cli.js call lsp_json_format '{"text":"{\"stock\":8}"}' --tools .any2mcp/lsp --allow-lsp json --only lsp_json_format
```

最后一条命令返回以下对象。

```json
{ "text": "{\n  \"stock\": 8\n}" }
```

`--confirm-lsp` 只确认发现阶段的合成文档测试。提供服务时，使用 `--allow-lsp json`、`--allow-lsp css` 或 `--allow-lsp html` 分别授权，可重复传入。使用 `--only` 可进一步限定工具。批量发现入口为 `learn-kit --with-lsp`。

## 工具与返回值

每种语言都尝试三个操作。工具名中的 `LANG` 替换为 `json`、`css` 或 `html`。输入只有 `text` 字段。

| 工具 | 公共协议方法 | 返回值 |
| --- | --- | --- |
| `lsp_LANG_format` | [textDocument/formatting](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/language/formatting.md) | `text` 为按两空格缩进的文本 |
| `lsp_LANG_symbols` | [textDocument/documentSymbol](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/language/documentSymbol.md) | `result` 为 JSON 数组字符串，每项含符号名 `name`、LSP 数字类型 `kind` 和起始位置 `line`、`character` |
| `lsp_LANG_folds` | [textDocument/foldingRange](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/language/foldingRange.md) | `result` 为 JSON 数组字符串，每项含 `startLine`、`endLine`，包含结束行 |

行列从 0 开始，列号按 UTF-16 码元计数。符号树按深度优先展开，舍弃值、详情和 URI。未找到符号或折叠范围时返回字符串 `[]`。例如向 `lsp_css_symbols` 传入 `.inStock{color:green;}`，解析 `result` 后得到 `[{"name":".inStock","kind":5,"line":0,"character":0}]`。

## 文档范围

只处理使用 LF 换行的内存文本。输入和每个输出字段最多 4,096 个 UTF-16 码元。拒绝无效 Unicode、控制字符、外部 URI 和额外参数。完整规则见[文本与结果校验](../../src/lsp/text.ts)。

- JSON 只接受对象或数组。最多 16 层、256 个值，键名不重复，拒绝反斜杠、美元符号、模式声明和引用。
- CSS 只接受简单标签、类或 ID 选择器，每条规则只有一个选择器。属性值为字面文本，例如 `color:green`、`margin:0 auto`。不支持导入、函数、嵌套规则和资源地址。
- HTML 支持成对的基础标签及纯文本，例如 `<article><p>库存</p></article>`。标签必须小写、正确嵌套且无属性。拒绝脚本、样式、注释、外部资源和嵌入式语言。

格式化仅接受有效范围内无重叠的编辑，拒绝截断代理对、改变非空白字符或超出文档边界的结果。JSON 还要保持解析后内容相等。若缩进扩展后超过输出上限，调用失败，不截断文档。

## 发现与执行边界

1. `discover-lsp` 只检查[预先审阅的本机入口](../../src/lsp/model.ts)。核对 VS Code 产品标识、版本、扩展清单和服务器入口摘要。JSON 服务器版本为 1.3.4，CSS 和 HTML 均为 10.0.0。HTML 还需核对同一安装中 TypeScript 6.0.3 的包清单和主模块摘要。未安装或不匹配的服务会在报告里注明，其他语言可继续发现。
2. 每次启动将核验过的服务器代码快照放入独立临时目录。子进程使用 [Node.js 权限选项](https://nodejs.org/docs/latest-v20.x/api/cli.html#--allow-fs-read)限定文件读取范围，没有文件写入、原生扩展、用户配置或外部命令权限。文档只走管道，不写入磁盘。临时目录随进程结束清理。不会启动 VS Code 窗口或连接已有会话。
3. 按 [LSP 3.17 规范](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/)发出 [initialize](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.17/general/initialize.md) 和 `initialized`，使用固定 `untitled:` 标识开关内存文档。没有工作区。仅请求表中的功能，收到服务器反向请求即停止。只忽略当前合成文档的诊断通知。
4. 根据 VS Code 的 [JSON](https://github.com/microsoft/vscode/blob/main/extensions/json-language-features/server/src/jsonServer.ts)、[CSS](https://github.com/microsoft/vscode/blob/main/extensions/css-language-features/server/src/cssServer.ts) 和 [HTML](https://github.com/microsoft/vscode/blob/main/extensions/html-language-features/server/src/htmlServer.ts) 初始化选项请求格式化，禁用直接加载模式与文件的协议，不提供自定义数据路径或嵌入脚本。仅接受上述文档子集。两个入口都用 macOS 系统沙箱限制子进程联网和写文件。
5. 清单记录语言、操作、版本、入口摘要、字段和复验摘要。调用时先重新核验安装，在新进程中重做协商和两份合成文档测试。通过后才提交本次输入。正常结束使用 `shutdown` 和 `exit`。每个子进程限时 6 秒，V8 老生代限制为 80 MiB，同时最多启动 3 个子进程。每条消息上限为 256 KiB，总计不超过 80 条、1 MiB。协议错误或超时只结束本次创建的进程。

## 验证与排查

构建后执行 `node --test test/lsp*.test.mjs`。已审阅两款编辑器的标准安装时可加环境变量 `ANY2MCP_LSP_BUNDLE_TEST=1` 验证实际调用。固定版本不可用时跳过实机测试，保留协议、契约、输入输出与权限检查。

| 错误 | 处理方式 |
| --- | --- |
| `LSP_UNAVAILABLE`、`LSP_CHANGED` | 核对官方安装、版本和清单。新版本需要先审阅并更新支持范围，再重新发现 |
| `LSP_INPUT`、`LSP_OUTPUT` | 检查文档子集、范围及返回长度 |
| `LSP_CAPABILITY`、`LSP_PROBE` | 协商或合成文档复验与已有工具不符，重新核对发现报告 |
| `LSP_PROTOCOL`、`LSP_CLOSED`、`LSP_TIMEOUT` | 确认固定版本依赖和 Node.js 权限支持，检查主机负载 |
| `LSP_BUSY` | 减少并行调用 |
