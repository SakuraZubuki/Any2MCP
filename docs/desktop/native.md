# 从 AppKit 测试界面学习原生控件操作

`learn-native` 接收一份你审阅过的单文件 Swift 测试界面、若干组输入和期望输出。它会在新进程里构造真实的 AppKit 控件，尝试把参数填进不同的输入框，触发按钮，找出能稳定给出期望值的结果框。新增测试界面无须向 Any2MCP 登记按钮、选择器或业务算法。

**只批准你已经检查过的纯计算测试代码。** 编译和运行 Swift 源码使用本机用户权限，临时目录不提供系统级沙箱。学习时会尝试界面里的每个候选按钮，同一个按钮可能收到不同排列的参数。请先审查整个源码，确保所有操作都不会修改文件、访问网络、读写其他程序或启动外部进程。不要传入下载后未经检查的代码。

## 运行两个示例

需要 macOS、本地图形会话、已安装且选中的 Xcode 或 Command Line Tools，以及可用的 Swift 编译器和 macOS SDK。安装项目依赖后，检查下表中的两个源文件，再在仓库根目录执行 `npm run build && node examples/native/demo.mjs`。该命令仅针对这两个测试界面，自动完成学习、授权、MCP 调用和临时清单清理。

| 界面 | 从示范解决的问题 | 新输入和实测结果 |
| --- | --- | --- |
| [LetterDesk.swift](../../examples/native/LetterDesk.swift) | 单个输入框、两个按钮。输入 `a b` 时两者都给出 `A B`，第二条示范 `red bird` 才能区分全大写和词首大写 | `April days` 得到 `APRIL DAYS` |
| [StockDesk.swift](../../examples/native/StockDesk.swift) | 嵌套布局中有两个输入框、两个按钮、两个显示框。两种字段排列产生 8 条候选路径 | 在库 65、预留 12，得到 `53` |

希望保留库存工具时，选择一个新目录，执行以下命令。

```sh
npm run build
node dist/cli.js learn-native examples/native/StockDesk.swift --name available_units --examples examples/native/stock.json --confirm-native --tools .any2mcp/native
node dist/cli.js inspect --tools .any2mcp/native
node dist/cli.js call available_units '{"inventory":"65","held":"12"}' --tools .any2mcp/native --allow-native examples/native/StockDesk.swift --only available_units
```

`--confirm-native` 只确认这次学习。服务启动时，用 `--allow-native` 明确指定审阅过的源文件，用 `--only` 进一步指定工具名。可重复传入不同源文件。相同内容的重复授权会被拒绝。仅检查清单、读取授权或列出工具不会编译、运行测试程序。授权指向整个测试界面，请同时检查生成的工具清单。

## 接入另一个测试界面

1. 准备单个普通的 UTF-8 `.swift` 文件，最大 128 KiB。用 `@MainActor func makePanel() -> NSView` 返回全新的自包含界面。可以直接返回项目已有的 AppKit 视图。无需让界面知道示范值或 MCP 字段名。不要包含程序入口、顶层执行语句、弹窗或事件循环。
2. 使用常规 `NSView` 或 `NSStackView` 容器，1 至 3 个初始为空的可编辑 `NSTextField`，1 至 4 个有标题的 `NSButton`，1 至 4 个初始为空、不可编辑的 `NSTextField` 作为结果框。按钮应明确指向根视图或其子视图中的同步处理函数。按钮动作结束时应能读到非空结果。已有文字的静态标签参与布局核对，不能作为输出。隐藏控件、禁用控件、密码框、格式化输入和其他类型的控件不在支持范围内。控件树最多 64 个节点，路径深度最多 8。
3. 准备类似 [stock.json](../../examples/native/stock.json) 的独立示范文件。输入字段名由你决定。所有样例使用相同的字段集合，输入向量不能重复。训练集需要 2 至 6 条，每个字段和期望值在训练中都至少有两种不同取值。留出集另放 1 至 3 条。输入和结果均为非空字符串，长度最多 4,096 个 UTF-16 码元。

```json
{
  "training": [
    { "input": { "inventory": "20", "held": "6" }, "expected": "14" },
    { "input": { "inventory": "127", "held": "83" }, "expected": "44" }
  ],
  "heldOut": [
    { "input": { "inventory": "74", "held": "15" }, "expected": "59" }
  ]
}
```

4. 将命令中的源文件、样例、名称和输出目录替换为你的值。改变字段名后，调用参数也要同步更新，例如 `inventory` 本身没有任何内置业务含义。

## 学习和复验

[固定桥接程序](../../src/native/bridge.ts) 使用 [AppKit 的子视图树](https://developer.apple.com/documentation/appkit/nsview/subviews)以及堆栈视图的排列顺序标识控件。它使用[禁止激活的应用模式](https://developer.apple.com/documentation/appkit/nsapplication/activationpolicy-swift.enum/prohibited)，仅处理本进程的测试面板，给输入框设置文本，再通过 [NSControl.sendAction](https://developer.apple.com/documentation/appkit/nscontrol/sendaction%28_%3Ato%3A%29) 发送按钮原有的动作。这个流程不枚举正在运行的应用，不使用系统级键鼠事件或 Apple Events，也不申请辅助功能权限。

学习器枚举输入框排列、按钮及结果框的组合，最多 96 条。每次尝试都会重新构造面板。每组训练只保留与期望结果精确匹配的候选。全部训练结束时必须只剩一条路径，之后才会在新进程中逐条运行留出集。桥接程序只收到实际输入与候选位置，期望答案始终留在比较端。调用时只执行选定的单次按钮动作，只读取选定显示框。

清单保存源码、固定桥和控件布局的摘要，以及字段名、控件索引路径、候选和示范数量。清单不包含源码、路径名、示范值或控件文本。调用前重新读取并核对授权文件，只用通过核对的同一份内存快照和桥接程序在新目录编译。手工修改清单不会产生源文件授权。布局检查覆盖控件类型、树顺序、标签、标识、按钮标题与动作等结构信息，未覆盖像素位置、编译器或所有运行库。测试通过不能保证新输入的业务含义正确。

## 诊断

| 错误 | 检查项 |
| --- | --- |
| `NATIVE_UNAVAILABLE`、`NATIVE_COMPILE` | 检查开发工具、SDK、Swift 版本及测试界面的单文件入口 |
| `NATIVE_SOURCE`、`NATIVE_NOT_APPROVED` | 核对普通文件、扩展名、大小和授权内容。拒绝文件本身为符号链接 |
| `NATIVE_EXAMPLES`、`NATIVE_INPUT` | 核对样例是否独立、字段集合及字符串长度 |
| `NATIVE_NO_MATCH`、`NATIVE_AMBIGUOUS` | 检查预期值，或在训练集中增加能区分候选的示范。留出集不会用于打破平局 |
| `NATIVE_HOLDOUT_FAILED` | 唯一路径在独立示范上给出了不同值，应重新检查样例与行为 |
| `NATIVE_CHANGED`、`NATIVE_LAYOUT_CHANGED` | 检查程序和控件变化，审阅新源码后在新目录重新学习 |
| `NATIVE_EXECUTION`、`NATIVE_EMPTY_RESULT` | 检查是否支持当前界面、交互是否同步结束及输入是否符合业务约束 |

已有构建上运行 `node --test test/native.test.mjs`。测试覆盖两个真实 AppKit 界面、审批、布局变化、训练歧义、留出失败和授权后文件变化。非 macOS 环境只执行不需要 AppKit 的用例。
