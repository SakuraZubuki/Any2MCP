# Any2MCP

简体中文 · [English](README.en.md) · [下载 v0.79.1 原型](https://github.com/SakuraZubuki/Any2MCP/releases/tag/v0.79.1)

用自己的 Agent 和几组示范，把授权软件的一项操作做成可验证的 MCP 工具。**公开开发者原型**。接入需要可用的命令、可观察的窗口或可信适配器。当前无法为任意软件自动生成服务，也无法保证模型独立完成任务。

| 你手里的材料 | 建议入口 | 通过后能确认什么 |
| --- | --- | --- |
| 列出记录和新增单条记录的命令 | `app-kit inspect` | 在审阅的查询范围内，参数与写入结果可对应。 |
| 可供试用的桌面窗口或离线网页 | `connect` | 列出候选动作。需另看试用记录、权限和结果回读。 |
| macOS 应用包或 Linux 程序 | `analyze` | 默认只检查声明或程序身份。声明本身不能证明操作可用。 |

`node dist/cli.js --help-all` 列出实验和兼容命令。0.71 起，独立示例改用 `npm run build` 后直接执行 [指南](docs/README.md) 中的 `node examples/…` 命令。

[第三轮陌生软件测试](docs/validation.md#第三轮冻结验收)的四款应用首次接入均未通过。此后，[文件追加测试](docs/validation.md#直接学习文件追加)通过通用规则接入了 cmus，并在 Quod Libet 和 GNU tar 上完成复测。测试只覆盖指定文件、允许的操作和可回读的结果。

## 快速试用

准备 Node.js 20.19+ 和 npm。以下命令安装 GitHub 发布包，用内置示范生成本地 MCP 服务，无需模型或外部账号。当前未附许可证。

```sh
mkdir any2mcp-demo && cd any2mcp-demo
npm init -y
npm install --ignore-scripts --no-audit --no-fund https://github.com/SakuraZubuki/Any2MCP/releases/download/v0.79.1/any2mcp-0.79.1-14b5373a7517.tgz
CLI=./node_modules/.bin/any2mcp
"$CLI" --version
"$CLI" app-kit init --demo --out lab
"$CLI" app-kit build lab
```

将最后一条命令返回的 `config` 路径指向的 `mcp.json` 接入支持 stdio 的 MCP 客户端。应能看到 `like_track`、`add_to_playlist`、`start_meeting` 和 `schedule_meeting`。这四项演示只写入 `lab` 下的本地文件。

例如调用 `add_to_playlist`，传入 `{"playlistId":"rainy","trackId":"track42","requestId":"playlist-demo-0001"}`。首次应返回 `approval_required`。将返回的 `request` 摘要赋给 `REQUEST`，在终端核对参数和 `lab/adapter.mjs` 后才执行审批。

```sh
"$CLI" app-kit review lab "$REQUEST"
# 确认此操作符合预期后再运行下一行
"$CLI" app-kit review lab "$REQUEST" --confirm-write
```

用相同参数再调用一次，预期返回 `verified`。重连后重放同一请求应返回 `prior_confirmation` 和同一记录 ID。[安装与接入指南](docs/installation.md)介绍如何换成自己的软件。

## 用自己的 Agent 开发业务工具

[App Kit](docs/installation.md#用自己的-agent-开发业务工具) 提供开发用 MCP 和独立的业务服务。先按下方步骤构建，再运行 `node dist/cli.js app-kit init --demo --out .any2mcp/first-app`，将生成的 `author.json` 接入 Agent。可以让它“只生成一个把歌曲加入指定歌单的工具，用 song 和 mix 作参数，先给我看绑定关系”。四个示例都使用本地合成数据。如果软件有列出记录和新增单条记录的命令，Agent 可以用三组示范学习参数与回读字段，无需手写适配器。还可单独授权查询和修改一个字段。

**用自己的 Agent 试真实歌单**　[启动隔离的 MPD 音乐服务](docs/validation.md#用自己的-agent-操作两张歌单)，把 `author.json` 接入 Agent，让它“从示范生成一个只往 Focus 歌单加曲目的工具”。同一份示范能生成通用的 `add_to_playlist`、只写入 Liked 的 `save_to_liked` 和独立的查询服务。使用本地静音样本，写入须经你确认。

同一方法可以[在 khal 本地日历中预约并检查冲突](docs/validation.md#用自己的-agent-预约本地日程)、在 Taskwarrior 中设截止时间或在 Calibre 中查书与改名。[复现命令与验证范围](docs/validation.md#从命令行示范学习业务操作)。

也可以[让 Agent 从桌面窗口学习](docs/installation.md#从软件窗口学习业务工具)。例如给出几段正文和对应的行、列、字符数，Agent 在 Bluefish 中提议要用的控件。你确认范围后，程序用独立样本检查状态栏读数，再生成可调用的工具。[窗口测试](docs/validation.md#从软件窗口学习业务工具)还覆盖在带时钟的编辑器中写交接稿、拟写会议文稿、菜单操作和 RGB 转换。

[四个服务的组合验收](docs/validation.md#四个服务的组合验收)让 Agent 从日历和歌单取值，按时长分别在 KWrite 和 Xpad 拟交接稿。另测了两个歌单没有同名文件时停止写入。两个编辑器都只支持临时空白稿。

[跨窗口示例](docs/installation.md#从对话框向主窗口表格添加一行)用 Gpick 示范如何从对话框填表，再从主窗口新增的一行读取结果。菜单、录制和写入范围要单独核对。

如果公开命令无法直接录制，可以[让自己的 Agent 补充命令行接口](docs/validation.md#让自己的-agent-补充命令行接口)。Audacious 追加静音样本仍需审查专用代码。Timewarrior 登记工作时段和 Taskwarrior 创建带标签的待办事项已可直接使用[原生 JSON 回读](docs/installation.md#用自己的-agent-开发业务工具)。

其他业务可用自定义适配器。源码包含[腾讯会议预约示例](examples/app-kit/tmeet.mjs)和[网易云歌单模板](examples/app-kit/ncm.mjs)，均默认关闭，尚未用真实账号验证。

## 从桌面软件开始

使用 Node.js 20.19+ 和 npm 在仓库根目录构建。

```sh
npm ci --ignore-scripts
npm run build
```

- **用 Docker 试一个真实软件**　按 [Qt 示例](docs/desktop/desktop-live.md#qt-应用)准备镜像 `QT`，运行 `npm run connect -- /usr/bin/kcalc --auto --linux-image "$QT"`。输入 `OPEN` 核对按键，输入 `TRIAL` 同意用合成数据试算。通过后把输出的 `mcp.json` 加入支持 stdio 的客户端，让 AI 用计算器算出 `28 + 47`，再用 `desktop_read` 核对 `75`。
- **检查本机 macOS 应用**　`node dist/cli.js analyze /System/Applications/TextEdit.app` 只读应用声明。用 `npm run connect -- /path/to/MyApp.app` 选择接口或窗口，加 `--auto` 可直接从窗口推荐操作。

### 生成并连接一个服务

若已安装可信的 LibreOffice，下面的命令会在临时目录试用 Writer 和 Calc 的导出接口。请换成实际安装路径。

```sh
node dist/cli.js analyze /Applications/LibreOffice.app \
  --confirm-open --confirm-trials --confirm-edit --out .any2mcp/writer
```

查看 `.any2mcp/writer/report.json`，确认通过的动作，再把同目录 `mcp.json` 中的服务加入支持 stdio 的 MCP 客户端。输出目录必须是新目录。

可以让 AI **把“海棠小组周三九点在西门集合”原样做成一份 PDF 和一份 DOCX**。AI 选用已通过验证的导出工具，客户端通过返回的资源 URI 在同一连接中取回文件。使用[本地模型](docs/desktop/live-agent.md)运行时，客户端还会把文件写到任务输出目录。

## 根据目标选择入口

| 目标 | 入口与边界 |
| --- | --- |
| [原生应用接口](docs/desktop/desktop.md) | `analyze` 支持检查 macOS 应用包。已实测 LibreOfficeDev、VS Code 和 Qoder CN IDE。`review-native` 可在软件升级后复验。 |
| [Linux 窗口](docs/desktop/desktop-live.md#linux-虚拟桌面) | 可试用 [GNOME Calculator 和 gedit](docs/desktop/desktop-live.md#gnome-计算器和编辑器)。在隔离窗口[发现计算器和编辑器操作](docs/desktop/desktop-live.md#无需示范的操作发现)、[探测表单](docs/desktop/desktop-live.md#从字段变化发现工具)、[按目标推荐多个工具](docs/desktop/desktop-live.md#按目标生成多个工具)或[从示范学习](docs/desktop/desktop-live.md#从控件示范生成任务)。 |
| [其他 macOS 窗口](docs/desktop/desktop-live.md#macos-测试窗口) | `npm run connect -- /path/to/MyApp.app --window` 从可访问性树识别控件。需要图形会话、辅助功能权限和可供测试的窗口。 |
| [持续操作 VS Code](docs/desktop/live-code.md) | `live-code` 编辑独立文档，可选区、替换和撤销。 |
| [本机网页](docs/web/explore.md) | `npm run connect -- /path/to/index.html` 在 Chrome 中试用经授权的本地副本。 |
| [跨软件协作](docs/desktop/live.md) | `live-agent` 可同时连接两个服务。可从已验证的服务[自动把计算结果、处理后的文本或设置写入另一款软件](docs/desktop/desktop-live.md#自动把结果写入另一款软件)，也可把两次桌面示范[合成一个新工具](docs/desktop/desktop-live.md#把两次传值合成一个工具)，后续调用无需模型。 |

只使用可信应用和非敏感样本。启动图形应用可能恢复数据、联网或保存偏好。工具权限和操作记录见[会话说明](docs/desktop/live-agent.md)。软件更新后需要重新核验服务。

## 开发与验证

```sh
npm run verify
```

`npm run verify` 检查格式、文档、编译和基础回归。完整测试用 `npm test`，安装测试用 `npm run test:package`。本机依赖和跳过条件见[验证与复现](docs/validation.md)。`npm run pack:local` 生成[本地安装包](docs/installation.md)。

[文档索引](docs/README.md) · [架构](docs/design.md) · [调研](docs/research.md) · [路线图](docs/roadmap.md)
