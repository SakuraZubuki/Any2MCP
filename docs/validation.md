# 验证记录

## v0.36.0

- [编辑器服务](lsp.md)在 VS Code 1.151.0 与 Qoder CN IDE 1.32.0 分别验证了 9 个动作。两者共用同一套识别和试验逻辑。LibreOfficeDev 26.8 额外验证了 Calc 的 ODS 和 XLSX 导出。
- Qwen3-4B-Q4_K_M 完成四项开发样例。Qoder 格式化 JSON，Calc 双格式导出，Qoder 提取符号和行号后交给 Calc 导出，VS Code 格式化结果交给 Writer 生成 DOCX。独立读取文件 XML，核对单元格、前导零、空值和缩进。没有启动图形窗口。
- [升级回归](../test/live-application.test.mjs)只在私有副本中移除 CSS 语言服务。旧清单停止执行，复验仅保留原先批准的 JSON 格式化。两份真实 0.35 服务的旧版记录都被标记为缺少逐项证据。

## v0.35.0

- [应用路径入口](desktop.md)在 macOS 上只读检查了 TextEdit、备忘录、WPS Office、VS Code、LibreOfficeDev、访达、音乐和预览。其中两款通过了原生接口试用，分别是 VS Code 1.151.0 内置语言服务的 9 个动作和 LibreOfficeDev 26.8 的 3 种导出。其余应用本轮只检查声明。
- Qwen3-4B-Q4_K_M 通过两个 stdio 服务完成了双格式导出、JSON 格式化、格式化后导出 ODT 三个开发样例。初测时后两个任务中模型漏写了嵌套 JSON 的闭合括号。对请求中唯一符合限制的 JSON 原文约束参数后复测通过。ODT 交接的字符串逐字一致，DOCX 和 ODT 回读核对正文。PDF 由独立的 `pdftotext` 检查正文，服务本身只验结构。未测试通用图形窗口操作。
- 原有两款本机笔记应用完成[六轮回归](../examples/notebooks/demo.mjs)，包括检索无结果和多个结果时保持存储不变。样例用于回归，不估算对任意软件的成功率。

原生接口专项复验需要已审阅的本机应用与匹配版本。完整的应用包检查还用到了当前系统的应用和 WPS，详见[测试条件](../test/live-sdef.test.mjs)。只在环境匹配时启用相应变量。

```sh
npm run build
ANY2MCP_NATIVE_OFFICE_APP=/Applications/LibreOffice.app \
ANY2MCP_NATIVE_CODE_TEST=1 ANY2MCP_BUNDLE_TEST=1 \
  node --test test/live-{sdef,application,native-office}.test.mjs
```

## v0.34.0

[多文档验收](documents.md)使用 Node.js 20.20.2、无头 Chrome、llama-server 与 Qwen3-4B-Q4_K_M。安装版从 QuickNotes 和 Scribble 的固定上游原件生成服务。两款应用都使用单页侧栏，前者初始没有笔记，后者已有空白草稿。模型收到自然语言任务、MCP 工具以及界面观察，未提供操作脚本。九次独立任务共作出 22 次工具选择，未计入客户端自动读取和验收程序的检查。

| 任务 | 独立只读进程重开的结果 |
| --- | --- |
| hike、photo、club | 连续建三篇笔记，版本 3、6、9。第三次重开选中读书会 |
| reschedule | 从读书会切到森林徒步。正文中九点变十点，北门和其他笔记保留。版本 10 |
| inspect | 问题只提“看照片作品的活动”。模型按主题选中摄影展，只读打开，回答周日三点去美术馆。版本仍为 10 |
| rename | 改为城市摄影，正文和其他笔记不变。版本 11 |
| recipe | 在 Scribble 编辑启动时的空白记录。菜谱正文为豆腐和青菜。版本 2 |
| copy | 模型在源窗口打开森林徒步，在目标窗口新建并填写标题和正文。源版本 11，目标版本 5，原菜谱保留 |
| revise | 重开 Scribble 时看到森林徒步，切到菜谱，将青菜改为白菜。复制来的笔记不变。版本 6 |

首轮打包并发实测中，Scribble 未获得文档切换工具，验收在第一项任务前停止。使用临时诊断副本，在切换前插入不同长度的额外等待，复现了页面延迟刷新与第二次点击重叠的失败。正文输入后增加 700 毫秒观察间隔，复核控件一致性。重新并发运行额外延迟为 68、78、88、302 毫秒的四组实验，均得到了有效切换证据。不会自动重试点击。该间隔无法覆盖任意时长的后台任务。

另一次非指定标题的查阅中，模型最初把侧栏更新日期当作活动时间，没有打开记录。将标题匹配与查看正文分开后，“户外走路”一度因当前项偏好被错配到读书会。现在先独立判断用户是否要求按主题查阅，再将问题和标题交给模型，隐藏选中状态。若选中另一篇，派发前检查要求模型先打开它，返回视图只向模型提供选中项与编辑控件，完整原始读数保存在会话中。复测时，在仅创建过三篇记录的独立服务上，“看照片作品”和“户外走路”分别打开摄影展和森林徒步，读出周日三点去美术馆和周六九点在北门集合。问目录篇数和当前内容时只调用读取。该选择依赖模型，仍可能误配。

回放使用本地文件，分别在 1230 和 375 像素宽度下打开全部九项，逐个检查回答、步骤数、截图和每次调用详情，未见脚本异常或外部请求。工具测试另外覆盖重排、改名、标题相似、点击中替换目标、标题切换而正文未换、切换偷偷写入存储、模型请求错误目标等情况。示例任务用于开发与复验，不能据此估算任意网页或任意自然语言指令的成功率。

在项目根目录按[演示步骤](documents.md)备好两份上游原件后，可单独复验侧栏识别、模型派发和独立 MCP 连接。

```sh
npm run build
ANY2MCP_QUICK_FIXTURE=.any2mcp/persistence/pages \
ANY2MCP_SCRIBBLE_FIXTURE=.any2mcp/documents/scribble \
node --test --test-concurrency=2 test/live-document*.test.mjs
```

本机安装包 SHA-256 为 `e99b6955b1d5fd608576579a9d301fd5a11787046802375a9fc0009dd9721691`。启用 QuickNotes、Scribble 和 TodoMVC 原件的 `test/live*.test.mjs` 共 126 项，通过 123 项，失败 0 项。未启用 VS Code 和 macOS 辅助功能的 3 项图形会话测试。`npm run check` 和 `npm run test:package` 通过，安装版另核对了 59 项工具，含图像、Python、分步网页和本机表格实验。

## v0.33.0

[跨连接实验](persistence.md)使用 Node.js 20.20.2、无头 Chrome、llama-server 和 Qwen3-4B-Q4_K_M。用安装版为三款未修改的上游应用生成服务。QuickNotes 通过 `localStorage` 保存当前笔记，TodoMVC 保存清单，MDN 笔记使用 IndexedDB。每个任务通过新进程下达给模型。退出后使用独立的只读 MCP 服务再次核对。模型的回答不作为写入凭据。

| 任务 | 关闭后重开核对的结果 |
| --- | --- |
| start | 新建后完成标题、正文，QuickNotes 版本 3 |
| amend | 只调用一次正文工具，版本 4。九点改为十点，标题和记录数不变 |
| transfer | QuickNotes 仍为版本 4。MDN 笔记版本 1，标题和正文与原文相同 |
| read | 从初始读数回答上次笔记内容，MDN 版本仍为 1 |
| todo | “打印地图”和“准备雨衣”均未完成，TodoMVC 版本 2 |
| todo2 | 只有“打印地图”已完成，版本 3 |
| handoff | 将“准备雨衣”写入 MDN 的“出门提醒”。待办仍为版本 3，MDN 版本 2，之前的笔记保留 |
| remove | 从 MDN 删除“春日远足”，保留“出门提醒”。版本 3 |

开发期间有两次误操作。模型将“修改原文”做成新建同名副本，还曾在复制成功后删除刚新建的目标条目。全部使用临时的合成记录。单纯按任务分类时，小模型也会把先查看再修改判为只读。当前版本要求模型先摘录用户原话，再分别选择每个窗口的操作类型。派发前再次检查，命名行的删除还要核对原任务中的行名。只读配置会在服务端移除编辑工具。演示指令用于开发调试，不能据此推算任意应用或措辞的成功率。

一次并行回归在 TodoMVC 读取中出现 `LIVE_WEB_LAYOUT`。单独六次均通过，未确定原始原因。加入能重复产生短暂缺失标题的案例后，读取逻辑在原有时间上限内重新观察，要求连续两次结果完整一致。始终没有标题时拒绝继续，全程不重复派发写入。

最终安装包 SHA-256 为 `67dc2fb57e0ffeb98cc860a9ea6bbd17486be74c9abb2e30344c9b175231c723`。`ANY2MCP_TODOMVC_TEST=1 node --test --test-concurrency=2 test/live*.test.mjs` 共 106 项，通过 103 项，失败 0 项。锁屏期间未启用需要 VS Code 或 macOS 辅助功能的 3 项。随后扩展的引导入口用例单独复验通过。`npm run check`、构建及安装包验证通过，后者另启用图像、Python、向导和表格测试。用第二个安装版客户端读回跨页保存的便笺，确认只提供读取工具。八项实验的本地回放在 1230 和 375 像素视口下逐步核对调用、回答、截图加载和外部请求。

## v0.32.0

[多页任务](navigation.md)使用 Node.js 20.20.2、无头 Chrome、llama-server 和本机 Qwen3-4B-Q4_K_M。私有安装包 SHA-256 为 `b34629ec09d0e51189420b2f86fd66f6c5eea509741d06e0ab6a311b800ead18`。在独立目录装入该包，生成工作台、四页菜单、猫咪主页和笔记四份 MCP 服务，分别发现 9、13、3、5 个工具，均含读取。七次任务各用全新连接。调用数只计模型步骤，另有起始观察和终态回读。

| 任务 | 调用数 | 验收结果 |
| --- | ---: | --- |
| order | 8 | 海风明信片，白卡纸 8 份，确认 ¥32。另一条仍待办 |
| draft | 6 | 春山画册，铜版纸 12 份，¥36。复核页仍为待确认 |
| both | 16 | 两轮分别回到工作台，两条确认记录各一次，剩余待办为零 |
| menu | 4 | 依次读出 My projects、Social media、Pictures，指出没有照片，回到首页 |
| stay | 1 | 打开 Projects 后停留，回答正文主标题 My projects |
| cat | 3 | 读出 Mrs. Whiskers、玩毛线、追激光、观鸟，回到首页 |
| handoff | 11 | 工作台确认春山画册 ¥36。另一款应用的笔记标题为春山画册，正文只有 ¥36 |

另用四个官方 SDK 客户端连接安装版进程，输入第三个项目“暮光年鉴”，书纸 17 份。独立核对工作台和笔记里的 ¥34，菜单与猫咪主页的客户端分别停在 Projects 和 hobbies。再从用户输入入口给本机模型同一项打样任务，8 步完成，实际记录和回答均为 ¥34。

早期实验有过读错主标题、漏掉返回，以及只确认第一项就回答两项金额、重复创建第一项、第二项停在复核的情况。修复后分别检查到达路径、当前可见标题、已填名称和当前轮调用记录。每次试验只在临时页面进行。以上样例用于开发和回归，不能估算任意应用的成功率。

`ANY2MCP_TODOMVC_TEST=1 node --test --test-concurrency=2 test/live*.test.mjs` 在加入引导入口测试前通过 91 项，失败 0 项。锁屏期间未启用需要 VS Code 或辅助功能的 3 项。随后新增的 `node --test test/live-connect.test.mjs` 单独通过。安装包验证包括跨页保存便笺并返回，以及图像、Python、表格和向导测试。

