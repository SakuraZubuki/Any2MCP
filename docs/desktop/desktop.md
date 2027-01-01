# macOS 桌面应用接入

## 从应用路径生成服务

`analyze` 不带输出目录时只读应用包。识别文档角色、类型、系统服务和应用自身脚本字典中的公开声明。字典里引用的外部套件只统计数量，不加载、不执行。`None` 角色不表示支持编辑。没有匹配的执行器时，`provider` 为空。可另行评估[窗口接入](desktop-live.md)，它需要图形会话和系统授权。

```sh
node dist/cli.js analyze /System/Applications/Notes.app
node dist/cli.js analyze '/Applications/Visual Studio Code.app' \
  --out .any2mcp/code --confirm-open --confirm-trials --only lsp_json_format
```

| 执行接口 | 试验依据 | 可交付的结果 |
| --- | --- | --- |
| LibreOffice Writer | 在所选应用包的 `writer.xcd` 中筛选有验证器的导出过滤器，检查命令行选项，在禁止联网的临时环境中导出合成双语文本 | `export_odt` 和 `export_docx` 导回纯文本比对。`export_pdf` 在运行时只检查结构。 |
| LibreOffice Calc | 在同一安装的 `calc.xcd` 中识别表格导出和回读过滤器，试验中文、前导零、空单元格及嵌入引号 | `export_ods` 和 `export_xlsx` 接受 `rows`，导出后重新打开文件并逐格核对 |
| [兼容编辑器](lsp.md) | 从内置语言服务声明和实际程序识别候选，在临时目录协商能力并试用两组样本。已实测 VS Code 和 Qoder CN IDE | 限定子集的 JSON、CSS、HTML 格式化、符号和折叠范围。只运行内置语言服务，不操作编辑器窗口。 |

`--only` 限制试验和发布范围。试验只处理合成输入。Office 导出还需要 `--confirm-edit`。先检查再授权时，用 `--expect` 指定检查返回的 `sourceDigest`，摘要不一致即停止。只指定可信应用，关键组件摘要没有覆盖全部依赖。服务每次启动会检查接口和身份变化。声明数、候选动作数、通过试验的动作数分别记录。工具清单中的 `native_read` 仅供查验当前连接的结果。

按[首页](../../README.md)生成 Writer 服务并按[本机模型说明](live-agent.md)启动模型后，可验证跨软件协作。把两个摘要替换成各自 `report.json` 中的 `pin`。使用独立的、可公开作为样本的输入。`--confirm-share` 允许模型在两个服务之间传递信息。

```sh
node dist/cli.js live-agent .any2mcp/code --pin "$CODE_PIN" \
  --with .any2mcp/writer --with-pin "$WRITER_PIN" \
  --confirm-open --confirm-edit --confirm-share \
  --endpoint http://127.0.0.1:18742 --model local-operator \
  --goal '第一个软件把这段 JSON 格式化，第二个软件把格式化结果原样导出成一份 ODT，保留所有换行和空格，不加标题。{"team":{"name":"流星","total":37}}' \
  --out .any2mcp/office-export
```

检查 `session.json` 中两步的输出和输入是否一致。第一份应用结果在 `native.json`，第二份在 `other-native.json`。导出资源只在本次连接内有效，每种格式保留最后一次成功结果。客户端核对文件大小和 SHA-256 后保存为 `other-result.odt`。Writer 输入最多 4096 个 UTF-16 码元、128 行，限纯文本，不接受网址或文件路径参数。

Calc 的输入是 1 至 128 行、2 至 16 列的矩形字符串数组。每格最多 512 个 UTF-16 码元，原文及编码后的表格各最多 4096 个码元。按文本保留前导零。空行、全空末列、首尾空白、公式和外部引用会被拒绝。可在上面的编辑器命令中追加 `--only lsp_json_symbols`，然后让模型提取 JSON 键名和所在行，再用 Calc 把这两列导出为 XLSX。结果文件为 `other-result.xlsx`。

## 复验已经批准的动作

用原服务 `report.json` 的 `pin` 核对 `live.json`。复验始终从命令行指定的可信应用读取接口，旧服务不必能够启动。以下命令只输出对比报告，导出工具另加 `--confirm-edit`。

```sh
node dist/cli.js review-native .any2mcp/code --pin "$CODE_PIN" \
  --app '/Applications/Visual Studio Code.app' --confirm-open --confirm-trials
```

`unchanged` 表示相同动作仍通过试用，且说明、参数、写权限和逐项验证证据一致。`changed` 给出差异原因。`removed` 表示没有再通过，`failed` 单列仍有候选但试用失败的动作。`untried` 表示超出旧授权范围。不同应用标识会直接拒绝。

确认差异后，在命令中追加 `--expect "$SOURCE_DIGEST" --out .any2mcp/rechecked`。使用新报告中的 `sourceDigest`，路径或摘要改变时必须提供。新服务只发布 `unchanged` 中的动作和读取工具。没有合格动作时 `service` 为空，不生成目录。旧服务保持原样。0.35 版缺少逐项验证证据，只能对比，需重新授权运行 `analyze`。

