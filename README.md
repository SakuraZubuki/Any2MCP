# ![Any2MCP](docs/images/any2mcp.webp)

[English](README.en.md) · [快速试用](#快速试用) · [v0.79.1](https://github.com/SakuraZubuki/Any2MCP/releases/tag/v0.79.1) · [Apache-2.0](LICENSE)

**用几组示范，把软件操作做成 Agent 能调用的 MCP 工具。** 例如，先教一个 Agent 把曲目加入歌单，再给另一个 Agent 提供只能写入指定歌单的工具。

![用 author.json 读取示范，用 a2m_plan 验证参数映射，核对后用 a2m_publish 发布，再通过 mcp.json 连接业务服务。](docs/images/workflow.zh.svg)

这是一个开发者原型。请从已获授权的软件开始，选择可用的命令、能观察结果的窗口或可信适配器。每项操作都需要单独验证，目前还无法自动接入任意软件。

## 快速试用

准备 Node.js 20.19+ 和 npm。以下命令安装 GitHub 发布包，用内置示范生成本地 MCP 服务，无需模型或外部账号。

```sh
mkdir any2mcp-demo && cd any2mcp-demo
npm init -y
npm install --ignore-scripts --no-audit --no-fund https://github.com/SakuraZubuki/Any2MCP/releases/download/v0.79.1/any2mcp-0.79.1-14b5373a7517.tgz
CLI=./node_modules/.bin/any2mcp
"$CLI" --version
"$CLI" app-kit init --demo --out lab
"$CLI" app-kit build lab
```

在最后一条命令的输出中找到 `config`，把它指向的 `mcp.json` 接入支持 stdio 的 MCP 客户端。应能看到 `like_track`、`add_to_playlist`、`start_meeting` 和 `schedule_meeting`。这四项演示只写入 `lab` 下的本地文件。

### 验证一次歌单写入

![将 track42 加入 rainy 歌单。首次调用需要审批，批准后再次调用写入并回读，重连后重放返回同一条记录。](docs/images/playlist.svg)

在客户端调用 `add_to_playlist`，传入以下参数。

```json
{
  "playlistId": "rainy",
  "trackId": "track42",
  "requestId": "playlist-demo-0001"
}
```

首次应返回 `approval_required`。将返回的 `request` 摘要赋给 `REQUEST`，在 Agent 会话之外的终端核对参数和 `lab/adapter.mjs` 后再审批。

```sh
REQUEST='替换为返回的 request 摘要'
"$CLI" app-kit review lab "$REQUEST"
# 确认此操作符合预期后再运行下一行
"$CLI" app-kit review lab "$REQUEST" --confirm-write
```

用相同参数再调用一次，预期返回 `verified`。重连后重放同一请求应返回 `prior_confirmation` 和同一记录 ID。[安装与接入指南](docs/installation.md)介绍如何换成自己的软件。

## 用自己的 Agent 开发业务工具

| 你手里的材料 | 建议入口 | 通过后能确认什么 |
| --- | --- | --- |
| 列出记录和新增单条记录的命令 | `app-kit inspect` | 在审阅的查询范围内，参数与写入结果可对应。 |
| 可供试用的桌面窗口或离线网页 | `connect` | 列出候选动作。需另看试用记录、权限和结果回读。 |
| macOS 应用包或 Linux 程序 | `analyze` | 默认只检查声明或程序身份。声明本身不能证明操作可用。 |

[App Kit](docs/installation.md#用自己的-agent-开发业务工具) 提供开发用 MCP 和独立的业务服务。完成快速试用后，将 `lab/author.json` 接入另一个 Agent 会话，试试下面的指令。

> 用 `a2m_catalog` 查看示范。只生成一个把歌曲加入指定歌单的工具，命名为 `save_to_mix`，参数用 `song` 和 `mix`。用全部示范调用 `a2m_plan`，先给我看参数映射。等我确认后再用同一份计划调用 `a2m_publish`。

把新生成的 `mcp.json` 交给调用工具的 Agent，检查它只能看到 `save_to_mix`。

如果软件有列出记录和新增单条记录的命令，Agent 可以用三组示范学习参数与回读字段，无需手写适配器。还可单独授权查询和修改一个字段。

### 真实软件示例

| 场景 | 已验证的操作与限制 |
| --- | --- |
| [MPD 歌单](docs/validation.md#用自己的-agent-操作两张歌单) | 用本地静音样本示范追加曲目，再生成只写入指定歌单的工具。写入需要确认。 |
| [日历、任务与图书](docs/validation.md#从命令行示范学习业务操作) | [在 khal 预约并检查冲突](docs/validation.md#用自己的-agent-预约本地日程)、在 Taskwarrior 设置截止时间、在 Calibre 查书与改名。 |
| [桌面窗口](docs/installation.md#从软件窗口学习业务工具) | 用独立样本核对 Bluefish 状态栏的行、列与字符数。[窗口测试](docs/validation.md#从软件窗口学习业务工具)还覆盖菜单和 RGB 转换。 |
| [跨窗口操作](docs/installation.md#从对话框向主窗口表格添加一行) | 在 Gpick 对话框填表，再从主窗口新增的一行读取结果。需单独核对菜单和写入范围。 |
| [四个服务协作](docs/validation.md#四个服务的组合验收) | 读取日历和歌单，按时长在 KWrite 与 Xpad 的临时空白稿中拟交接文稿。 |

公开命令无法直接录制时，可以[让 Agent 补充命令行接口](docs/validation.md#让自己的-agent-补充命令行接口)。Audacious 追加静音样本仍需审查专用代码。Timewarrior 登记工作时段和 Taskwarrior 创建带标签的待办事项可直接使用[原生 JSON 回读](docs/installation.md#用自己的-agent-开发业务工具)。

[腾讯会议预约示例](examples/app-kit/tmeet.mjs)和[网易云歌单模板](examples/app-kit/ncm.mjs)均默认关闭，尚未用真实账号验证。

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

[第三轮陌生软件测试](docs/validation.md#第三轮冻结验收)的四款应用首次接入均未通过。此后，[文件追加测试](docs/validation.md#直接学习文件追加)通过通用规则接入了 cmus，并在 Quod Libet 和 GNU tar 上完成复测。测试只覆盖指定文件、允许的操作和可回读的结果。

```sh
npm run verify
```

`npm run verify` 检查格式、文档、编译和基础回归。完整测试用 `npm test`，安装测试用 `npm run test:package`。本机依赖和跳过条件见[验证与复现](docs/validation.md)。`npm run pack:local` 生成[本地安装包](docs/installation.md)。

用 `node dist/cli.js --help-all` 列出实验和兼容命令。独立示例需先运行 `npm run build`，再执行[指南](docs/README.md)中的 `node examples/…` 命令。

[文档索引](docs/README.md) · [架构](docs/design.md) · [调研](docs/research.md) · [路线图](docs/roadmap.md)

## 许可证

Any2MCP 采用 [Apache License 2.0](LICENSE)。第三方依赖保留各自的许可证。