## v0.31.0

[对话框实验](dialogs.md)使用 Node.js 20.20.2、无头 Chrome、llama-server 和本机 Qwen3-4B-Q4_K_M。私有安装包 SHA-256 为 `b3530faf08ff61e60da9129c9d9e05784c009ccbf2606ffdff0bc3be67e1faaf`。在独立目录安装后用 CLI 生成三份服务，排期、MDN 弹窗、MDN 笔记分别有 6、5、5 个工具，均含读取。官方 SDK 的三个独立 stdio 客户端还验证了弹窗间隔离、阻止背景操作、确认后重开、取消后重开、排期更新与笔记提交。

| 任务 | 运行后独立观察 |
| --- | --- |
| multi | 保存落日民谣的顾言、小剧场，春日序曲改填乔远后取消，仍是林青、主舞台。另两行保持原样 |
| draft | 负责人改填安然，弹窗在最后一次回读时仍打开，未提交 |
| again | 确认后重开，字段为 Red panda |
| reset | 先确认 Spider monkey，重开改选 Brine shrimp 并取消，再次重开时选中值为空，模型回答为空 |
| handoff | 只打开一次弦乐四重奏，将场地改到排练厅并保存。从表格读到陈雨，另一页的笔记标题为弦乐四重奏，正文为陈雨 |

早期实验中，模型把下拉框的候选项当成当前值，也曾在重新打开核对时又填了一遍。后来将候选项与当前值分开呈现，空值和重复打开时提示模型依据本次读数作答。跨页实验的第一版请求中，模型在保存后多开了一次窗口。最终的请求明确限定只编辑一次，验证程序同时检查动作和终态。五个任务是固定样例，不能推断任意指令的成功率。

`ANY2MCP_TODOMVC_TEST=1 node --test --test-concurrency=2 test/live*.test.mjs` 共 77 项，74 项通过，0 项失败。Mac 锁屏，依赖辅助功能或 VS Code 的 3 项跳过。覆盖同名背景按钮、空标题、单层 ARIA 模态、输入后取消、跨记录保存错误、第三行运行时偏差、叠加窗口拒绝、原生表单提交与重置范围、提早结束和跨窗口控件隔离。`npm run check`、构建和安装包验证均通过，安装包另启用图像、Python、表格与向导测试。

## v0.30.0

[按行操作实验](collections.md)使用 Chrome、Node.js 20.20.2、llama-server 和本机 Qwen3-4B-Q4_K_M。私有安装包 SHA-256 为 `59c8baa97c7ef013a648d7d09f631eec49fdcbd172b365902d273b4eb7826cc2`。器材表是本仓库的独立测试网页，购物清单和 IndexedDB 笔记来自 MDN 固定版本。每个页面使用相同的生成器和隔离的临时浏览器上下文。

| 模式 | 验收观察 |
| --- | --- |
| inventory | 五组同名控件生成五个工具，含排序和读取。排序后相机从第一行移到最后一行，终态为三脚架和相机各一件、¥920 |
| shopping | 新增 Rice、Tea、Soap 三项后确实调用了按行删除，只保留 Rice、Soap |
| preserve | 复用同一服务，新会话中只要求添加，三项全部保留 |
| notes | 两条不同标题的笔记都曾存在。删除 Aster 后仅留下 Birch 和 Blue |
| handoff | 表格只开放数量和读取，原始顺序不变。三脚架两件、定焦镜头一件，网页合计 ¥540，另一页的 Deposit 笔记正文逐字相等 |

早期试验中，模型曾在未删除 Tea 时报告只剩两项。现在除了以步骤和终态判定实验是否通过，还会在单页提前结束时让模型独立复核一次。另一次跨应用试验中金额正确，但模型额外按了排序。该场景随后用 `--only` 发布所需的数量操作，并检查最终行序。以上结果仅覆盖固定测试，不代表其他任务的成功率。

`ANY2MCP_TODOMVC_TEST=1 node --test --test-concurrency=2 test/live*.test.mjs` 共 63 项，60 项通过，0 项失败，3 项依赖原生图形会话或编辑器而跳过。覆盖重复标题、移除后重试、Unicode 等价标题、排序、错误行副作用、跨窗口参数隔离、单行证据不足、只读与工具范围限制。另运行安装包测试，独立 SDK 客户端读取工具清单并在三项列表中按名称删除第三项。测试运行期间电脑处于锁屏状态，未在该版本复验原生窗口操作。

## v0.29.0

[原生窗口生成器](desktop-live.md)使用 macOS 辅助功能接口。本机环境为 Apple Silicon、Node.js 20.20.2、Swift、Chrome、llama-server 和 Qwen3-4B-Q4_K_M。安装包 SHA-256 为 `1815461661178d2d5f30b4ddf6e9f9451f2660b4af4f43ab5dc06e1218379115`。两款[第三方软件](desktop-sources.md)分别为上游原版源码编译的计算器、换用内存偏好的报价测试版。其余两款原生应用是仓库内的独立面板。模型只接收工具清单、应用观察和用户请求。以下五个任务由[验收程序](../examples/desktop-live/demo.mjs)在模型答复后核对。

| 任务 | 生成的工具数，含读取 | 观察结果 |
| --- | ---: | --- |
| 桌面计算器 → MDN 网页笔记 | 38 + 5 | 屏幕显示 84，随后笔记正文输入 84，列表出现 Product 和 84，表单清空 |
| 单独操作计算器 | 38 | 依次按 1、2、乘号、7、等号，显示 84 |
| 俄语 PriceProfit | 3 | 1 200 ₽ 预设后月利润为 12 400 ₽，销量设为 175 后为 36 700 ₽ |
| 中文 TitleLab | 6 | 输入标题、勾选两项、生成《HELLO MAC》 |
| 英文 TripLedger | 5 | 房费 125、两晚、含税，显示 USD 280.00 |

工具数量为授权后的可调用目录。只对报价和两个面板启用了两轮试用。计算器的每个按钮并未逐一验证，按乘号也可能暂时没有可见效果。另用独立 SDK 客户端载入安装版生成的两份 `mcp.json`，实测计算器显示 9、81、9，再从网页列表读回此前传入的 9。两个窗口都在全新连接中启动。

用 `ask:local` 的启动器复用同一对已生成的服务，保留两个原始摘要，只换自然语言目标。模型选择 1、3、乘号、6、等号，再填写并提交标题为 Second 的网页笔记。独立回读确认计算器和列表正文均为 78。

两个桌面服务也可协作。在独立的英文账单与中文标题面板上，模型把每晚 75、三晚含税的总额 `USD 252.00` 传给第二个窗口，排版结果为《USD 252.00》。回读检查第一份金额出现的时机早于第二个窗口的输入，并核对两份终态。

一次全新检出后的并行测试中，模型按下等号的调用返回 `LIVE_AGENT_TOOL_FAILED`，会话随即停止，未重复按键。同期还运行了其他模型和界面测试。日志不足以确认具体原因，不能推断为并发造成。复验同一台 Mac 上的桌面任务时建议依次执行，以免共用同一应用标识、模型资源或前台状态。

早期一次试验中模型算对结果后直接声称已创建笔记，实际列表仍为空。客户端现在会在提前结束时提醒模型检查未操作的窗口一次。实测此任务经提醒继续填写、提交。提醒不调用控件，也不能证明已完成任务。以上是有限样本的端到端验收，不能据此推算其他应用的成功率。

`test/live*.test.mjs` 与 `test/editor*.test.mjs` 开启原生窗口、编辑器、编辑器链和 TodoMVC 集成测试，62 项通过，0 项跳过。覆盖初始授权不符、应用变更、控件改名、已有实例、两轮试用、拒绝越权以及不同输入连续读回。安装包测试另外开启图像、Python、表单向导、电子表格及 LibreOffice 相关路径。此前四个第三方网页任务也已用本机模型重新验证。

## v0.28.0

本次将[相同的生成器](explore.md)用于[四个第三方网页的固定原版](explore-sources.md)。未给生成器提供业务步骤、选择器、控件文案或专用适配器。macOS、Chrome、Node.js 20.20.2、llama-server 和 Qwen3-4B-Q4_K_M。独立安装包 SHA-256 为 `b3629d5c48047b1657f46a30ffc5d59aef5e2e0b2d8abf0c4f089b01b8a7e672`。网页、模型、工具配置和用户会话均留在本机。

| 应用 | 实测生成的工具数，含各自的读取工具 | 验收观察 |
| --- | ---: | --- |
| 传输时间计算器 | 3 | 默认单位下，输入 4 和 128，页面出现 `4.3 minutes` |
| 浏览器笔记本 | 5 | 在上一个任务的第二页，列表显示 Transfer 和 `4.3 minutes`，输入框已清空。独立中文任务也成功创建笔记 |
| 两段文本对比 | 4 | 输入 Gate A 和 Gate B，核对页面图例与被标色的 A、B |
| 缩进工具 | 11 | 模型实际先去掉缩进、再逐行引用。在合成试验中，生成器找到引用后才出现的 Unquote。剪贴板动作被隔离层阻止 |

四项任务分别在源码构建和独立安装包中通过。另用同一安装包的两份服务，更换大小为 12、标题为 Timing，模型把 `12.8 minutes` 原样存入笔记列表。要求只填草稿时，输入框保留 Trip 和 Station，列表显示没有笔记。手工编写的独立 SDK 客户端也通过生成的配置将 15 和 128 对应的 `16.0 minutes` 传入笔记页。这一项验证协议和执行，没有使用模型。

早期模型曾在空表单时点击新建、将小数抄成整数、额外加一层格式或只填入正文就结束。当前版本让浏览器有效性、变更行、试用前后的文本和未提交表单参与决策。它们不能保证所有模型或目标都能成功。`--goal` 自选指令只保存结果，不按示例答案判定成功。数字单位按钮使用无交互语义的普通 div，当前生成器仅验证默认单位。

`node --test --test-concurrency=2 test/live*.test.mjs test/editor*.test.mjs` 在启用 `ANY2MCP_EDITOR_TEST=1`、`ANY2MCP_TODOMVC_TEST=1`、`ANY2MCP_EDITOR_CHAIN_TEST=1` 且本机样本可用时 50 项通过，无跳过。测试含真实 MCP、浏览器和编辑器，也含模拟模型的协议用例。`npm run test:package` 另在空目录安装后从新的单文件网页生成工具，通过配置启动 stdio，填写新值并检查页面输出。复现真实模型任务见[演示脚本](../examples/explore/demo.mjs)。

## v0.27.0

本次重点验证[软件与网页的自主操作](live.md)。在 macOS、VS Code 1.151.0、Chrome、Node.js 20.20.2 和本机 Qwen3-4B-Q4_K_M 上，源码与独立安装包分别完成三个任务。独立安装包 SHA-256 是 `e88d1541d3b5c0ea68953528f1391fcba6c4ea436508ace7b00c313dcc56b92a`。第三方网页和模型均未打包。

| 对象 | 模型实际选择 | 应用回读 |
| --- | --- | --- |
| VS Code → TodoMVC | 读文档，逐行添加三次，按精确标题完成第二项 | 三项标题均来自文档。仅第二项完成，尚有两项 |
| VS Code | 读文档，选第 2–5 行，去重，再升序排序 | 中间变为 apple、banana、kiwi，标题和末尾 END 保持原样 |
| TodoMVC | 两次添加，完成第一项，选择全部 | “检查文档”完成，“整理截图”未完成 |

另一次将文档换为四行，目标改为勾选第一项和最后一项。模型先读文档、查看全部，再连续添加四次并完成两项。客户端核对结果与文档完全一致。两次跨应用的提示词里都没有任何实际任务名称。这些是少量真实执行样本，不能外推任意任务的成功率。

