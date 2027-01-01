# Any2MCP

给出桌面软件或本地网页，生成一个 MCP Server，让 AI 自己选工具、执行任务、检查结果。当前是私有原型，**还不能为任意软件自动生成可用的服务**。

## 从桌面软件开始

需要 Node.js 20.19+ 和 npm。以下示例在 macOS 上运行。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js analyze /System/Applications/TextEdit.app
```

先看应用声明的文档类型、系统服务和脚本命令。此时不会启动目标应用。`candidates` 是可以试验的动作，`verified` 为空。只有声明时，AI 还不能操作这款软件。

### 生成并连接一个服务

交互接入可以运行 `npm run connect -- /path/to/MyApp.app`。工具会先列出可试验的内置接口，你可以按编号选择，也可以切换到窗口接入。

要让 AI 从同一软件学习多项操作，试试[按目标生成多个工具](docs/desktop/desktop-live.md#按目标生成多个工具)。例如给 Pluma 两个目标“全文转大写”和“全文转小写”，核对建议后生成一个服务，AI 可在同一连接中切换工具。

已准备好[Linux 虚拟桌面](docs/desktop/desktop-live.md#linux-虚拟桌面)时，试试 `npm run connect -- /usr/bin/mate-calc --linux-image "$IMG" --discover-operations`。输入 `OPEN` 查看建议，核对按键后输入 `TRIAL`。程序用合成数据试算，成功后 AI 可以直接选用加、减、乘、整除工具。[适用范围与核验](docs/desktop/desktop-live.md#无需示范的操作发现)。

面对没有示范的表单，可以[从字段变化发现工具](docs/desktop/desktop-live.md#从字段变化发现工具)。例如给出 Gcolor3 的路径，在隔离窗口批准合成试写，从同一窗口学出 RGB 和 HSV 两组参数。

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
| [Linux 窗口](docs/desktop/desktop-live.md#linux-虚拟桌面) | 在本机 Docker 中用[推荐表单输入与结果](docs/desktop/desktop-live.md#从表单生成多参数工具)、[推荐菜单命令](docs/desktop/desktop-live.md#按任务描述推荐控件)、[输入与期望结果](docs/installation.md#只给输入和期望结果)或[控件示范](docs/desktop/desktop-live.md#从控件示范生成任务)生成服务。支持[跨窗口传值](docs/desktop/desktop-live.md#跨窗口原样传值)和[多目标服务与编辑器升级复验](docs/desktop/desktop-live.md#复验新版编辑器)。 |
| [其他 macOS 窗口](docs/desktop/desktop-live.md#macos-测试窗口) | `npm run connect -- /path/to/MyApp.app --window` 从可访问性树识别控件。需要图形会话、辅助功能权限和可供测试的窗口。 |
| [持续操作 VS Code](docs/desktop/live-code.md) | `live-code` 编辑独立文档，可选区、替换和撤销。 |
| [本机网页](docs/web/explore.md) | `npm run connect -- /path/to/index.html` 在 Chrome 中试用经授权的本地副本。 |
| [跨软件协作](docs/desktop/live.md) | `live-agent` 可同时连接两个服务。授权传值后，可把两次桌面示范[合成一个新工具](docs/desktop/desktop-live.md#把两次传值合成一个工具)，后续调用无需模型。 |

只使用可信应用和非敏感样本。启动图形应用可能恢复数据、联网或保存偏好。工具权限和操作记录见[会话说明](docs/desktop/live-agent.md)。软件更新后需要重新核验服务。

## 开发与验证

```sh
npm run verify
```

`npm run verify` 检查格式、文档、编译和基础回归。完整测试用 `npm test`，安装测试用 `npm run test:package`。本机依赖和跳过条件见[验证与复现](docs/validation.md)。`npm run pack:local` 生成[本地安装包](docs/installation.md)。

[文档索引](docs/README.md) · [架构](docs/design.md) · [调研](docs/research.md) · [路线图](docs/roadmap.md)
