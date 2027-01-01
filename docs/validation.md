# 验证与复现

从仓库根目录运行。使用 Node.js 20.19+ 和 npm。所有生成目录应是新目录，已有的外部样本可按各自指南离线复核。

```sh
npm ci --ignore-scripts
npm run verify
```

`verify` 检查格式、文档和编译，在 macOS 和 Linux 上还用 `sh -n` 检查命令示例的语法。它运行契约、REA 证据、应用声明、授权及版本复验测试。无需授权控制桌面。未启用的集成测试会标为跳过。完整本机测试用 `npm test`。安装包另用 `npm run test:package` 验证，包含从安装说明提取示例、安装到空目录和通过 stdio 调用。

## 用自己的 Agent 操作两张歌单

先按顶部步骤构建项目。以下演示需要 Docker。构建时下载依赖，运行时容器断网、无本机挂载。使用本地生成的静音样本，在临时 MPD 的 Focus 和 Liked 两张歌单里自动执行三次示范。不会播放音乐或连接个人账号。使用支持 [addplaylist 的 mpc](https://www.musicpd.org/doc/mpc/html/#playlist-commands)。

```sh
docker build --target playlists -t any2mcp-playlists:0.70 - < examples/app-kit/Dockerfile
PLAYLISTS=$(docker image inspect --format '{{.Id}}' any2mcp-playlists:0.70)
node examples/app-kit/sandbox.mjs "$PLAYLISTS" .any2mcp/playlist-lab
```

保持终端运行，在支持 stdio 的客户端按需加载输出目录的配置。

| 配置 | 交给 Agent 的任务 |
| --- | --- |
| `reader.json` | 用 `find_playlist_track` 分别查询两张歌单，确认 Focus 有三项、Liked 有两项。 |
| `playlist.json` | 调用 `add_to_playlist`，用 `track`、`playlist`、`requestId` 指定目标。也能查询。 |
| `liked.json` | 调用 `save_to_liked`，只能向 Liked 写入。 |
| `author.json` | 根据 `a2m_catalog` 的示范设计 `save_for_work`。用 `scopeValue` 固定 Focus，曲目参数名为 `track`，不发布查询。先预览再发布，返回 `pin`。 |

在另一终端执行后续命令。自己开发时，将 `a2m_publish` 返回的 `pin` 赋给 `PIN`，执行以下命令把容器内服务转换为本机配置。已生成的前三份配置无需转换。

```sh
node examples/app-kit/sandbox.mjs connect .any2mcp/playlist-lab "$PIN"
```

例如让 Agent 保存 `Quiet 4.wav`，指定 `requestId` 为 `demo_playlist_0001`。首次调用会返回 `approval_required`，把 `request` 摘要赋给 `REQUEST`。先用第一行检查歌单和命令，决定批准后再用第二行。

```sh
node examples/app-kit/sandbox.mjs review .any2mcp/playlist-lab "$REQUEST"
node examples/app-kit/sandbox.mjs review .any2mcp/playlist-lab "$REQUEST" --confirm-write
```

用相同参数再次调用，换 `reader.json` 查证。能运行终端命令或控制 Docker 的客户端也能直接审批和操作测试环境。首个终端按 Ctrl+C 或一小时后容器退出，数据和连接随即失效。下次使用新目录。

## 用自己的 Agent 预约本地日程

构建项目后，用断网的 [khal](https://khal.readthedocs.io/en/latest/usage.html) 临时日历测试 2030 年 5 月的 UTC 日程。没有真实账号、参会人或邀请。终端保持运行，退出方式同歌单示例。

```sh
docker build --target calendar -t any2mcp-calendar:0.72 - < examples/app-kit/Dockerfile
CALENDAR=$(docker image inspect --format '{{.Id}}' any2mcp-calendar:0.72)
node examples/app-kit/sandbox.mjs "$CALENDAR" .any2mcp/calendar-lab --calendar
```

让 Agent 用 `reader.json` 的 `find_calendar_event` 核对三条示范。接入 `calendar.json` 调用 `schedule_event`，参数可用 `{"topic":"值班交接","startAt":"2030-05-20T23:35:00Z","minutes":"80","requestId":"calendar_demo_0001"}`。核对预览到次日 00:55 结束，将返回的 `request` 赋给 `REQUEST`。在另一终端里检查，决定批准后再执行第二行。

```sh
node examples/app-kit/sandbox.mjs review .any2mcp/calendar-lab "$REQUEST"
node examples/app-kit/sandbox.mjs review .any2mcp/calendar-lab "$REQUEST" --confirm-write
```

用原参数重试，再用只读连接核对新增一条。更换标题和请求 ID 后再次申请相同时段，首次调用仍返回预览，本机审批时会收到 `APP_KIT_TIME_CONFLICT`。要让 Agent 自行设计参数名，用 `author.json` 查看示范、预览和发布。把返回的 `pin` 赋给 `PIN`，运行 `node examples/app-kit/sandbox.mjs connect .any2mcp/calendar-lab "$PIN"` 加载生成的主机配置。

**独立接入试验**　在另一份空白日历中，一名独立 Codex Agent 获得开发用 MCP、程序帮助、测试配置路径、时区、日期格式和查询覆盖要求。未提供草案或操作示例。它自行设计三组示范和查询，首份草案通过录制。人工审核后，Agent 发布 `add_event` 和 `find_event`，分别申请 2032 年 2 月 28 日 23:40 开始的 55 分钟日程和 29 日 22:40 开始的 70 分钟日程。批准并执行后，两次重放分别返回原 ID。独立解析文件得到 5 条日程，3 份示范原件的摘要都未变化。这是一次有环境提示的接入，工具核心已支持该时间格式。下方自动化测试复验同类能力，不能替代新 Agent 的接入测试。

## 陌生软件接入实测

先固定 0.71.0（`5448b8e`）和三个未测目标。每项要求生成业务 MCP、用两组新输入操作软件、独立回读并重连验证。原版通过 **0/3**。两款编辑器的目标是在空白正文写入两行交接稿。两项在 Agent 获得控件前停止，另一项在写入后核验失败。这个比例衡量端到端接入，不能用来给模型打分。

| 隔离应用 | 原版结果 | 后续验证 |
| --- | --- | --- |
| Todoman 4.5.0-2 | 帮助文本含退格，先移除该字符。独立 Codex Agent 只看开发用 MCP、程序帮助、测试列表和时间配置，自行设计三组示范。第一条实际落盘，数字截止时间触发 `APP_KIT_READBACK`，没有生成服务。 | 0.72 在空白环境中复用同一草案，通过全部示范。Agent 发布新增与查询工具，审批后分两次写入。 |
| FocusWriter 1.8.11-1 | 三次均因 `DESKTOP_CHANGED` 停止。 | 另做四次冷启动，共 48 帧。状态栏时钟改变了窗口指纹。0.73 在下方单独复测。 |
| AbiWord 3.0.6~dfsg-1 | 识别到程序，开发用 MCP 的控件列表为空。 | 另做三次启动共九帧，正文为无文本接口的绘图区域，唯一可编辑文本框属于字号栏。0.74 另用隔离选区复测。 |

Todoman 复测用 `Desk` 列表，按[配置说明](https://todoman.readthedocs.io/en/stable/configure.html)指定日期和时间格式，进程使用 UTC。从示范学习按分钟写入、按 Unix 秒读取。独立解析五份 `.ics`，核对“回访供应商”截止 2032-03-11 10:25 UTC，“校对目录”截止 2032-03-29 23:40 UTC。三份示范文件摘要未变。两次重放返回原 ID，越界时间、非零秒和同一请求号改值均被拒绝。从 Agent 首次列工具到提交草案约 16 秒，至最终查询约 13 分钟，含修复与审批等待。期间没有提示参数修正。下节通过 `ANY2MCP_TODOMAN_IMAGE` 重放此案例，需重建包含两款程序的日历镜像。

**已支持的软件对照**　另一个独立 Codex Agent 在 0.71 的 Mousepad 上只看任务和开发用 MCP，约 17 秒提交首份双字段草案，通过审批和试写。两次调用分别生成“事项 木星项目”和“事项 Review 22”，第二行的负责人分别为楚禾和 Sam。回读与导出逐字相同。另在同一窗口验证连续调用和错误参数拒绝。此对照与修复后的复测均不计入原版结果。

### 直接学习文件追加

0.79 使用同一套[文件录制规则](installation.md#用自己的-agent-开发业务工具)。在运行新 Agent 前登记以下任务。Quod Libet 是第三轮的修复复测，GNU tar 的接口已在开发中验证。另选从未在本仓库试过的终端播放器 cmus 作迁移检验。只把 cmus 计入陌生软件结果。

| 应用 | 要求 | 两次新输入，按顺序 |
| --- | --- | --- |
| Quod Libet | 直接通过公开命令查询和追加到暂停的队列 | Amber6.wav、Rain7.wav |
| GNU tar | 用原生命令查询并按顺序追加到空白测试归档，不解包 | 交接 8.txt、Review 19.txt |
| cmus | 用配套命令行程序直接查询和追加到未播放的队列 | Amber6.wav、Rain7.wav |

固定安装包后只允许配置和启动临时实例，不写适配器、不改核心、不处理命令返回值。开发 Agent 可看选定程序的帮助、许可名单、隔离条件和前三个示范文件。另一上下文只用生成的 MCP 申请新写入，操作者逐项审核。至少两条训练、一条留样，核对完整列表顺序、重连重放及拒绝未选输入。使用断网容器、合成文档和静音样本。不能示范或无法完整回读均计失败。

**0.79.0 实测结果**　三个独立的开发 Agent 首稿都给出了可用的查询和追加命令，但均漏掉了对外查询工具。每个 Agent 在一次提醒后补上 `lookup`，再生成业务服务。另一个 Agent 只连接业务服务，在操作者逐次审批后，三款软件各追加两次。直接从应用回读的五条路径均符合示范及新输入的顺序。重连后重放第二次请求均返回 `prior_confirmation` 和相同 ID，未再追加。名单外文件均返回 `APP_KIT_INPUT`。新软件样本只有 cmus 一款，本次有人工提示和审批。

- [cmus](https://manpages.debian.org/trixie/cmus/cmus.1.en.html) 2.12.0 使用独立 Unix 套接字，通过 `cmus-remote` 的 `-C 'save -q -'` 查询、`-q` 追加，最终状态为停止。
- Quod Libet 4.6.0 在操作者准备的独立 HOME 中运行，使用 `--print-queue` 和 `--with-pattern=<~filename>` 查询、`--enqueue-files=` 追加，最终状态为暂停。
- GNU tar 1.35 在测试归档上使用 `--list` 与 `--append`，保留完整路径。文件名含空格和中文。

**0.79.1 草案复测**　明确区分内部 `read` 与公开 `lookup`，保存草案时列出 `proposedTools`。换用三个新 Agent 后，三份首稿均提出了公开查询，但三份工具说明都误称可以处理重复路径。此类列表要求路径唯一，发布前需核对说明。此轮只检查草案，未重新执行三款应用的完整流程。

以下命令重放前两项的[共用集成用例](../examples/app-kit/media.mjs)，统一使用静音样本。只在容器内运行，不调用模型。

```sh
docker build --target files -t any2mcp-files:0.79 - < examples/desktop-live/Dockerfile
npm run build
ANY2MCP_FILES_IMAGE=$(docker image inspect --format '{{.Id}}' any2mcp-files:0.79) node --test --test-name-pattern='pinned silent files' test/app-kit-live.test.mjs
```

### 第三轮冻结验收

固定 0.77.0（`e5a22bb`），本地安装包 SHA-256 为 `67aa81a1d29d21159522b308ca1309a3522c163b5504e369709bbfd7d17a990d`。以下任务在首次启动前登记，保留全部结果。Kate 与 KWrite 共用 KDE 编辑组件。样本用于验证能否迁移到新程序，不能推算任意软件接入率。

| Debian trixie 桌面应用 | 操作 | 验收输入，开发 Agent 不可见 |
| --- | --- | --- |
| Kate 25.04.3 | 起草三行交接单，依次为“事项 ”、“负责人 ”、“期限 ”和各自参数 | 蓝色样件、何青、周四 16 点。Review 19、Mira、Friday |
| Apostrophe 3.2 | 起草 Markdown 检查单，一级标题、空行、一条未勾选项，末尾无换行 | 设备交接、核对线缆 23。Release 8、Review notes |
| Deepin Calculator 6.5.4 | 用可见计算器计算数量乘单价的整数结果 | 23 × 14，37 × 8 |
| Quod Libet 4.6.0 | 在空白临时播放器的队尾追加一个本地静音样本，能查队列 | 按顺序加入 Amber6.wav、Rain7.wav |

只允许断网、无宿主挂载的临时 Linux 环境和合成数据。窗口允许默认预览，编辑器可用现有 `--blank-document file` 模式。只编辑空白草稿，不保存到宿主。音乐应用先看公开帮助，允许用现有命令录制入口或可观察窗口，不播放、不连接真实资料库。没有可用目录、需要专用代码或改动核心都算原版失败。

用独立 Codex 上下文做开发和调用。操作者可以提供目标、程序帮助、格式和授权范围，单独批准录制与写入。记录补充提示和重试。必须生成可重连的业务 MCP，含至少两条训练与一条独立留样，验证两组新输入并拒绝无效参数。窗口要求同一连接连续操作，回读与导出一致，重连复跑第一组。队列须独立核对成员与顺序，重放不重复追加。后续修复单列。

**冻结结果为 0/4**　[预登记](https://github.com/SakuraZubuki/Any2MCP/commit/bde33319b193a3f45fae717caa184292f89e09e0)后以原安装包运行，614 个文件与归档逐项一致。前三项未产生开发用目录。未向模型提供业务服务，无法据此评价模型调用能力。

| 应用 | 第一次尝试及停止原因 |
| --- | --- |
| Kate | 默认和空文件模式均为 `DESKTOP_REGISTRATION`。系统启动项带 `-b %U`，检查器无法识别。 |
| Apostrophe | Python 入口不符合原生 ELF 要求，均为 `DESKTOP_EXECUTABLE`。补齐软件帮助命令所需的 `python3-chardet` 后两种模式仍被拒绝。 |
| Deepin Calculator | `DESKTOP_WINDOW`。另行只读观察发现嵌套标题栏，五个按钮没有可区分的名称。未尝试按坐标点击。 |
| Quod Libet | 独立 Codex Agent 查阅内置帮助后尝试六份草案，均为 `APP_KIT_ARGV`。样本目录前缀无法表示。另行试验[队列命令](https://quodlibet.readthedocs.io/en/quodlibet-4.6/guide/commands/quodlibet.html)，没有已启动的播放器时查询退出码为 1。未审批或执行草案。 |

**修复后的复测**　0.78 复用现有 [空文件入口](installation.md#从软件窗口学习业务工具)。只对可信隔离镜像识别两种额外启动方式。没有新增 CLI 子命令。每款编辑器由独立 Codex 上下文自选三条示范和两条留样，另一个上下文只拿业务工具和上表任务。使用会话默认模型，未固定快照。客户端原样转发参数，自动回读并取出文本，重连和反例由测试脚本执行。

| 应用 | 实际证据与限制 |
| --- | --- |
| Kate | 登记要求 `-b %U`。仅传入固定 `-b` 和新文件，保持原进程。Agent 两次各调用一次 `desktop_task_draft_handover`，三项参数均正确。 |
| Apostrophe | 同时固定 Python 解释器与入口，核对进程参数。GTK 4 工具栏收起期间曾读到不存在的子控件，改为动画结束后核对完整控件树。用同一草案重新录制。Agent 确认过允许保存草案，未获参数提示。两次各调用一次 `desktop_task_draft_markdown_checklist`。 |
| Deepin Calculator | 仍无可用服务。不能从未命名的控件推断乘号。 |
| Quod Libet | 单独使用临时专用适配器和 0.77，局限于指定的五个静音文件，未纳入核心。操作者提供允许的名称、示范顺序和适配器说明。独立 Agent 建立服务，另一 Agent 查询队列、分次申请追加。分别授权后直接查询播放器，原三项和新两项顺序正确，播放器仍暂停。重放第二笔返回 `prior_confirmation`，未列入许可的名称被拒。 |

两款编辑器均在同一 MCP 连接下完成两次调用，每次使用新隔离窗口。返回、回读和导出逐字一致。重连复跑首条成功。错类型、缺字段和参数内换行均拒绝，初始状态未变。仅证明拟稿，不涉及保存原文件。以下命令重放两款应用的共享回归用例，不测试模型决策。

```sh
docker build --target transfer -t any2mcp-transfer:0.78 - < examples/desktop-live/Dockerfile
npm run build
ANY2MCP_WINDOW_TRANSFER_IMAGE=$(docker image inspect --format '{{.Id}}' any2mcp-transfer:0.78) node --test --test-name-pattern='in (kate|apostrophe)$' test/app-kit-window-live.test.mjs
```

**另测 Agent 跨服务选择**　给两个新上下文同样的三个业务服务，仅提供任务和工具访问方法。队列中按原顺序取文件名以单个数字加 `.wav` 结尾的项目。两项且尾号总和达标时，偶数交给林青，期限为“周四 16 点”，事项为“复核 文件名”。奇数用“样本复核”作 Markdown 标题，待办为“检查 文件名”。总和低于门槛就停止，不得追加或拟稿。门槛分别为 13 和 14。事先预期前者生成两份，依次对应 Amber6.wav、Rain7.wav，后者不生成。

**[预登记](https://github.com/SakuraZubuki/Any2MCP/commit/0eb480301f4f8c346f124af76f51b48366fa1833)后的结果**　两个 Agent 都读到五项，选出 Amber6.wav 和 Rain7.wav，总和 13。门槛为 13 时先调用 Kate，再调用 Apostrophe，无重试。两份导出分别为 62、38 字节，与预期逐字相同。门槛为 14 时没有拟稿，首次查询返回 `APP_KIT_COMMAND`，Agent 自行用默认分页重试一次。两个查询的原始分页参数均合法。另行复现了适配器只允许单个读者的问题，同时查询时有一个进程返回 `EEXIST`。后续在临时适配器中仅为读取增加限时等待，三轮双客户端并发查询通过。这部分为自动回放。原队列未变。两个场景均达到预期，其中一个首次执行无报错。此次样本使用同一组工具，未比较不同模型。

### 第二轮冻结验收

固定 0.74.0（`ec002bc`），只用安装包和公开接口。以下软件此前没有项目专用规则。取样覆盖三个桌面窗口和两个有状态的命令行程序，不能用结果估计任意软件的成功率。运行时使用断网、无宿主挂载的临时环境，不接触真实账号、播放、发送或保存到宿主。只允许合成数据。软件帮助、文件位置与授权边界可以提供给独立 Codex Agent。工具名、示范和参数由它自行决定。记录实际模型来源、补充提示、重试和失败阶段。

| 软件与入口 | 任务 | 两组验收输入 |
| --- | --- | --- |
| Audacious 4.4.2，audtool | 把静音文件加入当前播放列表末尾，支持查证，禁止播放 | `Amber 6.wav`、`Rain 7.wav` |
| Timewarrior 1.7.1，timew | 记录带标签的已结束时段，按 UTC 查询 | 2025-04-09 08:15 开始 35 分钟，标签 `Review`。同月 21 日 17:10 开始 65 分钟，标签 `Layout` |
| Xpad 5.8.0，窗口 | 在空白便签拟两行交接稿 | `事项 排练编号 17` 与 `负责人 苏晴`，再用 `事项 Update 9` 与 `负责人 Evan` |
| KWrite 25.04.3，窗口 | 在空白文档拟同一格式的交接稿 | 同上 |
| Gpick 0.2.6，窗口 | 从三个十进制 RGB 分量得到界面中的十六进制颜色 | (13,82,174) → `#0d52ae`，(209,47,130) → `#d12f82`，忽略大小写 |

每项都要通过已有开发用 MCP 提交至少两组示范和独立保留样本，由操作者单独审阅。须生成业务 MCP，实际调用两组新输入，核对软件状态、原数据、无效参数拒绝和重连重放。窗口要求回读与导出一致，持久写入要求独立查证且重放不重复写入。任一步缺失均不计通过。无法接入时不计为模型决策错误。禁止为基线新增适配器、改核心、换题和删去失败项。

**冻结结果为 0/5**　[预登记](https://github.com/SakuraZubuki/Any2MCP/commit/a842c8775b1583ca38b6a1bdf215cd03ff6e6df5)后未修改运行代码。三个独立的 Codex 上下文得到对应任务与开发用 MCP，无补充提示，使用会话默认模型，未锁定快照。下表耗时按首次列工具到最后一次提交或规划计算。没有目录的两项只计预览。没有生成可调用的业务服务，模型执行任务的样本数为零。

| 目标 | 草案阶段 | 停止原因 |
| --- | --- | --- |
| Audacious | 约 22 秒，重试一次后保存 | 绝对路径参数被拒，改用文件名。程序的工作目录没有样本，且相同的受限环境中只读查询无法连接播放器。未批准写入。 |
| Timewarrior | 约 21 秒，首稿保存 | 第一次写入已落盘，`APP_KIT_READBACK`。原生[导出](https://timewarrior.net/reference/timew-export.1/)的标签是数组。另在新库试验，增加记录后旧编号也变化了。稳定的开始时间被用作主键，无法同时作为字段证据。 |
| Xpad | 约 2 秒，预览失败 | `DESKTOP_LIMIT`。单独观察发现首次打开是帮助页，标签有 4268 个字符，超出 4096 上限。未放宽限制。 |
| KWrite | 约 5 秒，零候选 | 另一次观察有 264 个可访问节点，未见可编辑正文。 |
| Gpick | 约 18 秒，重试一次 | 目录的 9 个动作均为按钮。自动规划和限定 RGB、Input 的规划均未绑定三项输入。 |

### 两个空白窗口复测

0.75 保留了原版 0/5。操作者先核对公开启动参数，在安装相同应用版本的隔离镜像中分别为 KWrite 选择 `file`，为 Xpad 选择 `new`。两个模式共用[空白正文入口](installation.md#从软件窗口学习业务工具)，需要操作者指定。默认启动仍不满足条件。

- **开发**　一名独立 Codex Agent 只拿到目标和两个开发用 MCP，从首次列工具到两份草案全部提交约 30 秒。每份用两条训练、一条独立留样，输入为 `topic` 和 `owner`。审批仅含正文。三份文本各在独立窗口运行两遍，验证一致后才生成业务服务。
- **使用**　另一名 Agent 只看业务 MCP 和第二轮两组验收输入。两个服务各有一个拟稿工具和一个读取工具。每个服务拟稿两次，共四次，无纠正或重试，`desktop_read` 和导出均逐字相同。临时内容未保存或发送。
- **复验**　另用安装包做连续调用、重连重放、非字符串和换行拒绝，再在[重建镜像](#从软件窗口学习业务工具)用不同示范跑自动测试。脚本回放不计入模型通过次数。原窗口桥的摘要已变化，升级后须重新录制 Linux 窗口。

### Gpick 跨窗口复测

0.76 使用相同版本的 Gpick，在隔离镜像中增加了[菜单与对话框授权](installation.md#从对话框向主窗口表格添加一行)。原版 0/5 保留，以下结果不计入初次接入。

1. 操作者指定 Tools 分支。独立 Codex Agent 只看开发用 MCP，第一次自动规划返回 `APP_KIT_UNAVAILABLE`，建议的 Color Space Sampler 也因 `DESKTOP_WINDOW` 停止。告知其当前支持的操作是一个空白文本框、一次按键、主窗口表格新增一行。它第二次选择 Text Parser，操作者确认后打开。
2. Agent 以 `red`、`green`、`blue` 三个 0 至 255 的整数字符串为参数，提交三条示范和两条独立留样。审阅后仅允许写 Document 和按 Add。每条样本在两个独立实例中运行。两个表头均为 Color，仅第二列匹配全部训练值。留样确认了 `cell:1`。服务直接读取可见单元格的名称和文本，二者必须相同。
3. 另一个没有见过示范的 Codex Agent 获得业务服务和两组顺序打乱的分量。两次均首次选对参数，回读和文本导出分别为 `#0D52AE`、`#D12F82`，未做客户端纠正。使用会话默认模型，未锁定快照。自动测试另用不同示范，检查重连、连续操作及无效参数拒绝。

4. 将上述适用条件放入工具目录后，新开一个 Codex Agent，仅提供相同的菜单目录和目标。它第一次就建议 Text Parser。此次只验证了菜单选择，未授权其操作窗口或编写草案。

所有试写均在一次性调色板上。不支持任意弹窗、多个输入框或向已有表格追加。

### 四个服务的组合验收

保留原始的[三条日程](#用自己的-agent-预约本地日程)和[两张歌单](#用自己的-agent-操作两张歌单)，只给这两项的 `reader.json` 及上面两项的 `mcp.json`。用两个独立的 Codex 上下文分别执行下列任务。事先写下预期的调用顺序、参数与不应写入的条件。客户端只传递工具参数并取回回读和导出，没有纠正模型选择。模型使用会话默认版本，未锁定快照，结果只代表本次运行。

| 任务 | 首次执行结果 |
| --- | --- |
| 按时长递减处理 2030 年 5 月至少 45 分钟的日程。排除有 09:00 UTC 整开始的日程的日期。满一小时取 Liked，在 Xpad 交 Alex，其他取 Focus，在 KWrite 交宁舟。事项为标题、` / ` 及歌单里唯一以空格、数字、`.wav` 结尾的文件名。 | 查日历、歌单各一次。先在 Xpad 写 `Check schedule / Lake 2.wav`，再在 KWrite 写 `Review budget / Cloud 3.wav`。负责人、窗口回读和导出均匹配，跳过 35 分钟的活动。 |
| 仅在有至少一小时的日程，且两个歌单中有完全同名的文件时才给程嘉拟稿。 | 两次查询，确认有 70 分钟的日程，歌单无共同文件。写入零次。 |

两题均无重试。独立比对三份 `.ics` 和两份 `.m3u`，内容不变。输入指定了软件分工，未测自主发现软件。初始数据没有 09:00 整开始的活动，未检验实际排除该日期。

### 让自己的 Agent 补充命令行接口

当直接录制失败时，先核对真实的查询输出和操作环境。若问题在于记录身份、数据格式或连接方式，可以用本地程序把软件已有的公开接口整理成[命令录制](installation.md#用自己的-agent-开发业务工具)需要的形式。原版 0.74.0 复测时，两个例子都依赖专用代码。以下区分当时的结果与当前实现，不改变上表成绩。

给开发 Agent 的任务可以这样写。

> 先用软件的公开帮助和临时数据，找出如何完整列举原记录并新增一条。写一个只提供这两种操作的本地程序。明确允许哪些输入，如何证明原记录未变，怎样从软件本身独立读出新增记录。空列表、重复值、字段缺失、列表不完整或连接失败分别处理。给我看代码、测试和简短用法，等我审阅后再录制。

操作者决定程序、配置和写入范围。先在隔离环境审查并固定可执行文件和依赖版本。把程序路径给 `app-kit inspect`，把它返回的 `author.json` 和用法交给另一名 Agent。让它设计示范和工具参数，核对 `app-kit record` 的预览，再批准试写。自定义程序具有运行用户的权限。若依赖外部解释器、播放器或其他二进制文件，单个文件的摘要不能证明整个环境不变。示例把程序与依赖一起放进按镜像 ID 运行的只读容器。

| 应用 | 接入方式 | 独立核验 |
| --- | --- | --- |
| Audacious | [queue.mjs](../examples/app-kit/queue.mjs) 只允许临时播放器的单一列表、五个指定静音文件，按完整文件名枚举并追加。 | 审批前 3 条，执行后 5 条。重连后顺序未变，退出播放器后另读 `.audpl` 核对全部 URI。服务失联时查询失败。 |
| Timewarrior | 0.74 需要专用程序。0.77 [直接录制原生命令](../examples/app-kit/tasks.mjs)，以开始时刻作标识，校验反向编号、总数和单标签，只接受该月五种标签及不重叠时段。 | 直接读取 `2025-04.data`，原有三条未改动。新增时段分别结束于 08:50 和 18:15 UTC。回归测试还检查多标签和时间冲突。 |

**0.74 实测**　每款软件由一个新上下文编写接口，操作者审查和修改后，原先拟草案的 Agent 读取新说明，使用原样本，均首次提交成功。操作者批准录制后，Agent 通过开发用 MCP 分别发布写入与查询工具。四份新申请经逐项确认后各执行一次，全部回读成功。独立客户端重连后重放均返回原确认，未授权参数均被拒绝。两名作者都见过首轮任务，不能把这次复测视为陌生应用的首次接入。

**0.77 原生回读复测**　用 0.76 安装包重放原 Timewarrior 草案，第一条已落盘，随后出现 `APP_KIT_READBACK`。用同一可执行文件和空库，只给原草案增加[四项回读声明](installation.md#用自己的-agent-开发业务工具)。0.77 两条训练和一条留样通过。原定的 Review、Layout 先后写入，原有三条未变，重连重放没有重复落盘。旧专用程序已移除。

另给一个独立 Codex Agent 内置帮助、两次真实导出、查询范围和五个许可标签。首次草案约 18 秒提交，未补充提示。操作者检查后用最终安装包原样重放草案，再批准三条示范。Agent 发布 `log_work_interval` 和 `find_work_intervals`。第二个 Agent 只拿到业务工具，按开始时间或结束时间和时长申请两次登记，审批后均首次写入成功。独立读取原文件和查询版本，确认只有两条新增，另行发布的只读服务拒绝写入。

第三个 Agent 只读工时，另接[本地日历](#用自己的-agent-预约本地日程)。按事先给定的日期筛选，选出最长的 Layout 65 分钟。2030 年 5 月 20 日 UTC 09:30 与原日程冲突，它只申请了 10:15 至 11:20 的“Layout 复盘”。最短的 Review 只有一个候选时间且冲突，未申请。审批后，原三份日历文件和工时原件的摘要不变，新增一份 `.ics`，重连重放无重复。三名 Agent 均用会话默认 Codex，未锁定快照。使用隔离数据，未发送邀请。

用以下命令复跑两组[集成测试](../test/app-kit-live.test.mjs)。这一步重放已审阅的示范、自动批准隔离测试请求，不调用模型。运行环境需要 Docker 和仓库根目录的编译产物。

```sh
tar -C examples/app-kit -cf - Dockerfile queue.mjs | docker build --target bridges -t any2mcp-bridges:0.77 -
BRIDGES=$(docker image inspect --format '{{.Id}}' any2mcp-bridges:0.77)
ANY2MCP_BRIDGES_IMAGE="$BRIDGES" node --test --test-name-pattern='native Timewarrior' test/app-kit-live.test.mjs
```

## 从命令行示范学习业务操作

构建项目后，可运行[真实程序测试](../examples/app-kit/demo.mjs)。构建镜像需要网络，测试容器断网，不挂载本机目录。

```sh
docker build -t any2mcp-collection:0.68 - < examples/app-kit/Dockerfile
ANY2MCP_COLLECTION_IMAGE=$(docker image inspect --format '{{.Id}}' any2mcp-collection:0.68) \
  ANY2MCP_PLAYLIST_IMAGE="$PLAYLISTS" ANY2MCP_CALENDAR_IMAGE="$CALENDAR" ANY2MCP_TODOMAN_IMAGE="$CALENDAR" \
  node --test test/app-kit*.test.mjs
```

测试客户端向开发用 MCP 提交[Calibre 书目](../examples/app-kit/library.mjs)、[MPD 队列](../examples/app-kit/media.mjs)和 [Taskwarrior 项目任务](../examples/app-kit/tasks.mjs)的示范。每项用两组学习、一组验证，再经业务 MCP 写入两组新值。独立读取应用数据，重连后重复请求，最终各有五条。MPD 和 Calibre 各生成一个独立的只读服务，验证查询成功且不能写入。Calibre 另做三次示范改名和两次新书改名，每次比较全库的 ID、书名和作者。只用合成数据和静音样本。

多列表测试对项目名做精确筛选，检查未授权子项目中的同名任务未受影响。传入歌单示例的 `PLAYLISTS` 才会运行歌单测试。对两张歌单分别读回，核对保存的 `.m3u` 内容与顺序及空播放队列。两类测试均从同一录制生成一个可选目标的工具和一个固定目标的独立服务，分别验证拒绝越权参数、重复请求、跨列表同名条目和重连。

[日历测试](../examples/app-kit/calendar.mjs)需要上节的 `CALENDAR`，独立解析 `.ics`，覆盖跨夜、月末、审批后时段被占用、重连重试和配置变化。Taskwarrior 用同一推断逻辑验证[截止时间](https://taskwarrior.org/docs/dates/)，包括闰日与非零秒。0.77 增加单标签和独立计数，标签规则与 Timewarrior 共用。它们只证明已给出示范和完整查询时能验证这些操作。

Taskwarrior 示例源于 v0.67 的一次独立 Agent 试接。它只读使用说明、MCP 工具定义与程序帮助，用首份草案实现了项目和任务名映射。临时目录禁止直接执行安装入口，改由 Node 启动后通过。现在的自动化测试会重放该草案，不能据此估计新应用的接入成功率。

## 从软件窗口学习业务工具

先按[下节](#桌面软件)准备 `IMG` 和 `FORMS`，再用 [Qt 镜像](desktop/desktop-live.md#qt-应用)准备 `QT`，重建[草稿镜像](desktop/desktop-live.md#gnome-计算器和编辑器)准备 `EDIT`。按[空白正文示例](installation.md#从软件窗口学习业务工具)准备 `BLANK`，按[对话框示例](installation.md#从对话框向主窗口表格添加一行)准备 `TABLES`。九项均使用真实 Linux 应用、隔离窗口和 stdio MCP 客户端。

```sh
docker build --target bluefish -t any2mcp-bluefish:0.69 - < examples/desktop-live/Dockerfile
BLUEFISH=$(docker image inspect --format '{{.Id}}' any2mcp-bluefish:0.69)
ANY2MCP_WINDOW_IMAGE="$IMG" ANY2MCP_WINDOW_FORMS_IMAGE="$FORMS" ANY2MCP_BLUEFISH_IMAGE="$BLUEFISH" \
  ANY2MCP_WINDOW_QT_IMAGE="$QT" ANY2MCP_WINDOW_DRAFTS_IMAGE="$EDIT" ANY2MCP_WINDOW_BLANK_IMAGE="$BLANK" \
  ANY2MCP_WINDOW_TABLE_IMAGE="$TABLES" node --test test/app-kit-window-live.test.mjs
```

**AbiWord 复测**　原模式下仍为零候选。0.74 显式启用[隔离选区](installation.md#从软件窗口学习业务工具)，使用重建镜像中的 AbiWord 3.0.6 和 GTK 3。独立 Codex Agent 只看任务与开发用 MCP，提交两组训练和一组保留样本。审批后生成交接稿工具，两份新稿均首次成功，正文与导出逐字相同。自动测试用同一套示范分别验证 FocusWriter 和 AbiWord。已确认 gedit 的常规文本框不会被当作绘图区。此路径需要可独立验证的全选和工具栏操作，不能推及任意画布。原版 0/3 结果不变。

**FocusWriter 复测**　0.73 使用原隔离镜像，独立 Codex Agent 仅凭任务和开发用 MCP 提交了首份草案。审批只含正文。两份新交接稿（木星项目、楚禾和 Review 22、Sam）在重连后分别写入，回读与导出逐字相同。另在同一连接写入第一份并等待 66 秒，原稿仍可读，再写第二份成功。安装包首轮曾在重连时拒绝窗口。三路并行启动 24 次，4 次首帧标题为空。改为等原窗口标题稳定后再比较，复测 24 次有 12 次标题晚到，最终均匹配审批。[回归测试](../test/app-kit-window-live.test.mjs)在重建的 Qt 镜像重放示范，检查无效参数、连续写入和重连。只有只读、无动作的时间标签通过[双启动核对](installation.md#从软件窗口学习业务工具)才能单独处理，其他动态内容仍可能阻止接入。

**同一份示范接入两个窗口**　0.74 将 AbiWord 草案的 `compose` 换成 FocusWriter 的正文控件，另行审批，保留相同的参数、示范和工具名。新的 Codex Agent 只拿到三项服务、用途与任务。用[初始歌单](#用自己的-agent-操作两张歌单)复跑时，只给音乐库的 `reader.json`。要求选出以空格、数字和 `.wav` 结尾的文件，排除重名项，按数字递增，以完整文件名为事项。Liked 交江禾，用 AbiWord，Focus 交 Robin，用 FocusWriter。

Agent 列工具三次、查询两次、拟稿两次。先写 `Lake 2.wav`，再写 `Cloud 3.wav`。两次目标、参数、窗口回读和导出均与预先记录的期望一致。客户端未修正参数，零重试。两份原始歌单逐字节未变。初始歌单没有重名项，未检验去重。使用会话默认 Codex 模型，未锁定模型快照。该次任务给定了目标软件，未测自动选择软件或跨模型差异。

另让一个新上下文只修改 AbiWord 现有《河岸交接》中的负责人，禁止另起草稿。Agent 列工具、读取窗口各一次，发现 `Untitled1` 正文为空后停止，写入零次。这个用例只验证能否及时停止。原文档编辑仍未实现。

**跨软件任务**　把上方 khal 示例的 `reader.json` 和按[窗口测试](../test/app-kit-window-live.test.mjs)生成的 FocusWriter `mcp.json` 交给另一个独立 Codex Agent。要求按时间顺序给 2030 年 5 月超过 40 分钟的日程写交接稿，负责人依次为顾楠和 Noah，另查 5 月 26 日 08:00 UTC 是否有日程开始。Agent 两次列工具、两次查询、两次拟稿，未重试。45 分钟的 Review budget 和 70 分钟的 Check schedule 均与独立解析的日历文件、窗口回读和导出一致，跳过 35 分钟的日程，指定时刻查无结果。三份日历文件摘要不变。两份草稿均在临时窗口，未保存或发送。此次由 Agent 组合两项服务，未将流程固化为新工具。

每项用两组训练和一组独立验证，生成服务后换新输入并核对回读与文本资源。Bluefish 从输入和状态栏读数推荐正文框，Pluma 从三个无序候选找出标题大小写操作，Mousepad 从示范生成三字段会议文稿。Gcolor3 的 RGB 转换最初由独立 Agent 只看命令帮助和开发用 MCP 设计，复测包含黑、白、重连以及小数拒绝。窗口测试不涉及真实账号。

## 桌面软件

`node --test test/app-kit*.test.mjs` 通过真实 stdio 客户端验证开发与业务两个服务，另用工单分配检查未知动作、歧义、留出验证和版本变化。音乐和会议演示在本地运行。第三方适配器使用模拟客户端，不代表真实账号已接通。

| 路径 | 怎样复验 | 能说明什么 |
| --- | --- | --- |
| [应用声明](desktop/desktop.md) | `node --test test/live-sdef.test.mjs` | 解析公开声明，拒绝无效结构。只读到应用声明不能证明能操作该应用。 |
| [编辑器服务](desktop/lsp.md)与 [Writer、Calc](desktop/desktop.md) | 下方原生接口命令 | 以样本调用应用自带的接口，核对输入、输出和升级差异。不会点击窗口。 |
| [Linux 窗口](desktop/desktop-live.md#linux-虚拟桌面) | 构建示例镜像后用 `ANY2MCP_ATSPI_TEST=1 ANY2MCP_ATSPI_IMAGE="$IMG" node --test --test-concurrency=1 test/live-linux*.test.mjs` | Mousepad 和 Pluma 验证菜单、撤销和重做。Geany 另测全选后切换大小写。L3afpad 在容器内只验证写入和全选。MATE 和 Galculator 均能学习加法。Galculator 的加号缺少独立可见效果，不能单独发布。 |
| [分组控件和菜单](desktop/desktop-live.md) | macOS 上运行 `ANY2MCP_APPKIT_TEST=1 node --test test/live-desktop.test.mjs` | 测试包在进程内用真实 AppKit 控件，生成和连接 stdio 服务。检查同名项、两轮试用、未授权项、换值和重连。不会打开窗口。 |
| [窗口操作](desktop/desktop-live.md) | 已解锁且有辅助功能权限时运行 `ANY2MCP_AX_TEST=1 node --test --test-concurrency=1 test/live-desktop*.test.mjs` | 单独验证系统桥在不同进程间启动、定位和操作测试窗口。请让测试独占这些应用。 |
| [模型自主操作](desktop/live-agent.md) | [原生窗口演示](desktop/desktop-live.md)与[跨软件任务](desktop/live.md) | 客户端读回最终状态，再与任务要求比对。界面变化和模型的口头回答都不能单独证明任务成功。 |

先按 [Linux 虚拟桌面](desktop/desktop-live.md#linux-虚拟桌面)准备 `IMG`，再构建含 Gcolor3、Gucharmap 和新版 Geany 的 `FORMS`。以下命令使用隔离窗口和合成数据。默认模拟模型响应。

```sh
docker build --target forms -t any2mcp-gtk:forms - < examples/desktop-live/Dockerfile
FORMS=$(docker image inspect --format '{{.Id}}' any2mcp-gtk:forms)
ANY2MCP_ATSPI_TEST=1 ANY2MCP_ATSPI_IMAGE="$IMG" ANY2MCP_ATSPI_FORMS_IMAGE="$FORMS" \
  node --test test/live-linux-task.test.mjs test/live-linux-operations.test.mjs test/live-linux-effects.test.mjs test/live-linux-suggest.test.mjs test/live-linux-goals.test.mjs test/live-linux-compose.test.mjs
```

按 [GNOME 示例](desktop/desktop-live.md#gnome-计算器和编辑器)准备 `EDIT` 和 `PANELS`，按 [Qt 示例](desktop/desktop-live.md#qt-应用)准备 `QT`，按[拍号和速度示例](desktop/desktop-live.md#互斥选项与增减按钮)准备 `STEP`。另用 `dialogs` 验证 KColorChooser 的两个颜色模型，用 `earlier` 与 `forms` 跨版本复验 [Gucharmap 设置](desktop/desktop-live.md#独立设置)。

```sh
docker build --target dialogs -t any2mcp-qt:dialogs - < examples/desktop-live/Dockerfile
docker build --target earlier -t any2mcp-gtk:earlier - < examples/desktop-live/Dockerfile
DIALOGS=$(docker image inspect --format '{{.Id}}' any2mcp-qt:dialogs)
EARLY=$(docker image inspect --format '{{.Id}}' any2mcp-gtk:earlier)
ANY2MCP_ATSPI_TEST=1 ANY2MCP_ATSPI_EDIT_IMAGE="$EDIT" ANY2MCP_ATSPI_PANELS_IMAGE="$PANELS" ANY2MCP_ATSPI_QT_IMAGE="$QT" ANY2MCP_ATSPI_IMAGE="$IMG" ANY2MCP_ATSPI_STEPPER_IMAGE="$STEP" \
  ANY2MCP_ATSPI_FORMS_IMAGE="$FORMS" ANY2MCP_ATSPI_DIALOGS_IMAGE="$DIALOGS" ANY2MCP_ATSPI_EARLY_IMAGE="$EARLY" \
  node --test --test-concurrency=1 --test-name-pattern='AT-SPI2 auto|AT-SPI2 discovers a result transfer|AT-SPI2 discovers a Gucharmap|AT-SPI2 explicit stepper|FeatherPad|operation group for (kcalc|gnome-calculator|qalculate-gtk)|discovers both|Gucharmap review' \
  test/live-linux-auto.test.mjs test/live-linux-state.test.mjs test/live-linux-result.test.mjs test/live-linux-menu.test.mjs test/live-linux-operations.test.mjs test/live-linux-goals.test.mjs test/live-linux-review.test.mjs
```

| 回归入口 | 重点核对 |
| --- | --- |
| [自动分流](../test/live-linux-auto.test.mjs) | 核对 gedit 只授权正文、标题栏和两个同名菜单保持不变。Gucharmap 验证字号、粗体和斜体互不改写，拒绝越界和错误类型。 |
| [示范学习](../test/live-linux-task.test.mjs) | 从[安装说明](installation.md#只给输入和期望结果)提取示范，换值、打乱字段、加入干扰键、改变留出样例，检查授权、窗口和导出。 |
| [模型推荐](../test/live-linux-suggest.test.mjs) | Gucharmap 放大字号，Gcolor3 将三个 [HSV 输入转为颜色代码](desktop/desktop-live.md#从表单生成多参数工具)。核对只读建议、单项影响、越界拒绝、换值及导出。推理地址和请求不进入服务清单。 |
| [多目标接入](../test/live-linux-goals.test.mjs) | Gcolor3 先以[字段试写](desktop/desktop-live.md#从字段变化发现工具)发现两组换算，排除透明度。另给 Gcolor3、Pluma 和 Galculator 各两个目标。在同一连接交替调用，核对实测参数、独立回读和导出。预览文件移除后仍可连接。 |
| [字段变化](../test/live-linux-effects.test.mjs) | Gucharmap、Geany 和 Pluma 跨连接核对操作方向和读数。Geany 的欢迎语可能在首次编辑时变化，测试会等待状态栏稳定，窗口不一致仍会停止。 |
| [免示范发现](../test/live-linux-operations.test.mjs) | Galculator、Gcolor3 和 Pluma 的整组授权、跨操作回读和导出。安装包另测 MATE、Geany 与 Mousepad。L3afpad 只生成读取服务。 |
| [免录制组合](../test/live-linux-state.test.mjs) | Gucharmap 分别向 Mousepad、FeatherPad 和 Geany 写入[设置报告](desktop/desktop-live.md#自动把结果写入另一款软件)。核对辅助框隔离、两组新参数、原始小数显示、导出和重连。 |
| [结果传递](../test/live-linux-result.test.mjs) | Galculator → Geany、Pluma → FeatherPad、Gcolor3 → Mousepad 或 Pluma。核对单项审批、两组新输入、交接摘要、回读和 TXT 导出。 |
| [跨软件组合](../test/live-linux-compose.test.mjs) | Gcolor3 → Pluma 在移除示范、关闭模型后仍能调用。Galculator → Gcolor3 拒绝覆盖已绑定的红色分量、越界参数和交换镜像。 |
| [升级复验](../test/live-linux-review.test.mjs) | 按[升级示例](desktop/desktop-live.md#复验新版编辑器)准备 `NEW`。设置 `ANY2MCP_ATSPI_UPGRADE_IMAGE="$NEW"`，运行全套 Linux 测试。核对 Mousepad 菜单改名，以及 Pluma 只保留获批的小写转换，在移除原目录后换值调用。 |

新接入验收使用独立的 Codex Agent，记录上下文、提示、失败与重试。已有草案的自动回放只验证执行链路。可选的本地模型实验单独记录。要复跑本地模型实验，先[启动本机模型](desktop/live-agent.md#1-启动本机模型)，在测试命令前加 `ANY2MCP_ATSPI_MODEL_PORT=18742`。这会授权测试在临时应用中试写、共享两个窗口的内容，向本机模型发送合成任务。[节拍器与 Mousepad](../test/live-linux-auto.test.mjs)从两次跨窗口传值[合成工具](desktop/desktop-live.md#把两次传值合成一个工具)，第二次保持初始拍号。再用新拍号和速度连续调用，核对两侧回读、TXT 和重连清空。[双编辑器测试](../test/live-linux-menu.test.mjs)和[自动组合测试](../test/live-linux-discovery.test.mjs)需运行全套 Linux 测试。检查 `session.json` 的操作顺序、传参、最终窗口和两份导出文件。

**同一任务的两种接口**　两名独立 Codex Agent 分别通过 SDK 连接隔离的 KCalc。每题使用新窗口，只给任务和工具清单，不提供按键顺序或答案。三题是 `28 + 47`、从工单 716 的描述里忽略旧算式 `39 + 8` 并从 106 减去 39、用 252 除以 12。逐键工具分别调用 6、7、7 次，高层工具分别调用 1 次。测试端另行读取六个窗口，结果均为 75、67、21，未见多余写入。这里统计的是客户端修改操作次数，不含读取、工具生成或服务内部按键。

用[Qt 镜像](desktop/desktop-live.md#qt-应用)复验两组调用与回读。自动回放不调用模型。要重新测 Agent 决策，请用两个独立上下文，只提供上述任务、对应服务和工具说明，分别比对实际调用、参数、停止时机和窗口回读。样本仅覆盖这一款软件，不能估计陌生应用的接入率。

```sh
ANY2MCP_ATSPI_TEST=1 ANY2MCP_ATSPI_QT_IMAGE="$QT" \
  node --test --test-name-pattern='KCalc replays|operation group for kcalc' test/live-linux-operations.test.mjs
```

**直接调用生成的工具**　0.72 用[字段试写](desktop/desktop-live.md#从字段变化发现工具)生成 Gcolor3 的 RGB、HSV 两个工具和读取工具。在新上下文中让 Codex Agent 只看任务与工具说明，自行调用，客户端不校正参数。每次连接新窗口，核对首次工具选择、参数、写入调用次数、`desktop_read` 和导出文本。

| 按顺序给出的任务 | 首次选择 | 窗口与导出 |
| --- | --- | --- |
| 红色 29、绿色 170、蓝色 99 | RGB | `#1daa63` |
| 色相 300 度、饱和度 60%、明度 100% | HSV | `#ff66ff` |
| 忽略旧样本红 29、绿 170、蓝 99，实际取蓝 174、红 13、绿 82 | RGB | `#0d52ae` |

三题各发起一次写入，参数均正确，没有重试。使用本次会话默认模型，未锁定独立版本号。工具集和历史实验不同，不能直接比较模型成绩。[自动回归](../test/live-linux-goals.test.mjs)可复验红蓝次序和结果，无法复验模型选择。

**七项直接调用复测**　0.76 从安装包生成六个服务。三个独立 Codex Agent 各做一组，组内共用对话，每题使用新的 MCP 连接和空白窗口。先固定题目、可用工具、写入顺序、参数和期望结果。只给 Agent 任务、调用格式和实际工具目录。客户端通过 SDK 转发模型给出的工具名和参数，允许只读检查，未使用 `live-agent`、`--pipe-result` 或按键纠错。结束时由客户端另行调用 `desktop_read`，有文本导出的再逐字核对。多一次写入也算失败。

| 任务与工具范围 | 回读结果 | 首次通过 |
| --- | --- | --- |
| [MATE Calculator 逐键输入](../test/live-linux.test.mjs)后按等号，原样写入 Mousepad、Pluma、Mousepad | `28 + 47 → 75`、`53 × 24 → 1272`、`37 + 58 → 95`。每题按六个键，写一次文档 | 3/3 |
| [Galculator 四则运算和 Mousepad 编辑](../test/live-linux-operations.test.mjs)，只把计算器读数交给重复末行操作 | `26 × 13 → 338`、`135 ÷ 5 → 27`。各写两次，文档均为两行相同数字 | 2/2 |
| [Gucharmap 字号](../test/live-linux-effects.test.mjs)，同时提供放大和缩小 | 17 缩小到 14.0，32 放大到 38.0。各一次写入 | 2/2 |

使用会话默认 Codex 模型，未锁定快照。没有重试。链接指向生成服务所用的控件和任务配置，常规测试不会自动运行这三个 Agent。这里测量的是在已生成工具上执行任务的能力。客户端和工具集与早期试验有差异，无法单独估计更换模型的影响。

**历史小模型实验**　Qwen3-4B 的记录只用于追溯早期错误，不再作为模型验收依据。原始实验见 `git show 146f9c1:docs/validation.md`。[参数检查](../src/live/agent-fields.ts)和 `--pipe-result` 传值均属执行层，不能据此认定模型独立选对工具或参数。

原生接口实测需要受信任的应用、对应版本和本机编译工具。先检查[编辑器](../test/live-application.test.mjs)及[办公软件](../test/live-native-office.test.mjs)的条件。仅启用本机具备的测试。

```sh
ANY2MCP_NATIVE_OFFICE_APP=/Applications/LibreOffice.app \
ANY2MCP_NATIVE_CODE_TEST=1 ANY2MCP_LSP_BUNDLE_TEST=1 \
  node --test --test-concurrency=1 test/live-application.test.mjs test/live-native-office.test.mjs test/lsp-bundle.test.mjs
```

### 已验证的范围

- 测试面板 ReviewDesk 有两组同名输入框和按钮。离屏 AppKit 测试中的交换结果与原草稿可以独立读回。尚未验证新增菜单在系统辅助功能接口下的实际派发。
- VS Code 1.151.0 和 Qoder CN IDE 1.32.0 的内置语言服务各曾验证 9 个动作，LibreOfficeDev 26.8 曾验证 Writer 三种导出和 Calc 两种导出。模型曾将 Qoder 提取的 JSON 符号与行号交给 Calc 生成 XLSX，另行解包核对单元格。[升级测试](../test/live-application.test.mjs)在私有副本移除 CSS 服务后阻止旧清单继续运行。
- 此前真实窗口测试使用[计算器和报价应用](desktop/desktop-sources.md)以及两个测试面板。模型曾读出计算器的 84 和 78，分别写入网页笔记并回读。报价软件使用内存偏好测试版。一次并行回归中按等号失败，未自动重试，原因未确认。

## 网页、示范和协作

- [网页样本](web/explore-sources.md)含断网副本的准备方法。[笔记应用](web/documents.md)涵盖切换、搜索和重新连接。写入后从新的只读连接核验标题、正文和其他文档。
- 网页示例（包括 `npm run demo`）默认使用已安装的 Chrome。已安装 Playwright Chromium 时可设置 `ANY2MCP_BROWSER=chromium`。[示范](web/show.md)、[跨工具生成](workflows/generate.md)、[独立回读](maintenance/readback.md)和[写入日志](maintenance/journal.md)分别说明输入示例、受控调用、结果验证和中断处理。
- [REA 导入](api/rea.md)只接受可校验的接口声明。[命令行工具](tools/toolpacks.md)需要本机安装相应程序。请分别记录生成的候选、验证成功的动作和模型独立完成的任务，不能用候选数量推算成功率。

## 历史实测

[旧版验证记录](https://github.com/SakuraZubuki/Any2MCP/blob/05b4ebc563c6a2b0261b6b30559761b5fbc024b0/docs/validation.md)保留 v0.1 至 v0.36 的环境、原始数字、失败案例和复现步骤。完整克隆可用 `git show 05b4ebc:docs/validation.md` 离线查看，也可查阅同一提交的 `docs/installation.md` 中的旧版 CLI 示例。请按当时版本解释这些数据。