## 按应用标识查询

支持两种证据来源。对已安装的软件，输入一个明确的 bundle ID，查询应用声明的文档角色与脚本命令签名。对仓库自带的 MeasureDesk，直接从 AppKit 控件读取标识和辅助功能标签，逐一验证按钮动作，并把核验过的控件注册为可调用工具。

两者都按具体应用授权，调用方式见下表。

| 目标 | 输入 | 结果 | 实际效果 |
| --- | --- | --- | --- |
| `org.any2mcp.MeasureDesk` | `text` | 十进制字符串 `result` | 在演示应用的临时进程内，填写文本框并触发指定按钮 |
| `com.apple.TextEdit` 等 | `uti` | `Editor`、`Viewer`、`Shell` 或多个已声明角色 | 读取应用包中的文档类型声明，不打开用户文件 |
| `com.apple.finder` 等 | `command` | 命令名称、参数名与返回类型摘要 | 仅读取脚本字典。查询 `open` 只会返回命令签名 |

## 试用原生控件

需要 macOS 和已经安装的 Swift 开发工具。MeasureDesk 还需要本地图形会话。保留仓库中的 [Swift 源文件](../../examples/desktop/MeasureDesk.swift)，运行时会从固定位置加载它。以下命令在仓库根目录执行。

```sh
npm run build
node dist/cli.js learn-desktop org.any2mcp.MeasureDesk --tools .any2mcp/desk
node dist/cli.js inspect --tools .any2mcp/desk
node dist/cli.js call desktop_measuredesk_characters '{"text":"Hello! 🔬"}' --tools .any2mcp/desk --allow-desktop org.any2mcp.MeasureDesk
```

预期输出为 `{"result":"8"}`。输入一律通过标准输入传给固定 Swift 助手。控制范围仅限该进程自己创建的控件，不需要读取用户窗口、请求辅助功能权限或调用 Apple Events。

四种控件使用同一个 Unicode 样本做预检，每个按钮应该给出不同答案。

| 工具后缀 | 语义 | 对 `é 😀\nXY` 的预期结果 |
| --- | --- | --- |
| `characters` | Swift Character 数，即扩展字素簇数 | 6 |
| `words` | 用空白字符分隔的非空片段数，不做自然语言分词 | 3 |
| `lines` | 按换行符拆分，保留空行 | 2 |
| `bytes` | UTF-8 字节数 | 10 |

如需手动对照相同的原生控件，在图形会话中可单独运行 `swift examples/desktop/MeasureDesk.swift --show`。MCP 调用不打开演示窗口。

## 查询指定软件的公开声明

```sh
node dist/cli.js learn-desktop com.apple.TextEdit --tools .any2mcp/desk
node dist/cli.js call desktop_textedit_document_role '{"uti":"public.rtf"}' --tools .any2mcp/desk --allow-desktop com.apple.TextEdit
node dist/cli.js learn-desktop com.apple.finder --tools .any2mcp/desk
node dist/cli.js call desktop_finder_command_help '{"command":"count"}' --tools .any2mcp/desk --allow-desktop com.apple.finder
```

应用 ID 区分大小写。通过 [NSWorkspace 的 bundle ID 查询接口](https://developer.apple.com/documentation/appkit/nsworkspace/urlforapplication%28withbundleidentifier%3A%29)定位所选应用，核对 Info.plist 内的实际身份。只解析 [CFBundleDocumentTypes](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundledocumenttypes) 中的 LSItemContentTypes 及其角色，以及 OSAScriptingDefinition 指定的本地 sdef 文件。没有声明的能力不会注册。命令签名不展开外部实体、导入词典或复杂嵌套类型。同名重载会被排除。

调用阶段会重新读取声明。应用版本、文档类型、命令签名或控件改变时，旧清单不能返回成功。请先核对变化，再使用新目录重新学习。授权标识、版本和元数据摘要没有代码签名鉴别功能，请仅指定可信应用。

## 验证

在已有构建上执行 `node --test test/desktop.test.mjs`。纯数据编译和输入校验测试跨平台工作。macOS 集成测试还会实际运行 [NSControl.sendAction](https://developer.apple.com/documentation/appkit/nscontrol/sendaction%28_%3Ato%3A%29)、读取系统应用公开声明，以及测试不存在的目标和版本变化。缺少开发工具或图形会话时，相关测试会标记跳过。

本机实测的 TextEdit 1.21 声明了 15 种文档类型，Preview 11.0 声明了 58 种，Finder 27.3 提供了 24 个可查询的命令签名。结果随系统版本而变。`learn-desktop` 只查询声明，不发送 Apple Events 或写入文档。要操作已授权窗口，参见 [macOS 测试窗口](desktop-live.md#macos-测试窗口)。
