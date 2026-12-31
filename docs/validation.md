# 验证与复现

从仓库根目录运行。使用 Node.js 20.19+ 和 npm。所有生成目录应是新目录，已有的外部样本可按各自指南离线复核。

```sh
npm ci --ignore-scripts
npm run verify
```

`verify` 检查格式、文档和编译，在 macOS 和 Linux 上还用 `sh -n` 检查命令示例的语法。它运行契约、REA 证据、应用声明、授权及版本复验测试。无需授权控制桌面。未启用的集成测试会标为跳过。完整本机测试用 `npm test`。安装包另用 `npm run test:package` 验证，包含从安装说明提取示例、安装到空目录和通过 stdio 调用。

## 桌面软件

| 路径 | 怎样复验 | 能说明什么 |
| --- | --- | --- |
| [应用声明](desktop/desktop.md) | `node --test test/live-sdef.test.mjs` | 解析公开声明，拒绝无效结构。只读到应用声明不能证明能操作该应用。 |
| [编辑器服务](desktop/lsp.md)与 [Writer、Calc](desktop/desktop.md) | 下方原生接口命令 | 以样本调用应用自带的接口，核对输入、输出和升级差异。不会点击窗口。 |
| [Linux 窗口](desktop/desktop-live.md#linux-虚拟桌面) | 构建示例镜像后用 `ANY2MCP_ATSPI_TEST=1 ANY2MCP_ATSPI_IMAGE="$IMG" node --test --test-concurrency=1 test/live-linux*.test.mjs` | Mousepad 和 Pluma 验证菜单、撤销和重做。Geany 另测全选后切换大小写。L3afpad 在容器内只验证写入和全选。MATE 和 Galculator 均能学习加法。Galculator 的加号缺少独立可见效果，不能单独发布。 |
| [分组控件和菜单](desktop/desktop-live.md) | macOS 上运行 `ANY2MCP_APPKIT_TEST=1 node --test test/live-desktop.test.mjs` | 测试包在进程内用真实 AppKit 控件，生成和连接 stdio 服务。检查同名项、两轮试用、未授权项、换值和重连。不会打开窗口。 |
| [窗口操作](desktop/desktop-live.md) | 已解锁且有辅助功能权限时运行 `ANY2MCP_AX_TEST=1 node --test --test-concurrency=1 test/live-desktop*.test.mjs` | 单独验证系统桥在不同进程间启动、定位和操作测试窗口。请让测试独占这些应用。 |
| [模型自主操作](desktop/live-agent.md) | [原生窗口演示](desktop/desktop-live.md)与[跨软件任务](desktop/live.md) | 客户端读回最终状态，再与任务要求比对。界面变化和模型的口头回答都不能单独证明任务成功。 |

[桌面任务测试](../test/live-linux-task.test.mjs)从安装指南读取示范，在两个计算器中换新输入，核对窗口、导出和越界拒绝。手选控件后自动搜索另测 MATE 的干扰键、Pluma 的菜单组合和 Gcolor3 的乱序字段。`task proposal` 两项测试从[输入与期望结果](installation.md#只给输入和期望结果)推荐控件，覆盖 Galculator 乘法和 Gucharmap 字号调整。仅改留出样例也会使授权失效。再用 Geany 验证模型思考期间窗口处于空闲状态、实际操作时从新实例开始的情形。Gcolor3、Gucharmap 和 Geany 的这三项测试需要含字符映射表的 `forms` 镜像。

```sh
docker build --target forms -t any2mcp-gtk:forms - < examples/desktop-live/Dockerfile
FORMS=$(docker image inspect --format '{{.Id}}' any2mcp-gtk:forms)
ANY2MCP_ATSPI_TEST=1 ANY2MCP_ATSPI_IMAGE="$IMG" ANY2MCP_ATSPI_FORMS_IMAGE="$FORMS" \
  node --test test/live-linux-task.test.mjs test/live-linux-operations.test.mjs test/live-linux-effects.test.mjs test/live-linux-suggest.test.mjs test/live-linux-compose.test.mjs
```

[控件推荐测试](../test/live-linux-suggest.test.mjs)从“将当前字号放大一级”开始，默认模拟本机模型，指定 `ANY2MCP_ATSPI_MODEL_PORT` 时另测真实模型。核对 Gucharmap 只读预览、菜单变更拒绝、生成服务和两组新输入。推荐阶段不接收字段值，服务清单不写入目标或推理地址。Qwen3-4B 曾把修改正文误选为管理文档。Geany 在重连和重复执行时曾出现状态不一致。并行复验发现，试写第一步有时仍显示欢迎语，有时已显示行列信息。现在对带状态文字的 Linux 多行字段试验延长启动等待，仍然比对完整窗口，不一致时停止。

[字段变化测试](../test/live-linux-effects.test.mjs)只给控件范围，在 Gucharmap、Geany 和 Pluma 上跨连接验证新输入、操作方向、读数和导出。Qwen3-4B 曾在要求缩小时选中放大。单服务、单个数字且增减要求明确时，本机客户端按实测方向排除相反工具。多步或含糊指令仍需核对实际调用。

[跨软件组合测试](../test/live-linux-compose.test.mjs)使用模拟规划响应和真实窗口。Gcolor3 → Pluma 验证移除样例、关闭模型后仍可调用，操作替换、中间状态变化和来源失效会被拒绝。Galculator → Gcolor3 分别授权两个镜像，验证换值、拒绝覆盖红色分量、拒绝越界参数和交换镜像。

[无需示范的操作发现](../test/live-linux-operations.test.mjs)验证 Galculator、Gcolor3 和 Pluma 的整组授权、跨操作回读和导出。安装包另测 MATE Calculator、Geany 与 Mousepad。L3afpad 只生成读取服务。Qwen3-4B 在 Galculator 先算 `23 × 17`，回读 `391` 后加 `9` 得到 `400`，在 Gcolor3 输入 `42`、`117`、`233` 得到 `#2a75e9`。这些操作由内置合成样本和用户确认过的控件范围产生。

[人工示范](desktop/desktop-live.md#从控件示范生成任务)生成的加法服务与 Mousepad 连用时，三组结果 `75`、`95`、`132` 与编辑器实际内容一致。另两次任务由 Geany 合并三行英文，传入 Pluma 转标题大小写，回读 `North Lake Station` 和 `Evening River Walk`。

按[升级示例](desktop/desktop-live.md#复验新版编辑器)构建第二个镜像后，在 Linux 测试命令前加 `ANY2MCP_ATSPI_UPGRADE_IMAGE="$NEW"`。[复验测试](../test/live-linux-review.test.mjs)核对 Mousepad 更名菜单被排除、重新批准后实测试用、旧目录和缩小后的权限。

要复跑跨应用任务，先[启动本机模型](desktop/live-agent.md#1-启动本机模型)，在上表 Linux 命令前加 `ANY2MCP_ATSPI_MODEL_PORT=18742`。这会授权测试在临时应用中试写、共享两个窗口的内容，向本机模型发送合成任务。[双编辑器测试](../test/live-linux-menu.test.mjs)核对 Mousepad 复制末行后，Pluma 收到的是否为完整原文，并分别检查转大写、转小写的文本文件。[自动组合测试](../test/live-linux-discovery.test.mjs)让模型从两款编辑器的多项操作中选择，客户端用 `--pipe-text` 在 Geany 和 Mousepad 间传递实际回读值，核对原文、交接摘要和两份文件。

[计算器到编辑器测试](../test/live-linux-operations.test.mjs)另核对实际操作序列。Qwen3-4B 自由执行时曾在重复末行前多调用一次去除行尾空格，两次最终文字正确但均未通过。使用 [`--pipe-result`](desktop/desktop-live.md#跨窗口原样传值) 后，Galculator 分别算出 `26 × 13 = 338`、`135 ÷ 5 = 27`，Mousepad 各收到一次原值并复制末行。两次均只执行两项写操作。

本机 Qwen3-4B 曾把 `28 + 47` 输成 `2847 + 47`，让编辑器收到错误的 `2894`。现在若识别出完整数字键盘、两项明确的非负整数及可验证的整数结果，客户端会在执行前拦截冲突按键，按等号后独立读取显示值并核算。安装包复测 `28 + 47`、`53 × 24`、`37 + 58`，编辑器回读分别为 `75`、`1272`、`95`。检查 `session.json` 中的 `checkedDisplay` 和两份最终窗口快照。此项不能证明任意计算或任意跨软件任务正确。

原生接口实测需要受信任的应用、对应版本和本机编译工具。先检查[编辑器](../test/live-application.test.mjs)及[办公软件](../test/live-native-office.test.mjs)的条件。仅启用本机具备的测试。

```sh
ANY2MCP_NATIVE_OFFICE_APP=/Applications/LibreOffice.app \
ANY2MCP_NATIVE_CODE_TEST=1 ANY2MCP_LSP_BUNDLE_TEST=1 \
  node --test --test-concurrency=1 test/live-application.test.mjs test/live-native-office.test.mjs test/lsp-bundle.test.mjs
```

### 已验证的范围

- 测试面板 ReviewDesk 有两组同名输入框和按钮。Qwen3-4B 在离屏 AppKit 环境两次选择了不同操作顺序，交换结果后分别读到 Moss / Cedar 和 Willow / Harbor，两栏草稿均保持原位。当前未验证新增菜单在系统辅助功能接口下的实际派发。
- VS Code 1.151.0 和 Qoder CN IDE 1.32.0 的内置语言服务各曾验证 9 个动作，LibreOfficeDev 26.8 曾验证 Writer 三种导出和 Calc 两种导出。模型曾将 Qoder 提取的 JSON 符号与行号交给 Calc 生成 XLSX，另行解包核对单元格。[升级测试](../test/live-application.test.mjs)在私有副本移除 CSS 服务后阻止旧清单继续运行。
- 此前真实窗口测试使用[计算器和报价应用](desktop/desktop-sources.md)以及两个测试面板。模型曾读出计算器的 84 和 78，分别写入网页笔记并回读。报价软件使用内存偏好测试版。一次并行回归中按等号失败，未自动重试，原因未确认。

## 网页、示范和协作

- [网页样本](web/explore-sources.md)含断网副本的准备方法。[笔记应用](web/documents.md)涵盖切换、搜索和重新连接。写入后从新的只读连接核验标题、正文和其他文档。
- `npm run demo` 需要 Chrome。[示范](web/show.md)、[跨工具生成](workflows/generate.md)、[独立回读](maintenance/readback.md)和[写入日志](maintenance/journal.md)分别说明输入示例、受控调用、结果验证和中断处理。
- [REA 导入](api/rea.md)只接受可校验的接口声明。[命令行工具](tools/toolpacks.md)需要本机安装相应程序。请分别记录生成的候选、验证成功的动作和模型独立完成的任务，不能用候选数量推算成功率。

## 历史实测

[旧版验证记录](https://github.com/SakuraZubuki/Any2MCP/blob/05b4ebc563c6a2b0261b6b30559761b5fbc024b0/docs/validation.md)保留 v0.1 至 v0.36 的环境、原始数字、失败案例和复现步骤。完整克隆可用 `git show 05b4ebc:docs/validation.md` 离线查看，也可查阅同一提交的 `docs/installation.md` 中的旧版 CLI 示例。请按当时版本解释这些数据。
