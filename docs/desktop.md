# macOS 桌面应用接入

支持两种证据来源。对已安装的软件，输入一个明确的 bundle ID，查询应用声明的文档角色与脚本命令签名。对仓库自带的 MeasureDesk，直接从 AppKit 控件读取标识和辅助功能标签，逐一验证按钮动作，并把核验过的控件注册为可调用工具。

两者都按具体应用授权，调用方式见下表。

| 目标 | 输入 | 结果 | 实际效果 |
| --- | --- | --- | --- |
| `org.any2mcp.MeasureDesk` | `text` | 十进制字符串 `result` | 在演示应用的临时进程内，填写文本框并触发指定按钮 |
| `com.apple.TextEdit` 等 | `uti` | `Editor`、`Viewer`、`Shell` 或多个已声明角色 | 读取应用包中的文档类型声明，不打开用户文件 |
| `com.apple.finder` 等 | `command` | 命令名称、参数名与返回类型摘要 | 仅读取脚本字典。查询 `open` 只会返回命令签名 |

## 试用原生控件

需要 macOS 和已经安装的 Swift 开发工具。MeasureDesk 还需要本地图形会话。保留仓库中的 [Swift 源文件](../examples/desktop/MeasureDesk.swift)，运行时会从固定位置加载它。以下命令在仓库根目录执行。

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

本机实测的 TextEdit 1.21 声明了 15 种文档类型，Preview 11.0 声明了 58 种，Finder 27.3 提供了 24 个可查询的命令签名。结果随系统版本而变。这些声明只说明应用声称支持什么。独立第三方应用的实时窗口控制、Apple Events 执行和写入均未接入。
