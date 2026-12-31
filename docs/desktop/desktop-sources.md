# 用两个开源 macOS 应用验证控件生成

这组实验从两个应用的真实窗口读取控件，在一个 MCP 会话中连续操作，再读回屏幕上的计算结果。应用源码只用于构建。生成工具时给 Any2MCP 的是本机 `.app` 路径和本次允许操作的控件名称。

## 固定来源

| 本机目标          | 上游及许可                                                                                                                                                                                                                                                                                        | 本机构建的差异                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `Scientific.app`  | [vassilismin/macOS Scientific Calculator，固定版本](https://github.com/vassilismin/macos-scientific-calculator/tree/aea4164daaf0da7e0beb1db593829657431daec2) · [MIT](https://raw.githubusercontent.com/vassilismin/macos-scientific-calculator/aea4164daaf0da7e0beb1db593829657431daec2/LICENSE) | 直接编译上游 7 个 Swift 文件。应用在进程内维护计算状态，未添加本地 Swift 代码。                                                     |
| `PriceProfit.app` | [ANODHAS Price Profit，固定版本](https://github.com/zakras030997-byte/anodhas-price-profit/tree/1d018050ade92260d65d95bb468689c4b1a3ebc1/Sources) · [MIT](https://raw.githubusercontent.com/zakras030997-byte/anodhas-price-profit/1d018050ade92260d65d95bb468689c4b1a3ebc1/LICENSE)              | 编译上游 `App.swift`、`Calculation.swift` 和本地 `SessionPreferences.swift`。界面与计算逻辑沿用上游，上一笔计算只在本次进程中保留。 |

**PriceProfit 是专用的内存存储测试版。** 上游使用 `UserDefaults.standard` 保存最后一次有效计算。实测仅替换 `HOME` 和 `CFFIXED_USER_HOME` 后，同一本机构建重新启动仍可读到合成实验值。为避免跨会话保存，构建脚本在同一模块内声明同名类型，用内存字典实现应用调用的 `data(forKey:)` 和 `set(_:forKey:)`。俄语界面的保存提示沿用原文，关闭实验版后不会恢复这笔计算。这个处理只覆盖该应用的计算记录，临时主目录也不提供操作系统级沙箱。

## 分开下载、审阅、构建

在项目根目录使用已安装的项目依赖。首次获取需要 `curl` 和网络，之后可离线完成。选用本人控制、尚不存在的目录。

```sh
root="$PWD/.any2mcp/desktop-sources"
node examples/desktop-live/fetch.mjs --out "$root"
node examples/desktop-live/fetch.mjs --out "$root" --verify
```

[脚本](../../examples/desktop-live/fetch.mjs) 固定了提交和每个文件的 SHA-256，校验 9 个源文件及 2 份许可。请审阅 `$root/Scientific`、`$root/PriceProfit` 和脚本中的 `preferences`，确认接受后再构建。单独运行 `--verify` 只检查上游文件，不能验证已生成的二进制或本地附加文件。

```sh
node examples/desktop-live/fetch.mjs --out "$root" --verify --build
npm run build
```

编译使用 macOS 的 `/usr/bin/swiftc`，目标为 Apple Silicon 或 Intel 上的 macOS 14.0。脚本只编译从已核验字节复制的私有快照和上述内存存储代码，保留 `$root/SessionPreferences.swift` 以供检查。每个包在 `Contents/Resources/LICENSE` 保留对应许可，并获得独立的随机包标识。它们是本机测试构建，未使用厂商签名，不会自动安装或启动。重新构建请使用新目录并重新生成 MCP 配置。

## 只允许本次任务需要的操作

需要图形登录会话和已有的 macOS 辅助功能访问权限。若系统拒绝运行，请停止实验。不要关闭系统保护，也不要把命令指向正在使用的个人应用。启动会临时显示真实窗口。桥接层通过 [NSWorkspace 新实例配置](https://developer.apple.com/documentation/appkit/nsworkspace/openconfiguration/createsnewapplicationinstance) 启动应用，按[目标进程的辅助功能元素](https://developer.apple.com/documentation/applicationservices/1459374-axuielementcreateapplication)读取窗口。以下每个输出目录必须是新的。

仅查看计算器的控件可先运行以下命令。

```sh
node dist/cli.js live-desktop "$root/Scientific.app" \
  --confirm-open --out "$root/read-only"
```

确认标签后，分别给两个应用授权。俄语标签、数字间的空格和符号均按原样传入。

```sh
node dist/cli.js live-desktop "$root/Scientific.app" \
  --confirm-open --confirm-edit \
  --allow-control '9' --allow-control 'x²' --allow-control '√' \
  --out "$root/scientific-tools"

node dist/cli.js live-desktop "$root/PriceProfit.app" \
  --confirm-open --confirm-edit \
  --allow-control 'Цена 1 200 ₽' --allow-control 'Изменить: Продажи за месяц' \
  --out "$root/price-tools"
```

分别查看输出目录的 `report.json`，使用对应 `mcp.json` 连接可信的本机 MCP 客户端。保留原应用路径和 `live.json`。每个任务在同一连接里先调用 `desktop_read`，再按顺序执行下表，最后用 `desktop_read` 再次核对。空参数传 `{}`。

| 任务                                   | 调用顺序                                                                             | 本机 MCP 客户端实测的窗口读数                               |
| -------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| 输入 9，平方，再开平方                 | `desktop_press_9` → `desktop_press_square` → `desktop_press_root`                    | `0` → `9` → `81` → `9`                                      |
| 把单价切到 1 200 ₽，再将月销量调为 175 | `desktop_press_preset_price` → `desktop_set_slider_quantity`，后者传 `{"value":175}` | `result-month` 从 `7 000 ₽` 变为 `12 400 ₽` 再到 `36 700 ₽` |

两次任务共五个操作，实测每次返回 `applied: true`。核验时还要查看 `text` 中的结果，尤其是 `result-month`，俄语界面使用不换行空格。若控件名、初始状态或结果不符，请停止并检查报告。关闭报价会话后重新连接，初始读数应恢复为 `7 000 ₽`。这些数字全部来自应用自带的演示数据。