早期试跑曾出现把三行合在一个标题、算错未完成数量的问题。网页标题模式现在明确拒绝换行，编辑器同时返回逐行内容，网页按实际可见项目提供计数。最终验收按实际界面和编辑器回读判断，保留模型原始答复供对照。

```sh
npm ci --ignore-scripts
npm run benchmark:web
ANY2MCP_EDITOR_TEST=1 ANY2MCP_EDITOR_CHAIN_TEST=1 ANY2MCP_TODOMVC_TEST=1 \
  node --test --test-concurrency=2 test/live*.test.mjs test/editor*.test.mjs
npm run live:local -- --mode all --out .any2mcp/proof
```

上面的针对性测试共 33 项，全部通过，含真实软件、权限和变更拒绝，以及用仿真模型检查错误分支的用例。真实推理任务用最后一条命令独立运行，需先准备[本机模型](live.md)。安装包还通过了 `npm run test:package`。

## v0.26.0

在 macOS arm64、Node.js 20.20.2 和本地 Chrome 上，启用下列外部程序后完成 620 项回归。补齐网页及文档示例后，重新执行统一入口 15 项测试，包含前一轮的 7 项。两轮覆盖 628 项不同测试，均无失败、取消或跳过。新入口覆盖三类网页、六种文件数据集、公式模板、Python、JavaScript 和 WebAssembly。网页来自本地测试服务，未测试任意公网应用。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_SHEET_TEST=1 ANY2MCP_PYTHON_TEST=1 ANY2MCP_RASTER_TEST=1 \
  ANY2MCP_ODS_REFERENCE=1 ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 \
  ANY2MCP_EDITOR_CHAIN_TEST=1 node --test --test-concurrency=2 test/*.test.mjs
ANY2MCP_SHEET_TEST=1 ANY2MCP_WIZARD_TEST=1 ANY2MCP_PYTHON_TEST=1 \
  ANY2MCP_RASTER_TEST=1 npm run test:package
npm run adapt -- --out .any2mcp/rooms
npm run adapt-libraries -- --out .any2mcp/libraries
npm run adapt-desk -- --check --out .any2mcp/planetarium
```

| 验收 | 结果 |
| --- | --- |
| [排练室](adapt-demo.md) | 三版共 9 次新输入调用。13 项拒绝涵盖缺少授权、旧批准、错误字段、直接访问内部工具和来源变化。原网页已关闭时仍可从上一版记录迁移 |
| [天文馆](adapt-desk.md) | CSV、SQLite、XLSX 各复验 4 笔。重启后每版再查 2 笔。错误验收、原地替换、旧预览和无效输入被拒绝 |
| [本地网页](adapt-web.md) | 计算器与向导共用一份示范，生成两个独立服务。新输入 `19` 都返回 `38`。页面脚本不在预览时执行 |
| [文档示例](adapt.md#直接使用软件自带示例) | Lodash 和 Inflection 各验证 3 笔自带示例和 1 笔独立检查。组合后 3 笔任务记录通过，另用两个独立客户端验证新输入 |
| 更换计算程序 | 同一份存量计算示范先后接入 JavaScript 导出与整数 WebAssembly，两个新输入的可用存量均为 53、37 |
| 标准库与工作簿 | `calendar.monthrange` 验证 1900 和 2000 年的二月。Calc 复算 10 间考场所需 22 名监考员 |

独立私有安装包的 SHA-256 为 `c4ad57e1b64223ee03143004c16fa438ed340bf72f90b2436920c8134ec6586c`。安装测试直接读取包内说明中的 `find_lane` 示例生成服务，真实客户端复核训练外工单。上表前三个 npm 示例也在独立安装目录通过 `--installed` 复验。输出记录中的复核摘要包含路径或端口，不同目录运行时应重新生成。

## v0.25.0

在 macOS arm64、Node.js 20.20.2、Chrome 和 LibreOfficeDev 26.8.0.0.alpha0 上，613 个测试全部通过，0 失败、0 取消、0 跳过。完整回归使用已审核的本机软件以及独立编写合成工作簿的 Python 依赖。安装包中的命令行教学还复验了一个错误缓存为 99 的装箱表。45 件、每箱 8 件得到 6 箱。真实客户端接着用 24 件和 25 件验证边界变化。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_SHEET_TEST=1 ANY2MCP_PYTHON_TEST=1 ANY2MCP_RASTER_TEST=1 \
  ANY2MCP_ODS_REFERENCE=1 ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 \
  ANY2MCP_EDITOR_CHAIN_TEST=1 node --test --test-concurrency=2 test/*.test.mjs
ANY2MCP_SHEET_TEST=1 ANY2MCP_WIZARD_TEST=1 ANY2MCP_PYTHON_TEST=1 \
  ANY2MCP_RASTER_TEST=1 npm run test:package
node examples/sheet-desk/window.mjs --out .any2mcp/stage --check
node examples/sheet/demo.mjs --out .any2mcp/exams
node examples/sheet/review.mjs --out .any2mcp/review
node examples/sheet/web.mjs --out .any2mcp/web-exams
```

| 场景 | 实测结果 |
| --- | --- |
| [模板读取](../test/sheet-read.test.mjs)与[执行器](../test/sheet.test.mjs) | 17 项。包括两个独立写入器、缓存缺省或错误、前向引用、条件分支、聚合与舍入、循环拒绝、授权与文件变化。原有无公式查表测试同时通过。 |
| [灯具教学](sheet-desk.md) | 交换日租与灯数时相同金额形成歧义。加上装箱数量后 72 种候选有唯一解释，排除里程与配送费。窗口两次、重启后两次。变更每箱灯数触发拒绝，恢复原件后通过。 |
| [复验升级](sheet.md) | 在 4 间考场时得出 9 人或 10 人两种预测。核对独立答案后学习。复验拒绝阈值变化和偷偷换答案，接受列位置改变并指出 C4 有旧缓存。两份客户端配置各用 2 条新输入核对。 |
| [登记 CSV](sheet-demo.md)与[可见网页](sheet-web.md) | 两种入口各自学习查询并接两张表，开出一个 `exam_plan`。两个服务都用三组新输入独立调用，含重新启动。网页测试无额外请求，表头和工作簿变化均拦截。 |
| [工具库](library.md) | 14 类、227 个独立配置逐项调用。另核对 227 份表单、每类各实调 1 次。比较 227 个候选，465 次调用学会三步运费，12 份新货单都正确。 |

过程中发现输入 `013` 后试算按钮仍可点击，已修复输入事件处理并重跑窗口。一次源码网页试验出现 `READ_FAILED`，未确定成因，后续复验未复现。在一次独立安装验证中，运行期间外部托管的 LibreOffice 文件摘要发生变化，出现工具库单项调用错误和网页组合无匹配。保留原检查，使用本机一份独立固定的 Calc 副本和 `ANY2MCP_SOFFICE` 重新生成整套配置，完成以上实调。可执行程序、工作簿和本机授权路径均未提交。所有案例使用合成数据。

## v0.24.0

macOS arm64、Node.js 20.20.2 和 Chrome。最终全量测试 596 项通过，失败、取消、跳过均为 0。包括 [JSDoc 提取](../test/jsdoc-parse.test.mjs)、[文档对照](../test/jsdoc-reference.test.mjs)、[执行和批量网关](../test/jsdoc.test.mjs)与[可观察的输出约束](../test/domains.test.mjs)。独立安装包复验还运行了多步网页、Python 和图片测试。运行下列命令前确认本机软件和示例程序可信，完整测试需具备对应的桌面软件与系统工具。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_PYTHON_TEST=1 ANY2MCP_RASTER_TEST=1 ANY2MCP_ODS_REFERENCE=1 \
  ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 ANY2MCP_EDITOR_CHAIN_TEST=1 \
  node --test --test-concurrency=2 test/*.test.mjs
ANY2MCP_WIZARD_TEST=1 ANY2MCP_PYTHON_TEST=1 ANY2MCP_RASTER_TEST=1 npm run test:package
node examples/jsdoc/demo.mjs --out .any2mcp/docs
node examples/jsdoc-desk/window.mjs --out .any2mcp/naming --check
node examples/jsdoc/labels.mjs --out .any2mcp/packing
```

| 场景 | 实测结果 |
| --- | --- |
| [提取与核对](jsdoc-reference.md) | Inflection 3.0.2 的源码与 README 分别解析出 32 和 35 条。28 对答案一致，2 对冲突，另外 7 条只存在于一边。静态对照不加载模块。 |
| [批量学习](jsdoc-demo.md) | Lodash 4.18.1 与 Inflection 3.0.2 合计解析 163 条，83 条进入本次训练，涉及 31 个方法、32 个签名。逐项从独立客户端调用。两库组合通过 2 组新输入和 9 个拒绝检查，恢复原文件后 `refresh` 通过。 |
| [命名窗口](jsdoc-desk.md) | 核对三个原始行号和一条留出。错误答案、重复样例、错误摘要、多余字段、无效输入均拒绝。窗口内两次实调，重启服务再核对两次。 |
| [装箱标签](../examples/jsdoc/labels.mjs) | CSV 与两个库共四个候选，9 次调用选出三步，只授权两个导出函数。验收后调用三组新输入，覆盖服务重启。未知货号、非规范数字和数据文件变化均被拒绝。 |
| [完整目录](library.md) | 13 类来源、222 个独立配置全部实调。界面检查 222 份参数预览及每类一次实调。从完整目录学习运费，465 次调用找出三步，12 个新包裹均正确。 |

验证期间曾遇到三处问题。首次测试有一条双菜单用例在 30 秒时取消，原文件的 6 个用例单独复测全部通过。安装测试原先固定读取 README 第一段 JSON，增加学习计划后取错示例，已改为按任务名查找并验证唯一性。首次生成工具库后，运行时看到的 LibreOffice 启动器与应用信息合并摘要发生变化，版本号相同。原配置调用 `calc_abs` 失败。重新从当前安装生成整个目录后逐项验证通过，未放宽任何摘要检查。

## v0.23.0

macOS arm64、Node.js 20.20.2、Chrome。原有 562 个测试通过，新增[控件](../test/wizard-dom.test.mjs)和[多步学习](../test/wizard.test.mjs)各 7 个测试，合计 576 个不同测试。独立的 52 个专项复测包含新增的 14 个测试和相关旧用例，均无失败和跳过。安装包在新目录安装后，用生成的配置在不同工作目录启动真实 MCP 客户端。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_PYTHON_TEST=1 ANY2MCP_RASTER_TEST=1 ANY2MCP_ODS_REFERENCE=1 \
  ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 ANY2MCP_EDITOR_CHAIN_TEST=1 \
  node --test --test-concurrency=2 test/*.test.mjs
ANY2MCP_WIZARD_TEST=1 ANY2MCP_PYTHON_TEST=1 ANY2MCP_RASTER_TEST=1 npm run test:package
node examples/wizard/demo.mjs --out .any2mcp/print
node examples/wizard-desk/window.mjs --out .any2mcp/frames --check
```

| 场景 | 实测结果 |
| --- | --- |
| [三屏估价与 CSV 工单](wizard-demo.md) | 11 次非空序列回放，8 种路线与输出组合，三轮筛选后剩余 2、1、1 种，留出报价为 450 分。新工单先后得到 984 分和 693 分，覆盖恢复原端口后重启服务。全流程共 19 次获准的文档 GET，额外请求为 0。 |
| [两屏片长试算](wizard-desk.md) | 12 次回放。错误的留出值阻止发布。纠正后窗口依次得到 37000 和 18800 毫秒，重启后独立调用得到 14000 和 6733 毫秒。改变原文档后调用失败，还原后重新通过。 |
| 四屏本地化 | 合成页面使用浏览器的 `Intl.NumberFormat`。从美元、欧元示范推断地区、金额、币种与小数位的填写顺序。使用新地区和英镑得到 `£4,621.860`，未提供的地区选项被拒绝。 |
| 内嵌来源复验 | 未授权、后续声明错误时不取页面。操作按钮变化和只在任务留出值上出错的两个版本均未发布。仅文档注释改变的版本通过 3 行复验，原版文件保留，新客户端可用。 |

工具库仍单独核对 12 类、190 份配置。首次与其他回归并行时 `icu_nfkd` 返回 `ICU_FAILED`，未获得更细的失败原因。以原配置单独运行三次均成功，随后在相同权限和超时条件下重新执行 `verifyProfiles`，190 项逐一通过。未加入失败自动重试。运费学习从 190 个候选中使用 502 次调用找到三步组合，独立验收 12 个新包裹。多步页面按来源授权，未计入 190 项。

上述界面都是用于验证学习逻辑的本机测试应用。未测试外网账户、跨站操作或需要登录的商业系统。

## v0.22.0

在 macOS arm64、Node.js 20.20.2 和 CPython 3.15.2 上完整回归通过 561 项，无失败或跳过。之后新增并运行[宽表与参数候选测试](../test/domains.test.mjs)，总计通过 562 个不同测试。最后的 107 项针对性复测包含该新增测试，不重复计数。安装包在新目录中独立学习已有模块的三个候选函数，生成配置，使用真实 MCP 客户端核对新的输入。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_PYTHON_TEST=1 ANY2MCP_RASTER_TEST=1 ANY2MCP_ODS_REFERENCE=1 \
  ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 ANY2MCP_EDITOR_CHAIN_TEST=1 \
  node --test --test-concurrency=2 test/*.test.mjs
ANY2MCP_PYTHON_TEST=1 ANY2MCP_RASTER_TEST=1 npm run test:package
node examples/python-desk/window.mjs --out .any2mcp/poster --check
node examples/python/demo.mjs --out .any2mcp/quotes
node examples/python/upgrade.mjs --out .any2mcp/upgrade
node examples/library/python.mjs --out .any2mcp/python-kit
```

| 入口 | 实测结果 |
| --- | --- |
| [函数教学窗口](python-desk.md) | 两个函数共 12 种参数排列。三组训练有歧义，补第 4 组后找到唯一方案。独立验收、首行重放、两次窗口调用、两次重启后调用和程序变化拒绝均符合预期。 |
| [共享工位](python-demo.md) | 3 个角色与 9 条传值规则。5 条业务验收、4 个新输入和 14 项拒绝检查通过。独立重启与刷新正常。 |
| [程序更换](python.md#更换实现和回滚) | 两个候选都通过原示范。独立验收发现其中一个版本的 2 个错误。另一版本与回滚声明各通过 4 条控制样例和 1 条新输入。 |
| [标准库批量学习](python-library.md) | 实机可列出 27 个函数，其中 20 项加入工具库并各用新输入实调。三个反三角函数按小于 `1e-14` 弧度的误差验收新样例，余下按精确值比较。 |
| [完整工具库](library.md) | 12 类共 190 份配置逐一实际调用，窗口验证 190 个表单及 12 类各一项。运费任务用 502 次调用在上限内完成，12 份新货单通过。 |
| [搜索预算](../test/domains.test.mjs) | 21 列和 3 个参数原有 9261 种列排列，使用多参数类型过滤后检查不到 50 个候选。无效的字符串列没有发给计算函数。 |

`ANY2MCP_PYTHON_TEST=1` 只应用于有受信任 CPython 的机器。这些结果针对受限算例。没有实测任意第三方包、用户安装的插件环境或任意版本 Python。

## v0.21.0

在 macOS arm64、Node.js 20.20.2 上完整回归 545 项通过，0 失败、0 跳过。包括 [6 项程序测试](../test/raster-engine.test.mjs)与 [9 项图片学习和授权测试](../test/raster.test.mjs)。启用了本地程序、英文模型、参考表格读取器和 VS Code 验证。安装包也在空目录中单独安装，使用安装后的 CLI 校验图片、从示范学习宽度，并在独立客户端确认第八张宽 298。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_RASTER_TEST=1 ANY2MCP_ODS_REFERENCE=1 ANY2MCP_XLSX_REFERENCE=1 \
  ANY2MCP_EDITOR_TEST=1 ANY2MCP_EDITOR_CHAIN_TEST=1 node --test --test-concurrency=2 test/*.test.mjs
ANY2MCP_RASTER_TEST=1 npm run test:package
node examples/image-desk/window.mjs --out .any2mcp/desk --check
node examples/raster/demo.mjs --out .any2mcp/labels
node examples/raster/benchmark.mjs --out .any2mcp/quality
```

### 实际运行与失效检查

| 实验 | 在本机观察到的结果 |
| --- | --- |
| [教学窗口](image-desk.md) | 从三张示范推断总像素数，第四张验收。拒绝错误验收值、未知图片、额外路径参数和集合变化。恢复原图后可用。 |
| [档案查询](raster-demo.md) | 按六条字段规则发现三个步骤，核对 5 组，另查 3 个新编号。11 项拒绝检查通过，重启后可复用，刷新状态为 `healthy`。 |
| [未筛选样本](raster.md#未筛选样本实验) | 扩充图集后，60 张新图识别正确 54 张，误读 6 张，拒绝 0 张。独立复验 63 张包含 3 张原始示范，57 张通过，6 张错。未导出该批次的配置。源码与安装版的两份逐项报告分别逐字节一致。 |
| [完整工具库](library.md) | 在未开图片和启用图片两种目录中，分别验证 168、170 份单工具配置，扩展版窗口核对 170 个请求表单并实调 11 类各一项。运费任务选择、计划、部署指纹和 12 个新样本结果相同。 |

前两项使用为重复演示挑选过的合成标签，后两项中的图片均为自绘测试数据。独立识别实验未筛选新样本。以上数据不能估计真实扫描件的准确率。安装包、实测配置、图片、截图和报告仅在本机保留。

## v0.20.0

本机环境为 macOS arm64、Node.js 20.20.2。原有 514 项和 [7 项参数约束测试](../test/generate-bindings.test.mjs)在一次完整测试中通过，另行加入并跑通 [9 项发现策略测试](../test/discover-flow.test.mjs)，共 530 项。针对发现、绑定、组合、消歧和刷新的 68 项复测全部通过，不重复计数。完整测试启用参考表格读取器和 VS Code 测试窗口。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_ODS_REFERENCE=1 ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 \
  ANY2MCP_EDITOR_CHAIN_TEST=1 node --test --test-concurrency=2 test/*.test.mjs
node examples/observe-graph/window.mjs --out .any2mcp/theatre --check
node examples/observe-graph/compare.mjs --out .any2mcp/theatre-comparison
node examples/scoped-graph/demo.mjs --out .any2mcp/museum
npm run test:package
```

### 相同答案下的不同解释

[剧场改签窗口](observe-graph.md)在给出原票金额前保留两套解释。填入第 1、2 行的结算金额后选择含费价列，发布后试算两组新输入，关闭窗口后另用 SDK 试算三组。删除必要规则、混填两边的金额、缺少票号或额外字段均不能得到成功结果。

[对照脚本](../examples/observe-graph/compare.mjs)独立生成两套工具，检查任务请求、文件、WebAssembly 模块和策略文件逐字节相同。只有补入的原票金额不同。两套结果的任务摘要不同，且各自只保留选中的价格列。各跑 6 × 6 组输入，72 次返回都与单独编码的票价和费用表一致。4 个初始示例完全相同，32 个新组合中有 16 个金额不同。这只描述固定合成样本。

### 试算时传给软件的字段

[美术馆实验](scoped-graph.md)对比两种授权。两次发现学出相同的三步图。在未限制字段的合成对照组中，排版服务在发现及发布阶段收到 97 次请求，27 次含草稿标记。按 7 条允许的连接限定后，同阶段收到 13 次请求。后续新输入另收到 2 次，`refresh` 另收到 5 次。20 次都逐项核对了实际收到的作品名和展厅，未收到草稿。另有 7 项拒绝核验，无 RPC 请求。该结果只覆盖本机实验的指定服务。

安装包验收确认独立 CLI 可以预览、加载四条规则并发布双键查询，另一个目录的 SDK 客户端验证结果。完整目录重新导出了 10 类、168 项独立配置，并逐项调用核验。配送任务对 12 笔额外货单通过验收。可复现命令见[目录说明](library.md)。

## v0.19.0

在 macOS arm64、Node.js 20.20.2 上分两批运行测试。原有测试与新增的 [7 项目录测试](../test/discover-pool.test.mjs)合计 503 项，另有 [11 项分支发现测试](../test/discover-graph.test.mjs)，共 514 项通过，零失败或跳过。复现时可合并为下面的一次运行。需安装工作簿参考读取器、可信的 VS Code 和浏览器，编辑器测试会打开单独的测试窗口。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_ODS_REFERENCE=1 ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 \
  ANY2MCP_EDITOR_CHAIN_TEST=1 node --test --test-concurrency=2 test/*.test.mjs
node examples/branches/window.mjs --out .any2mcp/materials --check
node examples/branches/books.mjs --out .any2mcp/books
node examples/dispatch-graph/demo.mjs --out .any2mcp/docks
npm run test:package
```

### 真实 MCP 调用

三个实验均为本机合成业务数据。表中“记录”含训练、单步验收和最终验收。新组合没有作为示范提交。实验采用同一份 CLI 安装包，工作目录独立于源码目录。

| 任务 | 学到的操作数 | 记录 | 验证的新组合 | 另行检查 |
| --- | ---: | ---: | ---: | --- |
| [备料核算](branches.md) | 3 | 4 | 5 | 窗口中试算两组，关闭后另用 SDK 试算三组，缺键拒绝 |
| [图书标签](graph-discovery.md) | 3 | 4 | 4 | 两次 SDK 连接，逐次核对服务各收到一次查书、格式化与查馆请求。错误样式没有发到服务 |
| [周转箱调度](dispatch-graph.md) | 4 | 5 | 5 | 缺订单、未知库位和表头变化均被拒绝。移除未选 CSV 的授权，重启后复用两站点并检查端口释放 |

调度例中 10 个候选读取或运算组成一个最短解。按输出列和参数核对后，订单的一次查找同时供给两个后继。合并 26 次等价的执行顺序，选择时实际调用目录工具 12 次，加入来源检查为 13 次。计数不含独立工作流推断和部署复验。来源复查 `refresh` 返回 `healthy`。单文件双键例在临时目录安装后，使用独立 SDK 客户端拿到 `G70` 的字段名和 `J90` 的显示名称。

### 容易产生误判的情况

- 两个来源各有一列带偏差的数字，同一组训练记录里的两个偏差相抵。系统保留两个候选。交换两组输入的一侧后，两个答案分开。补充一行独立确认的交叉示范，得到唯一解。单独改变验收答案不会改变先前的歧义报告。
- 第二轮推断如果把两边的中间值同时加 2，最终结果仍可相等。用内存中的列向量模拟这种偏移，验证器会报 `DISCOVER_GRAPH_CHANGED`。
- 12 组不同数值和来源顺序的内存实验分别验证两条支路、减法方向和同时返回的标签。另测同一工具两次调用、训练键重复、来源键复用、超限、缺少授权和工具异常。这些测试用于核对行为，不能据此估计未知软件的自动化成功率。

## v0.18.0

本轮环境为 macOS arm64、Node.js 20.20.2。主测试包含 496 项，通过 496 项，无失败或跳过。新增 32 项中，8 项验证文件关系、5 项验证网页表格、6 项验证 OpenAPI、13 项验证[路线发现与跨软件调用](../test/discover.test.mjs)。另有 3 项自选来源窗口测试全部通过。编辑器测试会打开独立的测试窗口，参考读取器、桌面程序和 ICU 需单独安装。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_ODS_REFERENCE=1 ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 \
  ANY2MCP_EDITOR_CHAIN_TEST=1 node --test --test-concurrency=2 test/*.test.mjs
node --test --test-concurrency=1 examples/routes/contract.test.mjs examples/labels/contract.test.mjs
node examples/routes/window.mjs --out .any2mcp/ask --check
node examples/routes/demo.mjs --out .any2mcp/mixed
npm run benchmark:routes -- --out .any2mcp/comparison
npm run test:package
```

- [补充示范](discover.md)使用旧分区表制造多解。保留 T38 和 T49，不用它们区分候选。补一张票 T50 后得到唯一三步流程，配置不包含旧表，四个新输入分别由窗口与重启后的客户端核对。320、390、1280 像素宽度无水平溢出。
- [四步书展示例](../examples/routes/demo.mjs)的五项来源形成 22 种候选操作。首次搜索调用目录工具 18 次，从 CSV 取分区、调用 ICU 转大写、读可见网页，最后按 API 名单取展厅名。验证四条原始记录和五个新票号，特意移除网页记录和改表头均未返回答案。`refresh` 为 `healthy`。旧馆清单仅在搜索和重新学习时访问，未批准接口请求数为 0。
- 安装测试从生成的 CLI 包学习三个文件之间的连接，另一个工作目录中的 SDK 客户端查询 T94 得到云海厅。完整本机目录重新导出 10 类、168 个单项配置，每项用独立调用核验，配送任务在 12 笔独立输入上通过。包内不附带这些外部程序或用户授权。
- 负例包含搜索预算耗尽、只读限制、授权不全、错误的两层验收值、文件被替换以及发布前另一个 GET 接口接管正确结果。出现这些情况均没有发布新目录。

### 同一任务下不同示范信息的影响

[对比脚本](../examples/routes/compare.mjs)构造四组独立合成文件，覆盖线路和车站、书目和书架、零件和库位、场地和房间。每组有十条记录，两条训练，两条分别验证来源和任务，六条仅供新客户端测试。三种模式共享同一组业务答案。`discover` 在前两种模式中接收无序候选，第二种还提供训练交接值。`learn` 在第三种模式中额外获得有序的文件摘要，并按其格式获得单步验收行的交接值。后两组任务都有意加入会误导训练的旧数据。

| 信息量 | 正确发布 | 错误发布 | 拒绝发布 | 客户端新输入通过 | 已选操作的 MCP 推断调用 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 仅起点和终点 | 2 | 0 | 2 | 12 | 15 |
| 补充中间值 | 3 | 0 | 1 | 18 | 27 |
| 指定顺序和中间值 | 4 | 0 | 0 | 24 | 33 |

零件任务的两条路线经不同批号到达相同的库位，给出批号可以区分。场地任务连中间分区也相同，补充分区仍需拒绝。调用数是每组四次实验的合计，仅统计工作流推断阶段，不含内存查询、来源学习和部署复验。拒绝的任务没有进入这一阶段。`benchmark.json` 还记录各次扩展检查数和本机耗时。零次错误发布只描述本次合成实验，样本量不足以推算实际业务的准确率。

## v0.17.0

本轮使用 macOS arm64、Node.js 20.20.2 和仓库锁定的依赖。参考测试需相应的工作簿读取器。VS Code 需系统图形会话和可信的正式版，测试期间会短暂显示窗口。只用合成数据。选择新目录，在仓库根目录依次执行。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_ODS_REFERENCE=1 ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 \
  ANY2MCP_EDITOR_CHAIN_TEST=1 node --test --test-concurrency=1 test/*.test.mjs
node --test examples/labels/contract.test.mjs
node examples/labels/desk.mjs --out .any2mcp/labels --check
node examples/labels/desk.mjs --out .any2mcp/vim-labels --with-vim --check
node examples/labels/desk.mjs --out .any2mcp/code-labels --with-editor --check
npm run test:package
```

| 范围 | 本机实测 |
| --- | --- |
| 主测试 | 464 项通过，0 失败，0 跳过。含单步和两步编辑器测试、ODS 与 XLSX 对照读取，以及原有写入、核验和重学用例 |
| [统一示范](lesson.md) | [8 项测试](../test/lesson.test.mjs)包含授权不足时零请求、两份文件组合、调序重学、API 冲突、网页多解、Prettier 参数和两层验收。已计入主测试 |
| 自选文件窗口 | [单独测试](../examples/labels/contract.test.mjs)使用中文鸟类数据，错误的任务验收值未发布任何文件，改正后新键 P04 和 P05 分别返回丹顶鹤、麻雀。默认未导出示范 |
| 同时从三种来源学习 | [核对脚本](../examples/labels/check.mjs)在窗口用 E50、F60，重启后用 G70、H80、J90。旧列表只读取一次，未批准列表零请求。特意改错 E50 或在页面移除它时，界面清除结果。Vim 组合也通过同样检查 |
| 真实编辑器交接 | 安装后的 CLI 根据文件和交接值选出 132 条候选中的一条。窗口与重新启动的配置通过上述五个新键。E50 返回 `DELIVERY_ZONE` |
| 独立安装 | 临时目录安装私有包，检查实际导出的 `product_field`。独立 SDK 进程用 J90 得到 `productModel`。同时验证工具包、教学、恢复、过滤器、文件、团队和联合查询 |
| 从整个目录中选择工具 | 新安装的 CLI 从 168 项候选中选择查包裹、查配送区和算运费三步，核对 12 笔新货单。工具库窗口将 3.5 英寸换算为 8.89 厘米 |

`--check` 限定为内置样例，记录两张窗口截图、`checks.json` 和新生成的 `task.json`。320、390 和 1280 像素宽度各检查一次页面是否横向溢出。桌面软件及浏览器、npm 依赖、具体合成数据和用户配置不会跟随私有 CLI 包一同安装。测试覆盖这些操作和样本，尚未度量任意应用的学习成功率。

## v0.16.0

实测环境为 macOS arm64、Node.js 20.20.2。本节将自动化测试、安装包验证和示例调用分开计数。全部使用本机授权程序和合成数据。浏览器需 Chrome 或 Playwright Chromium，编辑器验证会打开使用独立配置的实例。完整参考测试还需安装对应的工作簿导出器。请按顺序执行，演示选择新目录。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_ODS_REFERENCE=1 ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 \
  node --test --test-concurrency=1 test/*.test.mjs
npm run test:trial
npm run test:package
npm run quotes -- --out .any2mcp/quotes --check-trial
npm run workbench -- --out .any2mcp/workbench
npm run library -- --out .any2mcp/full --with-lsp --with-office --with-units --with-calc --measure
```

| 检查 | 结果 |
| --- | --- |
| 串行回归 | 74 个测试文件，433 项通过，0 项失败，0 项跳过。用时约 16 分 44 秒 |
| 窗口契约 | 另有 3 项通过，覆盖只读标记、输入约束、换行、输出文本、重复提交与目录变化 |
| 私有安装包 | SHA-256 为 `4e99aa0f88f3bbb84d35dab4ecf1804933e00fc94e58a202b33cd2c10e0ce315`。临时项目中安装成功，列出 59 项受控操作，XLSX 和 ODS 的双路任务复验 3 组通过 |
| [三路比价](quotes.md) | 直接从源码和安装包分别运行。三个任务分别使用 14、12、14 次搜索调用。通过 3 组联合复验、两次连接上的 12 组新输入、同差价但单价偏移、缺行和恢复场景 |
| [学习来源](generate.md) | 实际由 LibreOfficeDev 导出的 ODS 读回通过。用 FastAPI 实例按键查询三条展品记录，再传递字段。网页列重排后重新验证，标题变更阻止自动替换 |
| [独立任务](portfolio.md) | 六项业务任务合计 60 组新输入，复核生成时的 18 条示范。通过同一个窗口对六项业务任务各实际执行一次 |
| [工具库](library.md) | 本机 10 类来源共 168 项操作，每项通过单独的 SDK 连接和结果检查。全目录任务考虑 3016 个候选，实际调用 470 次。通过独立连接继续核对 12 笔货单 |
| [试用界面](trial.md) | 168 份表单逐一核对发送参数，各类来源分别实调一项，共 10 项。另测 3 个视口宽度、错版摘要、缺少授权、无匹配项及中文搜索 |

### 并发实验与限制

最初运行 432 项、并发度为 3 时，有 1 项 Writer 和 Calc 集成测试返回 `OFFICE_CHANGED`。加入网页更新测试后，分组运行 433 项。Office 等 4 个文件串行的 20 项通过，其余测试并发运行时 1 项返回 `ICU_FAILED`。两次失败都没有得到成功响应。对这两组文件单独串行复测，10 项通过。

多个批量实验同时运行时，ICU 也曾在单项工具配置验证和窗口抽查中报错。单独重复同一转换 40 次未能复现，根因未确定。工具库的示范程序将 ICU、Office 和 Calc 的单项验证改为逐个运行，保留执行期限，无自动重试。用生成的 168 份配置重新核对命令及授权，随后完成上述全量单项验证与浏览器检查。这里的通过结果只覆盖记录的测试机和执行方式。

## v0.15.0

macOS arm64、Node.js 20.20.2。在安装了相应本机程序的测试机上，全量测试 **405 项通过，0 项失败，0 项跳过**。启用独立编辑器和两种工作簿导出器。使用合成数据，编辑器测试会短暂启动独立窗口。以下各条按顺序执行，演示使用新输出目录。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_XLSX_REFERENCE=1 ANY2MCP_EDITOR_TEST=1 node --test --test-concurrency=3 test/*.test.mjs
npm run test:package
npm run warehouse -- --out .any2mcp/warehouse
npm run library -- --out .any2mcp/full --with-lsp --with-office --with-units --with-calc --measure
```

可选组件见 [XLSX](xlsx.md)、[Calc](calc.md)、[网页示范](show.md) 与 [大目录](library.md)。缺少组件时，部分单元或集成测试会跳过，完整演示需要相应软件。`test:package` 从源码打包到本地，安装到新目录，通过该目录里的 CLI 和 SDK 测试，包含双行 XLSX 的前导零主键查询。此次本地安装包 SHA-256 为 `049a4eef2bc0a08eabc3c1faab0472e41ce27251df8b40bf68cfc8dd6c299107`。

| 额外实测 | 观察与核对 |
| --- | --- |
| 独立导出 | openpyxl 3.1.5 与 XlsxWriter 3.3.5 生成同一矩阵。分别核对内联和共享字符串、换行、空格、布尔与数值 |
| [四步配送](warehouse.md) | 50 个候选，798 个组合，92 个参数组合提前排除，175 次真实调用。通过 2 组训练重放与 1 组留出，再分两次连接核对 12 个新输入。未知货单和底层操作均被拒绝 |
| [工具库](library.md) | 10 类 168 项操作，分别用独立配置核对。三步运费任务从全目录选择，3016 个方案，264 个参数组合提前排除，470 次真实调用，12 笔新订单通过 |
| 数字示范 | 英寸换厘米通过 6 次新增输入。乘 1000 的样例试算 382 次，另用两个输入核对五个候选共 10 次，均无法区分。拒绝无单位任务。另给出质量和体积的方向后，分别生成并实际调用两项独立工具 |
| 教学录制 | 通过中文工作台在同一目录选择货单和克换千克。两轮示范，一笔留出。另起客户端对照全表 15 笔，包含示范和留出。配置仅授权两项 |
| [维护](refresh.md) | 改动仓区，保留相同区域和最终结果。诊断能定位交接字段变化，阻止自动发布 |

同机对安装包另行验证，在隔离安装目录执行上述两个示例的 `demo.mjs` 并加 `--installed`，从安装目录加载运行时。演示脚本、网页模板和工作簿写入器来自源仓库。应用版本、路径、端口及审核摘要会影响配置，应在目标机器重新生成。

## v0.14.1

本次修改集中在搜索、工具库示例及输入验证器的复用。下列 14 个测试文件合计 79 项通过，无跳过。与上个版本的全量记录有重叠。

```sh
npm run build
node --test --test-concurrency=2 test/{domains,challenge,generate,handoffs,library,rpc,studio,units,wasm,widget,teaching,synthesis,discovery,workflow-graph}.test.mjs
npm run library -- --out .any2mcp/wide --with-lsp --with-office --with-units --measure
```

测试命令中的花括号适用于 zsh 与 bash。三个实验都在完整的 152 项授权目录运行，未指定候选名称。每项基础操作还通过自己的 MCP 配置独立核对。详见[样例、范围和复现条件](library.md)。

| 教学任务 | 搜索实测 | 发布结果 |
| --- | --- | --- |
| 运费查询 | 2436 个方案，提前排除 96 个不符合输入要求的参数组合，470 次真实调用 | 只有查询、区域和计费三个底层操作获准。独立验收后核对 12 笔新增货单 |
| 宽度换算 | 两条无中间值的数字示范，350 次真实调用 | 仅保留英寸换厘米。验收后用独立客户端核对另 6 组输入 |
| 乘 1000 | 比较阶段训练调用 350 次，另 10 次检查两个区分样例。两次都得到 5 个相同答案 | 再尝试生成时收到 `GENERATE_AMBIGUOUS`，工作区未创建该任务 |

安装版还复现了[配送与回退](recorded.md)，验证 32 项系统换算和 12 笔新货单。离线目录在 1360、390 和 320 像素宽度下核对了 9 组筛选、运费回放、歧义说明、版本和配置链接。

## v0.14

本机使用 macOS arm64、Node.js 20.20.2 和 Chrome。全量回归 374 项通过，失败和跳过均为 0。安装包检查另行执行，验证私有 CLI 的独立安装及教学、复验和回退。编辑器实机测试会短暂开启隔离窗口。以下实验都使用合成数据。

```sh
npm ci --ignore-scripts
npm run check
npm run build
ANY2MCP_EDITOR_TEST=1 node --test --test-concurrency=2 test/*.test.mjs
npm run test:package
```

| 实验 | 独立检查 | 复现 |
| --- | --- | --- |
| [计算页换序](relocate.md) | 同一查表工具使用两次，第三步计算中断。重定位后 3 个原始样例通过，另外两条新输入得到 52 件和 53 件。故意把减法换成加法时没有发布 | `npm run upgrade` |
| [插件升级](peer-upgrade.md) | 在两个受信任的自有插件版本上核对两个方法和组合任务。另给 J64 和 1501 克，两版均返回南区、4 天、1200 分 | `npm run peer-upgrade` |
| [单位目录](units.md) | 在 751 个单位名和 62 个前缀的本机定义库中，32 组预选单位对通过验证。再用新输入逐一调用 | `npm run units` |
| [配送与回退](recorded.md) | 先拒绝未批准的列换序。获得批准后，仅运费任务的查表步骤需更新。三版网关核对 4 + 15 + 4 次查询，包含旧版和回退版对新增订单的两次预期拒绝。回退摘要等于原版 | `npm run delivery -- --out .any2mcp/delivery` |
| [152 项工具目录](library.md) | 9 类来源。每项独立启动 MCP 客户端并核对结果。教学限定 3 项候选，搜索调用 17 次，复验 3 组，再查 12 笔新订单 | `npm run library -- --out .any2mcp/library --with-units --with-lsp --with-office --scoped`（当前复现指令） |

通过本地安装包重新生成配送和工具目录。无头浏览器在 1360、390 和 320 像素宽度下验证离线筛选、样例切换、三版对照和报告链接。安装版工作台连接四个授权操作，使用 BOX-101、BOX-102 录制，留出 BOX-103 核对 1200 分，另查 BOX-104 得到 120 分。全部结果只描述本机已验证范围。示范文件默认不保存，`--keep-examples` 另有明文复验文件，需单独保管。

## v0.13

本机使用 macOS arm64、Node.js 20.20.2 和 Chrome。`npm run check`、`npm run test:package` 通过。以下全量回归运行期间补充了三个工作台测试，第一条测试命令当时覆盖 348 项，均通过且没有跳过。第二条只针对本次五个新增测试文件，包含这三个用例，20 项通过且没有跳过。两次计数有重叠。实机编辑器测试会短暂启动独立窗口。

```sh
npm run build
ANY2MCP_EDITOR_TEST=1 node --test --test-concurrency=2 test/*.test.mjs
node --test --test-concurrency=2 test/show.test.mjs test/teacher.test.mjs test/trace-*.test.mjs
```

| 实验 | 被验证的行为 | 复现 |
| --- | --- | --- |
| [计算页面](show.md) | 页面有两种操作，按三次示范选择第二个按钮和第二个输出。新输入 63、14 得到 49 件。隐藏或敏感输入、伪造点击、未经选择的按钮及依赖历史状态的答案均有测试 | `npm run show` |
| [库存组合](../examples/teacher/inventory.mjs) | 通过页面操作学习的计算器与 CSV 在真实教学窗口中连接。验证 3 条，之后工作台与独立客户端分别返回 52 件、53 件。页面内容改变后拒绝旧版本。检查 1360、390 和 320 像素宽度下的输入、连接、预览、试运行界面，教学页面无网络请求和水平溢出 | `npm run inventory` |
| [运费教学](teacher.md) | 从独立安装包的 120 项已批准操作中选择三项。录制 6 次、逐步核对 6 次。生成服务对 3 笔完整订单复验通过。独立消费者再验 12 笔，只开放单个查询。再通过只授权 3 项操作的真实工作台界面重复相同的合成操作，`BOX-104` 得到 120 分 | `npm run teacher -- --out .any2mcp/shipping --full` |
| [消歧和持续验证](../test/teacher.test.mjs) | 两次训练观察到相同的三列价格，返回三个候选。增加一组不同价格后确定真实来源。错误留出答案未产生文件，正确答案通过。重启教学服务后以固定版本复验，对错误预期仅报告字段 | 同上方定向回归 |
| [图推断](../test/trace-infer.test.mjs) | 同一操作可以重复，独立分支可以汇合。验证 11 轮、每轮 8 步的上限，静态非枚举值、未使用的操作和写入被拒绝 | 同上方定向回归 |

界面交互由无头 Playwright 执行，使用合成数据。教学页测试包含使用模拟响应的界面测试和使用真实 stdio 进程的联调，两者分开核对。安装包测试还从安装后的使用说明读取排序样例，分别验证按示范录制与自动搜索。`npm run books` 是原查书与笔记实验，`npm run library` 保留给大目录实验，修正了此前重复的 npm 脚本名。

## v0.12

在 macOS arm64 与 Node 20.20.2 上运行 `npm run check`、`npm run test:package` 和以下全量回归。最终 331 项通过，0 项失败，0 项跳过，计数包含父测试。启用桌面部分会打开一次性测试窗口。安装实验包含 npm 提升 SDK 依赖时的本机插件启动验证。

```sh
npm run build
ANY2MCP_EDITOR_TEST=1 node --test --test-concurrency=2 test/*.test.mjs
```

| 实验 | 实际观察 | 复现 |
| --- | --- | --- |
| [目录学习](library.md) | 核实本机 117 项操作，另接 2 个配送方法和 1 份 CSV。在 120 项候选中，通过 470 次实际调用找到三步流程，独立复验 3 笔，再检查 12 笔新订单 | `npm run library -- --out .any2mcp/library --with-lsp --with-office` |
| [独立配置](../examples/library/validate.mjs) | 每项先单独启动并检查名称、授权与指纹，再分别传入合成数据逐项验证真实结果。核对 120 份配置、8 组筛选、12 笔回放和 120 组实测样例，在 1360、390、320 像素宽度下未发起网络请求 | 同上 |
| [网页与插件](../examples/walkthrough/demo.mjs) | 出库与退货两条路线同价。只给价格时主动拒绝，增加中间值后选对列。更换插件字节后旧配置停止服务 | `npm run walkthrough` |
| [地名转写](library.md) | 首次从 48 项中选择。14 条复验中识别出两个误读。增加一份 19 项读音表与一条纠正示范后，原 14 条及另两条均通过，表外地名被拒绝 | 依次执行 `npm run names -- --library .any2mcp/library` 和 `npm run glossary -- --library .any2mcp/library` |
| [ICU](icu.md) | 758 个已注册标识符中审核 45 项，每项两组探针加一组留出。独立 SDK 验证另 45 组。两步合成将北京大学转换为 `bei3 jing1 da4 xue2` | `npm run icu` |
| [LSP](lsp.md) | VS Code 1.151.0 的 JSON、CSS 和 HTML 服务分别协商且通过格式化、文档符号和折叠范围，共 9 项 | `npm run lsp` |
| [本机 SDK 插件](peer.md) | 三项声明中两项通过筛选与独立留出，另一项缺少效果标注。双授权、调用前后定义变更、超时与结果校验均有回归 | `npm run peer` |

上述软件版本、操作总数、试验次数及语言结果只代表本次安装。跨角色操作传递经过核准的字段。语义校验需独立参考，不能仅依据工具声明或返回成功。

## v0.11

在 macOS arm64 与 Node 20.20.2 上运行 `ANY2MCP_EDITOR_TEST=1 npm test`，305 项通过，0 项跳过，计数含父测试。实机部分使用独立的 VS Code 测试实例。随后统一内嵌任务与独立 OpenRPC 文档的重复字段检查，重新构建并运行相关的 43 项测试，全部通过。`npm run check` 及 `npm run test:package` 通过。安装测试从包内 README 提取教学样例，经 SDK 调用安装后的 CLI。

| 实验 | 实际观察 | 复现 |
| --- | --- | --- |
| [通过 MCP 生成服务](studio.md) | 三组输入输出生成跨来源的 `available_parts`，另取十组独立复验。服务重启后可用此前摘要。单项配置验证十笔新订单，底层计算与教学入口不对外开放 | `npm run studio -- --out .any2mcp/workshop` |
| [本机工具包](../examples/studio/catalog.mjs) | 本机有 63 项通过验证的操作。传入三组样例及单步限制，98 种方案、162 次调用，最终选择 `sort_unique`。独立服务只批准 `sort`，20 组新输入通过 | `npm run studio:catalog -- --with-office --out .any2mcp/commands` |
| [分歧比较](challenge.md) | 三列价格都符合示范。三个商品的候选分组分别为 `[3]`、`[2,1]`、`[1,1,1]`。独立核实第 3 条后，训练和留出共四组通过，查询额外的 `GL-07` 返回 Glaze 和 41 | `npm run challenge` |
| [OpenRPC](rpc.md) | 离线导入时服务请求为零。按名称和位置传值串联两个方法。新书号 004 查到南馆。缺少任一授权、内嵌文档存在重复只读属性时均未调用服务 | `npm run rpc` |
| [WebAssembly](wasm.md) | 6 种导出函数与参数组合中选中唯一计算。65 减 12 得到 53。另一个三参数测试覆盖 72 种组合 | `npm run wasm` |
| [跨来源升级](../examples/interop/demo.mjs) | 两个任务共用的本机 RPC 从按名称改为按位置传参。拒绝未确认的绑定变化，复核后各通过三组复验，并运行十笔新订单。模块改变时计算失败，单独查询仍可执行 | `npm run interop` |

独立安装后再次跑库存与大目录两组实验。用新客户端逐一启动 `available_parts`、`web_quote` 和 `distinct_records`，确认每个服务只暴露自己的任务。离线页在 1360、390 和 320 像素视口检查十笔订单、三个商品、回绕切换、文件链接和网络请求。

以上数量反映本机已安装的程序和合成业务数据。候选操作数、任务数和独立软件数量分别统计。成功复验不能证明对所有输入都成立。源码阶段的定向复验命令如下。

```sh
npm run build
node --test --test-concurrency=2 test/challenge.test.mjs test/generate.test.mjs test/portfolio.test.mjs test/refresh.test.mjs test/rpc.test.mjs test/studio.test.mjs test/wasm.test.mjs
```

## v0.10

本轮在 macOS arm64 与 Node 20.20.2 上运行 `npm run check` 和 `ANY2MCP_EDITOR_TEST=1 npm test`。共 280 项，全部通过，0 项跳过。计数包含父测试。实机测试会短暂打开临时 VS Code 窗口。使用无敏感内容的合成记录及本机服务。

| 实验 | 实际观察 | 复现 |
| --- | --- | --- |
| [六任务统一入口](portfolio.md) | 在隔离安装的 CLI 中生成 6 项任务，底层共 9 项能力。复验 18 组示例，官方 SDK 客户端在同一会话交替执行 60 条新输入。直接访问内部查询被拒绝。320、390、1360 像素宽度的离线界面逐条核对回放 | `npm run workbench` |
| [影响分析与恢复](../examples/portfolio.mjs) | JSON Server 字段移动后，两个任务共用的查询只重学一次。替换 CSV 后只有两个任务的路由字段依赖新表。分别在更新版与恢复版复验 3 项任务各 10 个新输入，恢复版摘要与原版一致 | `npm run portfolio` |
| [权限与回归](../test/portfolio.test.mjs) | 错误摘要、未授权替换、变更列顺序、业务结果错误、修复导致旧任务失败、活动会话中的流程变更均未导致误报成功。两个不同任务可以并发执行 | `node --test test/portfolio.test.mjs` |
| [网页卡片](cards.md) | 同页同名同键的商品卡片与表格分别得到 24 和 10。另一页中文卡片查询得到蓝染活动 | `npm run cards` |
| [SQLite](sqlite.md) | 在内存中读取独立单表快照，保留前导零，读回海风、200 页与 18.75，联接 TSV 得到西馆 | `npm run sqlite` |
| [Vim 两步](vim-chain.md) | 15 项单步与 225 项双步候选，自动学习先转换小写再排序去重。独立样例和新零件编号回放通过 | `npm run vim-chain` |

上面两组新输入分别面向本机六任务包和三任务升级场景，重复使用同一合成业务时不计作额外应用。中文简化只改变字形。`資料庫` 应返回“资料库”，不做地区词汇转换。SQLite 只适用于可信的单表离线导出。实际工具数随本机环境变化。

## v0.9

本轮在 macOS arm64、Node 20.20.2、Chrome、系统 Vim 9.1.1752 和 LibreOfficeDev 上运行。`npm run check` 通过，`npm test` 共 260 项，259 项通过，0 项失败，默认跳过会启动临时 VS Code 窗口的实机用例。计数包含父测试。从私有仓库重新检出后，启用 `ANY2MCP_EDITOR_TEST=1` 实测 260 项全部通过。`npm run benchmark:web` 在刷新后读回 10 个新的 TodoMVC 输入，隔离构建的安装包与本机逐字节一致。以下各组实验分别衡量学习、搜索、组合调用和故障恢复。

| 实验 | 实测结果 | 复现 |
| --- | --- | --- |
| [网站能力发现](site.md) | 两个本机示例站生成四个表格工具，识别唯一键。另一张表有两个可信标识列，跳过并给出选择。发现阶段只读取列出的页面 | `npm run site` 和 [4 组测试](../test/site.test.mjs) |
| [结构化文件](dataset.md) | 以 CSV 展品编号查询 TSV 馆名，再取 JSON 中的开放情况与票价。用 EPA 官方单位表的本地快照验证两次带前导零的查询。连接过程中改变文件会停止 | `npm run dataset` 和 [6 组测试](../test/dataset.test.mjs) |
| [Vim](vim.md) | 15 个内置文本操作通过固定探针。两条训练样例选出 `sort_unique`，中文留出样例通过，MCP 新输入得到三个去重后的编号 | `npm run vim` 和 [6 组测试](../test/vim.test.mjs) |
| [独立配置](kit.md) | 导出 63 份单工具配置。逐项核对名称、指纹和只读范围，从其他工作目录实际调用中文简繁转换和 UTF-8 字节计数。离线目录在 320、390、1360 像素宽度通过检索、来源筛选和空结果检查 | `npm run profiles -- --with-office --out .any2mcp/profiles` |
| [全目录单步搜索](../examples/benchmark-discover.mjs) | 63 个获准候选，162 次真实调用，选出 `sort_unique` 并移除 62 项无关授权。20 组新输入与独立字节排序结果一致 | `npm run benchmark:discover -- --with-office` |
| [自动选取步骤](../examples/dispatch.mjs) | 提供网页、CSV、Vim 三种来源，任务只给订单号和装箱结果。14 次真实调用推断 3 步，3 个角色，3 组复验加 10 个新订单均正确，更改文件后拒绝 | `npm run dispatch` 与[自动发现回归](../test/discovery.test.mjs) |
| [升级维护](refresh.md) | 在原有依赖图上先恢复 API 字段位置，再恢复按钮映射。3 组复验和 10 个新输入通过，原版本保留。单独检查业务值变化、授权错误和样例错误不会发布 | `npm run refresh` 与 [4 组测试](../test/refresh.test.mjs) |
| [私有安装包](installation.md) | 隔离安装默认生成 59 项工具。按 3 个程序授权 10 项候选，自动选出两步数值排序流程，部署复验、CSV 查询和批量导出通过 | `npm run test:package` |

上述任务使用自建站点和合成数据。EPA 文件只用作单独的公开数据样本。Vim 与外部程序的可用性会随安装版本变化。搜索仅证明在当前预算、样本和候选范围内有唯一匹配。

## v0.8

环境为 macOS arm64、Node 20.20.2、Chrome、VS Code 正式版 1.151.0 和 LibreOfficeDev。默认 `npm test` 跳过会弹出 VS Code 窗口的实机测试。实机测试单独启用，运行时会在屏幕上显示合成的试验文本。

| 实验 | 实际观察 | 复现 |
| --- | --- | --- |
| [跨来源生成](generate.md) | 先各自学习库存查询及无名网页控件，再用两行任务样例学习双输入、双输出的流程。搜索调用 25 次、缓存复用 7 次。独立 MCP 进程复验 3 例，另有 10 个新输入全部匹配。页面发生变化后拒绝执行 | `npm run generate` |
| [生成器测试](../test/generate.test.mjs) | 7 组测试覆盖单来源 GraphQL 合成、分支、歧义、失效、传值限制、预算、写入拒绝、整批失败与流程摘要变更 | `npm run build && node --test test/generate.test.mjs` |
| [批量安装](installation.md) | 独立安装后默认发现 59 个基础工具。两份任务从样例生成两个服务。第一个工具选择第二列和数值排序，第二个先去重再统计。两者的授权独立。另一次包含 LibreOffice 的本地安装有 63 项，从其他目录启动两个服务分别核算 20 例均通过 | `npm run test:package` 与[两份示例](../examples/generate) |
| [网页控件](widget.md) | 在两种页面推断控件顺序、按钮和结果。每项学习及重放各读取一次 HTML。对额外请求、跳转、结果歧义和页面改动做负例验证 | `npm run widget` 和 [3 组测试](../test/widget.test.mjs) |
| [GraphQL](graphql.md) | 在 graphql-js 16.16.0 上实测 4 个读操作。1 个含列表参数的查询、1 个写入、1 个订阅被拒。另有站名传值和车次查询 | `npm run graphql` 和 [5 组测试](../test/graphql.test.mjs) |
| [VS Code](editor.md) | 实机 4 组测试通过。11 项候选、2 组训练、1 组留出，选出删除重复行。另一临时实例按 MCP 请求对新输入保留 Lake、Forest、Cloud 三行。早期试验出现窗口初始化超时，调整测试启动参数后通过 | `npm run build && ANY2MCP_EDITOR_TEST=1 node --test test/editor.test.mjs` |

新工具不附带写入权限。模拟网页与 GraphQL 示例仅在本机测试，VS Code 仅在上述正式版测试。任务样本不证明所有输入上的业务正确性，后续应继续用独立数据对照。

## v0.7

本机使用 macOS arm64、Node 20.20.2、Chrome、Swift 和 LibreOfficeDev。`npm run check` 通过，`npm test` 报告 218 项通过，0 项失败、0 项跳过，计数含父测试。下面单独报告需要额外软件的实验。

| 实验 | 实际观察 | 复现 |
| --- | --- | --- |
| [FastAPI 与 OpenAPI](spec.md) | 真实 FastAPI 0.115.12 的文档与样本相符。3 项操作中有 2 项从文档编译成功，6 种编号与语言组合和跨操作传递通过。根数组操作单独用 2 组训练、1 组留出学习并调用，3 项最终都经 MCP 执行。未授权启动被拒绝 | `npm run benchmark:api`，需要 uv 与 Python 3.12。另有 [5 组导入测试](../test/spec.test.mjs) |
| [JSON Server 分页](json.md) | 使用 JSON Server 1.0.0-beta.3，从 4 个分页响应学习并核验。实测 3 页 5 条记录、单条记录和空结果。另有 20 个独立货位。重复主键、总量变化、异常响应和字段歧义均停止 | `npm run json` 与 [6 组测试](../test/json.test.mjs) |
| [原生面板](native.md) | 2 种真实 AppKit 布局，分别从 2 和 8 条候选路径选择一个，独立输入返回 `APRIL DAYS` 与 `53`。源码、布局变化和训练歧义分别检查 | `npm run native` 与 [6 组测试](../test/native.test.mjs) |
| [查询到桌面](../examples/stock.mjs) | 用表意字段匹配 API 与原生面板，自动生成双角色流程。只暴露 `available_stock`，20 个新货位通过独立核算，无匹配或多匹配的 2 个输入停止 | `npm run stock` |
| [跨角色回读](teams.md) | 3 个 MCP 进程分别负责标题、日程和查询。两个新客户端复用请求，3 次观察、1 次新增。可从写入工作流和单项回读规则合成绑定，并在生成前阻止无效计划 | `npm run team-readback`、[读回测试](../test/team-readback.test.mjs)和[原生授权测试](../test/team-native.test.mjs) |
| 私有安装包 | 独立项目安装后，用真实 CLI 调用分页 JSON 和嵌套 GET。额外测试在仓库外学习 Swift 库存面板，输入 108、11 返回 97。扩展工具包仍为本机 63 项 | `npm run test:package` 和[安装说明](installation.md) |

FastAPI 应用与桌面测试源码均为本项目的小型样本。两个原生示例没有请求系统级辅助功能权限。测试面板的 Swift 源码以本机账户权限执行，必须先确认没有副作用。JSON 查询仅覆盖已授权本机地址，分页一致性检查无法保证并发更新时的事务快照。

## v0.6

本机为 macOS arm64，使用 Node 20.20.2、Chrome 和 LibreOfficeDev 26.8.0.0.alpha0。`npm run check` 通过，`npm test` 报告 190 项通过、0 项失败和 0 项跳过，计数含父测试。

| 实验 | 实测结果 | 复现 |
| --- | --- | --- |
| [角色协作](teams.md) | 可从依赖图生成分工。检索角色只有标题工具，无法调用写入。组合工具跨进程写入两条新笔记，第三次请求复用历史确认。确认丢失、授权缺失、字段错配和版本变化分别测试 | `npm run team` 与[测试](../test/team.test.mjs) |
| [跨页预约](journey.md) | 从两次真实提交学出回执对应的 `title`。两个客户端使用同一个新请求编号，预约系统仅新增一项。拒绝隐藏字段、预览错位、跨源及目标变化 | `npm run journey` 与[测试](../test/journey.test.mjs) |
| [网页读取修复](repair.md) | 复查两个工具，每项用两组训练数据和一组保留样本重放。生成两项待审核改动，旧字段名保持不变，原工具目录不变。留出值不符时整批失败 | `npm run repair` 与[测试](../test/repair.test.mjs) |
| [办公软件](office.md) | Writer 和 Calc 共 4 项通过。用新数据验证文本统计、HTML 片段和 TSV 转 CSV。单元格文本逐项核对，词数和页数仅检查合理范围 | `npm run office` 与[测试](../test/office.test.mjs) |
| [整包生成](kit.md) | `learn-kit --with-office` 在本机生成 42 项固定工具、13 项帮助发现、4 项 Pandoc 和 4 项 LibreOffice，共 63 个可调用条目，换输入逐项通过同一 MCP 进程核验 | [整包测试](../test/kit.test.mjs) |
| 独立安装 | 临时项目安装后默认发现 59 项，生成两个角色并执行去重统计，合成数值排序流程。另在本机独立安装后验证扩展目录、Calc、原生 MeasureDesk 和网页查表 | `npm run test:package` 与[安装指南](installation.md) |

角色协作测试使用官方 SDK 客户端和确定性调度，各进程共享操作系统用户。跨页教学在专用示例站进行，写入会真实发生。LibreOffice 通过公开的命令行过滤器执行，本次未验证 Linux 和其他发行版。

## v0.5

在 macOS arm64、Node 20.20.2 和本机 Chrome 上复测。`npm run check` 通过，`npm test` 报告 173 项通过、0 项失败和 0 项跳过，包含父测试。新增 31 项。CLI 转换与浏览器交互均在本机真实执行。

| 实验 | 实际结果 | 复现方式 |
| --- | --- | --- |
| 命令参数学习 | 从 Prettier 帮助及样例离线提议 4 种组合，实测后选出 JSON Stringify 和四空格缩进。另对 jq 学出紧凑排版与排序组合。此前未注册的测试程序也可学习。训练歧义、独立样例失败、配置与程序变化均有拒绝用例 | [参数学习测试](../test/filter.test.mjs) |
| 两类软件协作 | 两次示范后通过原生 GET 表单跳转到检索结果页，读取结果交给新学会的格式化命令。只交付 `museum_export`。三个新查询分别返回 1、3、0 条记录 | `npm run discover` 与[跨页检索测试](../test/web-search.test.mjs) |
| 从样例合成 | 仅授予列提取和数值排序两个操作时扩展出 9 个变体，经 32 次 MCP 调用找到取第 2 列再按数值排序的流程，含独立复验。另验证等价流程歧义、上限和目录变化 | [成绩示例](../examples/synthesis/scores.json) 与[合成测试](../test/synthesis.test.mjs) |
| 真实状态核验 | 两个客户端先后调用同一日程任务，3 次独立查询、1 次提交。确认丢失但实际记录正确时单独报告，读回冲突或缺失时不误报成功 | `npm run readback` 与[独立读回测试](../test/readback.test.mjs) |
| 隔离安装 | 新目录安装后发现 59 项内置工具，通过 3 个只读样例，再从 Prettier 样例学习转换，合成并实际调用两步工作流 | `npm run test:package` |

Prettier 是该项目真实开发依赖，网页检索和日程实验是本地测试站点。验证只涵盖列出的输入及失败情境，没有证明任意外部网站、程序或桌面软件都能自动学习。跨进程写入保护仍需相同日志目录与请求编号。

## v0.4

在 macOS arm64 使用 Node 20.20.2 和本机 Chrome 运行全量回归。`npm test` 由 Node 报告 142 项通过，0 项失败，0 项跳过，计数包含父测试。`npm run check` 检查源码、测试、示例及打包脚本的格式。

| 实验 | 实际结果 | 复现方式 |
| --- | --- | --- |
| 目录升级 | 在同一台机器上比较两个版本，新增 20 个工具，移除 0 个，变更 0 个，原有 39 个保持相同指纹。20 个固定工具包程序产生 42 项，另外 13 项来自帮助学习，4 项来自 Pandoc。59 个条目均在同一 MCP 服务中用新输入调用 | [安装目录](kit.md) 与 [整包测试](../test/kit.test.mjs) |
| 表格与表单协作 | 表格学习后不保留行值。只开放 `save_book`，输入两个编号并重试第一个请求，重启后返回历史确认，独立读回两本书名 | `npm run books` 与[表格测试](../test/web-table.test.mjs) |
| 写入重试 | 两个并发客户端针对同一请求只新增一次。页面丢失确认时后端实际已写入，重启后再次调用仍被拦截 | [请求日志测试](../test/journal.test.mjs) |
| 只读回归 | 实际服务先后返回正确值、同类型错误值和错误类型，校验器分别识别成功、字段差异和调用失败。包含写操作的套件没有执行任何样例 | [校验器测试](../test/verification.test.mjs) |
| 私有安装包 | 新的临时目录安装通过。可生成 59 项清单，指定单个去重工具进行实际 MCP 调用，生成客户端配置并通过 3 项只读样例 | `npm run test:package`，需要 npm 依赖缓存或可用依赖源，以及 sort 和 wc |

工具条目数包含相似的 jq 操作。macOS 的结果不能外推到其他平台。表格实验限定可见静态 HTML。请求日志需要所有写入进程使用相同目录与编号，无法保证应用数据库层面恰好写入一次。

## v0.3

在同一台 Mac 上执行 `npm run check` 和 `npm test`，格式检查通过，Node 报告 101 项通过、0 项失败、0 项跳过，计数包含父测试。

| 实验 | 实际结果 | 复现方式 |
| --- | --- | --- |
| REA 互操作 | 用 REA 7.2.0 离线生成 `inspect_api_contract` 记录。真实完整记录和去除机器信息的样本均能导入。摘要错配、路径变化和不完整覆盖均拒绝 | [操作步骤](rea.md) 与 [测试](../test/rea.test.mjs) |
| 批量生成与调用 | 一个 stdio 服务中调用全部 39 个条目，22 项固定工具、13 项帮助学习和 4 项 Pandoc 转换。覆盖 13 个程序，部分 jq 功能重叠 | [批量验收](../test/kit.test.mjs) |
| 目标编排 | 创建工作流前无业务请求。只对外暴露 `reading_note` 后，三个新主题逐条写入并独立读回。歧义、预算超限和未获授权的依赖被拒绝 | `npm run lifecycle` 与 [建议器测试](../test/workflow-suggest.test.mjs) |
| 版本维护 | 旧版或候选有实质变更时拒绝复用审核摘要，两个并发发布者只有一方成功。原目录移走后仍能从保留副本恢复工具清单 | [维护测试](../test/maintenance.test.mjs) |

这些实验没有证明未知命令可安全运行，也没有验证跨进程写入重试的幂等性。工具数统计按已绑定的名字计算，不能用来估计任意软件的覆盖率。

## v0.2

在与 v0.1 相同的本机环境下，`npm test` 由 Node 报告 70 项通过，0 项失败，0 项跳过，包含父测试。以下数量按各自实验口径记录，不能直接相加。

| 实验 | 实际结果 | 复现方式 |
| --- | --- | --- |
| 多步网页学习 | 2 次示范，5 个操作，20 组新输入全部逐次读回标题、主讲人和分类。枚举改变、操作目标改变或结果已存在时不产生新增记录 | [flow.test.mjs](../test/flow.test.mjs) |
| 外部网页 | Playwright 的 React TodoMVC 原版页面，2 次示范，10/10 个新待办通过同一上下文刷新检查。浏览器关闭后不保留状态 | `npm run benchmark:web`，按需联网，独立于 npm test |
| 本机工具包 | 本机 11 个程序的 22 项预设操作全部通过样本验证并换输入测试。另有 4 项 Pandoc 转换 | [toolpacks.test.mjs](../test/toolpacks.test.mjs) |
| 桌面 | 4 个 AppKit 演示控件真实执行。另从 TextEdit 读取 15 个文档类型，从 Finder 读取 24 个脚本命令签名。没有操作这些应用中的用户文件 | [desktop.test.mjs](../test/desktop.test.mjs) 与 [CLI 步骤](desktop.md) |
| 工作流 | 检查分支、汇合、依赖环、缺失授权和读失败阻断。启动只公开一个组合工具的独立 MCP 进程，验证隐藏操作不可调用 | [workflow-graph.test.mjs](../test/workflow-graph.test.mjs) 和 [combined.test.mjs](../test/combined.test.mjs) |
| 跨类型协作 | 验证本机 26 个 CLI 工具后仅授权所需来源，对外只暴露 schedule_session。收到 3 个词和预期标题，独立读回 Alice Chen 与 systems | `npm run showcase` |

外部基准只覆盖新建待办，原生应用测试只覆盖自带控制程序与只读元数据。测试环境外的真实登录态、恶意输入、并发写入和自动修复均未得到普适验证。

## v0.1

2026-12-30 UTC，在 macOS arm64、Node 20.20.2、npm 10.8.2、Chrome 159.0.8154.113 与 Pandoc 3.10.1 上运行。项目使用锁文件中的 Playwright Core 1.66.1 和 MCP TypeScript SDK 1.32.3。

### 实测结果

| 检查 | 本机结果 | 证据 |
| --- | --- | --- |
| 格式检查、编译与演示 | 通过，示范后独立读回恰好一条新增笔记 | [demo.mjs](../examples/demo.mjs) |
| Node 测试运行器 | 21 项通过，0 项失败，0 项跳过，计数含父测试 | [test](../test) |
| 新输入连续调用 | 20/20 组逐次核对完整笔记列表，0 漏写，0 重复，0 内容不符。本次循环约 4.54 秒 | [workflow.test.mjs](../test/workflow.test.mjs) |
| 模拟变化 | 无关标题变化仍能提交。最大长度、标签、目标地址或控件类型变化后停止 | [teaching.test.mjs](../test/teaching.test.mjs) |
| 模拟确认丢失 | 后端实际写入一次，工具报告 OUTCOME_UNKNOWN，没有自动再写 | [workflow.test.mjs](../test/workflow.test.mjs) |
| 启动配置 | 用新工作目录启动独立 MCP 客户端，成功列举和调用已授权工具 | [workflow.test.mjs](../test/workflow.test.mjs) |
| 真实 CLI | 本机四种输入格式通过试转，GFM 的输出通过 MCP 传给笔记网页，独立读回 Hello MCP | [pandoc.test.mjs](../test/pandoc.test.mjs) |
| 权限与契约 | 未授权写入工具不可见。额外参数、未识别约束、错误响应与改动后的声明均被拒绝 | [contract.test.mjs](../test/contract.test.mjs) |

### 复现

在全新检出目录先安装依赖。机器需要有 Chrome，完整复现实验还需要 PATH 中的 Pandoc。

```sh
npm ci --ignore-scripts
npm run check
npm run demo
npm test
```

测试使用本地随机端口、临时目录和一次性浏览器上下文。演示步骤由 Playwright 自动完成。人工示范耗时、其他操作系统、外部 SaaS、桌面软件控制、通用界面变更修复与多人并发均未验证。

20 次运行在同一组示例应用上完成。耗时来自一次本机运行，包含 MCP 往返、浏览器操作和状态检查。该结果不能外推到任意软件，也不能证明写操作在任意网络故障下恰好执行一次。
