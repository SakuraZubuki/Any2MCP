# Any2MCP

为真实软件和网页生成 MCP Server，让 AI 自己查看应用状态、选择操作、执行，并根据实际结果决定下一步。

**v0.34.0 私有原型**　[跨文档操作](docs/documents.md) · [跨连接保存](docs/persistence.md) · [多页网站](docs/navigation.md) · [弹窗和多步操作](docs/dialogs.md) · [动态列表和表格](docs/collections.md) · [原生软件](docs/desktop-live.md) · [自动探索网页](docs/explore.md) · [自主操作实测](docs/live.md) · [本地安装包](docs/installation.md) · [调研](docs/research.md) · [架构](docs/design.md) · [验证记录](docs/validation.md) · [路线图](docs/roadmap.md)

## 先试自己的应用

在仓库里运行 `npm ci --ignore-scripts`，再按目标选择一条命令。原生应用需要 macOS、Swift 和辅助功能权限，本机网页需要 Chrome。两者都需要 Node.js 20.19+，生成 MCP 无需模型。

```sh
npm run connect -- /path/to/MyApp.app
npm run connect -- /path/to/my-app.html
npm run connect -- examples/navigation/desk/index.html --page edit.html --page review.html --asset style.css --asset app.js
```

使用可信、允许试用的非敏感应用。输入 `OPEN` 允许启动并查看。桌面应用按编号选择可操作的控件，网页输入 `TEST` 允许临时操作，输入 `STORE` 可以让后续连接接着使用本机应用保存的数据，留空只生成读取工具。最后复制提示中的 `mcp.json` 服务条目到自己的客户端，或在已备好[本机模型](docs/live.md)时直接输入目标。应用启动本身可能联网或持久写入。

## 让 AI 自己找到并编辑另一篇笔记

> 打开森林徒步这篇笔记，把正文中的九点改成十点，保留原来的标题和其他文字。

应用启动时显示的是“读书会”。AI 从生成的服务看到另外两个标题，打开“森林徒步”，读出集合地点，再写回修改后的正文。即使只问“去看照片作品的活动安排在什么时候、什么地方”，它也要自己判断该查哪篇笔记、打开并读取正文。另一次任务让它把森林徒步复制到另一款应用 Scribble。每轮关闭原进程后，独立的只读客户端会逐篇检查内容，连不该修改的笔记也一起核对。

```sh
node examples/persistence/fetch.mjs --out .any2mcp/persistence/pages
node examples/documents/fetch.mjs --out .any2mcp/documents/scribble
npm run documents:local -- --out .any2mcp/multi-notes
```

先审阅 [QuickNotes](docs/persistence-sources.md) 和 [Scribble](docs/document-sources.md) 原件，并备好[本机模型](docs/live.md)。只想生成服务时，使用上面的 `connect` 命令即可。检查 `report.json` 中的 `identity.documents`，确认生成器实际验证了切换。当前支持一屏可见、标题唯一的单页笔记应用。详见[九项任务、证据回放与限制](docs/documents.md)。

## 让 AI 下次打开软件时接着做

> 继续编辑上次打开的那条笔记。把集合时间从九点改成十点，保留标题和其余文字。不要新建笔记。

用 [QuickNotes 原版](docs/persistence-sources.md)试试。第一次请求让 AI 写一条“春日远足”的集合通知，结束进程。换一个新连接交给 AI 上面的要求。它需要从编辑框读出原文，只修改时间。第三次只接入 `read-only.mcp.json`，就能核对留下来的记录。

```sh
node examples/persistence/fetch.mjs --out .any2mcp/persistence/pages
npm run connect -- .any2mcp/persistence/pages/index.html
```

审阅来源，选择 `OPEN`、`STORE`，保留服务目录。详细方法和[八项复验](docs/persistence.md)包含从两款笔记应用之间转交内容，以及从 TodoMVC 找出未完成事项并写进笔记。数据仅保存在这份生成服务的本机目录，使用明文。默认模式仍然在断开时清空。

## 给一个网站，生成跨页面工作的 MCP Server

> 请按待办先完成海风明信片的打样，再完成春山画册的打样。每项都要录入、暂存、复核、确认，回到工作台告诉我各自的费用。

[这个本地网站](examples/navigation/desk/index.html)有工作台、录入和复核三页。生成器只接收文件和授权。它自己试出哪些操作可以到达下一页，为这些操作生成 MCP 工具。AI 看到的目标里没有数量、材料、费用或工具名。它要从页面读出数据，根据每步结果决定下一步。

```sh
npm run build
node dist/cli.js live-explore examples/navigation/desk/index.html \
  --page edit.html --page review.html --asset style.css --asset app.js \
  --confirm-open --confirm-edit --visible --out .any2mcp/desk
```

把 `.any2mcp/desk/mcp.json` 中的服务加入 AI 客户端，保持同一连接，下达上面的任务。也可以先试“只处理春山画册，停在复核页，不要确认”。[七个任务和复验方法](docs/navigation.md)覆盖连续处理、只保留草稿、阅读两个第三方站点、向独立笔记应用转交信息。多页操作目前限于获准试用的本机 HTML 文件。

## 看 AI 如何使用一个之前没接过的网页

> 先把落日民谣的负责人改为顾言，场地改为小剧场并保存。然后编辑春日序曲的负责人，填入乔远，再点取消。核对两条排期。

用这个[排期应用](examples/dialogs/schedule.html)试试。生成器会在隔离页面里发现编辑入口，试用弹窗中的字段和按钮，再生成专属 MCP Server。可以用自己的 AI 客户端连接，也可以使用已配好的[本机模型](docs/live.md)直接跑上述任务。

```sh
npm run connect -- examples/dialogs/schedule.html
```

[实测与复验](docs/dialogs.md)包含保存一条、取消另一条、保留草稿、重开 [MDN 原版弹窗](docs/dialog-sources.md)核对选中值，以及把排期里的信息写到另一个网页。模型自主选择操作，验收程序独立核对每次动作和最终页面。

## 让 AI 在变化的页面里找到正确的记录

> 把无反相机的数量设为 2，按押金排序，然后给三脚架增加一件、给无反相机减少一件。现在的押金合计是多少？

[器材清单](examples/collections/inventory.html)里有五组同名控件，排序后相机会从第一行移到最后一行。生成器把行标题变成工具参数。模型能在排序后找到原来的器材，读回两件、¥920。换成初始为空的 [MDN 购物清单](docs/collection-sources.md)，同一个生成器会填写不同的样本，试出如何按商品名删除其中一项。

```sh
npm run connect -- examples/collections/inventory.html
```

先试上面的命令，或按[五项本机实验](docs/collections.md)复验第三方网页、清单重排和把实际押金写到另一页的笔记。每项验收会单独读取页面，检查模型报告的结果。

## 给一个桌面软件，生成 MCP 让 AI 使用

> 用桌面计算器算出 12 × 7。然后在网页笔记里新建一条标题为 Product 的笔记，把屏幕上的数字写进正文并保存。

[本机实测](docs/desktop-live.md)中，模型连接两个生成的 MCP Server。它自己选择按键，在计算器窗口读到 `84`，再选择网页的两个输入框和创建按钮。验收时重新读取两边，确认笔记列表里确实有 `Product` 和 `84`。计算器和网页分别来自[第三方 macOS 项目](docs/desktop-sources.md)和 [MDN 示例](docs/explore-sources.md)。工具生成器无需它们的源码、控件坐标或专用适配器。

现有 MCP 客户端也能直接用。先在有辅助功能权限、装有 Swift 和 Node.js 20.19+ 的 Mac 上，选择一个已退出、可信、允许读取的原生单窗口测试应用。将下方路径换成实际的应用路径。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js live-desktop ./MyApp.app --confirm-open --out .any2mcp/preview
```

将 `.any2mcp/preview/mcp.json` 里的服务加入客户端，AI 就能读取这个窗口。要让 AI 操作，按 [控件授权示例](docs/desktop-live.md) 从 `report.json` 中选出允许使用的按钮或输入框，生成可操作的服务。启动应用可能触发持久写入或联网，临时目录不提供系统沙箱。当前未覆盖任意多窗口软件和自绘界面。

## 给一个网页，自动生成 MCP

准备一份允许自动试用的本机 HTML。需要 Chrome、Node.js 20.19+ 和 npm。下面的单文件示例可以换成自己的应用。`--confirm-edit` 会授权在多个断网副本里填写和点击，去掉它可以只生成读取工具。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js live-explore ./my-app.html \
  --confirm-open --confirm-edit --visible --out .any2mcp/my-page
```

把 `.any2mcp/my-page/mcp.json` 中的条目加入 MCP 客户端。让 AI 先查看当前页面，再使用这个应用。程序从实际控件和操作结果生成工具，支持在同一会话中连续执行。当前适用于经授权的本地离线网页。支持范围和已知限制见[生成器说明](docs/explore.md)。

### 真实的双网页任务

> 用第一个网页计算文件传输时间，大小填 4，速度填 128。把它显示的分钟数和单位写进第二个网页，创建标题为 Transfer 的笔记。

同一个生成器分别打开 Simon Willison 的传输时间计算器和 MDN 的浏览器笔记应用。AI 自己填入数字，从页面读到 `4.3 minutes`，再填写并提交笔记。验收直接检查两个页面，确认笔记列表的正文与计算器的结果完全一致。

用[四个第三方原版网页](docs/explore-sources.md)重复实验。先准备[本机模型和 llama-server](docs/live.md)，核对网页来源后执行以下命令。模型和网页源码均不随仓库分发。

```sh
node examples/explore/fetch.mjs --out .any2mcp/explore/pages
npm run explore:local -- --mode handoff --visible --out .any2mcp/two-windows
```

## 让 AI 协作使用桌面软件和网页

> 请读取 VS Code 里的清单，每一行在网页中新增一项待办。只勾选第二项，告诉我还有几项没做。

本机模型连接两个服务。它先从真实 VS Code 读出三行文字，然后在 Chrome 中逐条输入，勾选第二条。客户端另外从网页读取状态并保存截图，看到两项未完成。提示词没有提供任何待办名称。

- [为 VS Code 生成 MCP](docs/live-code.md)　检查本机编辑器，实际试用命令，生成读取、选区、改写、排序、去重、撤销等工具。一次连接共用一份临时文档。
- [为网页生成 MCP](docs/live-web.md)　从可见控件试出新增、勾选、撤回和筛选动作。目前支持本机空白待办应用，已验证 TodoMVC 及两种不同结构的页面。
- [让本机模型自主操作](docs/live.md)　可直接用生成的 `mcp.json` 接入已有 AI 客户端，也可让本机模型同时调用两个独立服务。原始文件不变，网页运行在新会话里。

### 生成 VS Code 服务

需要 macOS、标准安装的 VS Code 和 Node.js 20.19+。准备一份允许 AI 读取的纯文本，例如 `notes.txt`，输出到新目录。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js live-code ./notes.txt --confirm-open --confirm-edit --out .any2mcp/editor
```

把 `.any2mcp/editor/mcp.json` 中的服务加入 MCP 客户端。试着说“请先读文档，保留标题，只把正文去重并按字母顺序排列”。只需读取时省略 `--confirm-edit`。完整的[跨应用示例](examples/live/demo.mjs)还会核对最终状态。

## 示范学习与工具库

其他场景还可以先示范一项操作，把已经验证的参数映射和协作流程发布成单独的业务工具。

## 用同一份示范换软件

要查天文馆场次，给出几组“场次编号 → 影厅和片长”即可。把 CSV 换成 SQLite 或列顺序不同的 XLSX 后，仍然可以用 `lookup_record({"show":"SKY-05"})` 查到银河厅、48 分钟。每次换源都先核对来源，再独立验收。

[统一入口](docs/adapt.md)使用 `preview-adapt` 识别来源，`adapt` 学习并发布。示范文件不需要填写提供方类型。可从下面三组例子开始，使用不存在的输出目录。

```sh
npm ci --ignore-scripts
npm run adapt-desk -- --out .any2mcp/planetarium
npm run adapt -- --out .any2mcp/rooms
npm run adapt-libraries -- --out .any2mcp/words
```

| 场景 | 可以验证什么 | 额外环境 |
| --- | --- | --- |
| [天文馆中文工作台](docs/adapt-desk.md) | 一套示范匹配不同列，换源后再次试查，也可传入自己的表格 | Chrome，SQLite 支持取决于本地环境 |
| [排练室报价](docs/adapt-demo.md) | 本机网页与 Python 协作，换为 CSV 和另一份程序后继续使用，再换成 XLSX | Chrome、Python 3 |
| [两个真实程序库](docs/adapt.md#直接使用软件自带示例) | 从 Lodash 和 Inflection 各提取三条示例，学习执行顺序，再用新输入核对 | 仅仓库依赖 |

目前统一入口支持指定格式的本地文件、受限计算程序和[本机网页](docs/adapt-web.md)。现有 API、编辑器和其他工具仍可通过下方专用入口学习。只授权可信且允许自动运行的来源。

## 把已有的计算表教给 MCP

给一份 XLSX 模板和几笔输入、答案。Any2MCP 读取每列依赖，推断业务字段对应的列，在本机 LibreOffice Calc 重新计算，逐格核对，最后一笔独立验收。多个解释都合理时，可以先让它推荐一组能区分结果的新输入。

例如 [考务排班](docs/sheet-demo.md)从登记表查人数，第一张计算表给出考场数和空位，第二张算监考人数。客户端只需调用 `exam_plan({"exam":"EX-35"})`，得到 8 个考场、17 个空位和 18 名监考员。

需要 Node.js 20.19+、npm、macOS 和可信的本机 LibreOffice Calc。教学窗口另需 Chrome 或 Playwright Chromium。在仓库根目录使用新的输出目录。

```sh
npm ci --ignore-scripts
npm run sheet -- --out .any2mcp/exams
node examples/sheet/review.mjs --out .any2mcp/review
npm run sheet-desk -- --out .any2mcp/stage
```

- [网页到桌面表格](docs/sheet-web.md)从授权的本地网页学习登记查询，再接入 openpyxl 与 XlsxWriter 生成的两份不同布局的模板。
- [用自己的表](docs/sheet.md)时先核对示范、文件摘要和支持的整数公式。程序只在临时目录重建支持的运算，原工作簿保持不变。
- [复验升级](docs/sheet.md#在改版后重新学习)会重新推断列号，要求沿用原始示范。示例还演示如何辨别缓存不变、业务规则已经变化的模板。
- [灯具租赁教学](docs/sheet-desk.md)可以观察“单灯日租”和“灯具数”互换后为什么仍然能算对总租金，试着补上装箱数再学习。

## 从软件自带的示例生成工具

用两份真实的 JavaScript 库试一次。从文档注释找出函数、参数和答案，核对原始行号，再用独立样例验证实际函数。组合后的 `collection_slug` 可以把 `--OrderEntry--` 变成 `order-entries`。给客户端的配置只公开这一个任务。

需要 Node.js 20.19+ 和 npm。窗口还需要 Chrome 或 Playwright Chromium。先审阅所用程序，使用新的输出目录。

```sh
npm ci --ignore-scripts
npm run jsdoc -- --out .any2mcp/docs
npm run jsdoc-desk -- --out .any2mcp/naming
```

- [批量实验](docs/jsdoc-demo.md)从 Lodash 与 Inflection 的示例中选取 32 组，逐项生成并实调。最后学出“先分词再变复数”的调用顺序。
- [装箱标签](docs/jsdoc-demo.md#给两个库再接一份-csv)把两个库和一份 CSV 组合起来。它能从示范学到先查数量上下限、再调整数量，最后选择英文单复数。
- [教学窗口](docs/jsdoc-desk.md)可从六种命名转换中选一个。尝试验收 `Red Bag → red-bag`，再换 `Spring Festival` 试用。
- [命令行](docs/jsdoc.md)支持自己的单文件模块。先用[文档对照](docs/jsdoc-reference.md)查冲突。静态检查不加载目标程序，学习和调用会运行整个模块，只能使用已审核、可信、无副作用的程序。

## 从答案学会操作多步网页

给出纸种、每份页数、印刷份数和几笔已知的总价。Any2MCP 在本机页面的离线副本里逐屏试算，学会在哪里填页数、点单面还是双面，以及应该返回用纸量还是总价。再给它一张 CSV 工单表，就能让另一个客户端只凭工单号查报价。

需要 Node.js 20.19+ 和本机 Chrome 或已安装的 Playwright Chromium。在仓库根目录运行以下命令，选用尚不存在的输出目录。

```sh
npm ci --ignore-scripts
npm run wizard -- --out .any2mcp/print
npm run wizard-desk -- --out .any2mcp/frames
```

第一条演示命令[学习三屏印刷估价](docs/wizard-demo.md)，验证两张新工单和服务重启。第二条打开[定格动画时长教学窗口](docs/wizard-desk.md)，可以亲手检查两种都能答对第一组样例的算法，查看最后学出的按钮顺序，再用新参数试算。两个示例均使用合成数据，不会发出印刷任务或制作视频。

[接入自己的多步页面](docs/wizard.md)时，只使用已审阅、获授权、无副作用的本机单文件应用。学习会尝试多条路径。单屏操作可以用[录制](docs/show.md)，无脚本表格和卡片可以用[网站发现](docs/site.md)。已有的[工具库](docs/library.md)可独立安装和授权。

## 从已有函数生成 MCP

[函数教学窗口](docs/python-desk.md)向你展示一个本机程序的两种海报裁切算法。给出画面尺寸、卷边和预期裁纸尺寸，学习器会在 12 种函数与参数排列中寻找唯一匹配。需要 Node.js 20.19+、可信 CPython 3 和 Chrome 或 Playwright Chromium。

```sh
npm ci --ignore-scripts
npm run python-desk -- --out .any2mcp/poster
```

审阅两个函数后开始学习。前三组工单无法区分两种算法，点击「加入 15 毫米的工单」再确认。用 `280 × 390` 毫米的新画面和 20 毫米卷边试算，应返回 `320 × 442`。也可以用 `--module` 指定自己审阅过的[受限单文件模块](docs/python-engine.md)。

[工位试算](docs/python-demo.md)进一步联合 Python 计费算法、日历与 CSV。[批量示例](docs/python-library.md)一次生成 20 份独立授权的标准库工具。[接入指南](docs/python.md)说明如何将示范直接用于工作流，并在程序升级后核对边界情况与回滚。

## 教工具读一张图片

[图像实验室](docs/image-desk.md)让你给几张图片填写预期数字。系统根据示范推断你要读宽度、高度还是总像素数，再把学到的操作交给真实 MCP 客户端。需要 Node.js 20.19+、Chrome 或 Playwright Chromium 和可信的 ImageMagick 7。

```sh
npm ci --ignore-scripts
npm run image-desk -- --out .any2mcp/pictures --reader magick
```

按顺序填写 `32944`、`38400`、`35912`、`33288`。最后一张只用于验收。生成后试算 `label5`，应得到 `46720`。在 macOS 上还可以加入 ExifTool、sips 一起核对宽高。

[档案实验](docs/raster-demo.md)让 Tesseract 读取纸面编号，由另一个工具查表，再把类别和图片宽度作为一个任务返回。[独立识别实验](docs/raster.md#未筛选样本实验)保留了失败记录。在未经筛选的 60 张合成标签中，6 张读错，实验脚本停止导出这组数据的客户端配置。仅使用固定清单里的受限 PNG，请独立核实识别结果。

## 当两种算法都能算对示范

[剧场改签窗口](docs/observe-graph.md)给出四次改签的原票号、新票号和差额。由于每次新旧票的服务费相同，按票面价和按含费价计算都符合记录。系统会先停下来，请你补充两条实际见到的金额。需要 Node.js 20.19+、npm 和本机 Chrome 或 Playwright Chromium。

```sh
npm ci --ignore-scripts
npm run observe-graph -- --out .any2mcp/theatre
```

确认后点击「比较计价方式」，选择「查看原票」。填入 `136` 和 `193`，点击「用观察值验证并生成」。试算 `OLD-05` 和 `NEW-05`，含费差额应为 64 元。生成的 `ticket_change` 配置在 `.any2mcp/theatre/bundle/mcp.json`。窗口使用合成数据，不会实际改签。

想先限定某列可以交给哪个程序，请看[字段授权指南](docs/flow-policy.md)。[美术馆实验](docs/scoped-graph.md)用 CSV、本机 OpenRPC 和 ICU 转换器学习展牌制作，记录服务端真正收到的参数。限定字段后，带草稿标记的请求从 27 次降为零。额外试算的候选也受约束。

## 用两张表教会 Agent 核算余量

在仓库根目录运行。需要 Node.js 20.19+、npm 和 Chrome 或 Playwright Chromium。使用新的输出目录。

```sh
npm ci --ignore-scripts
npm run branches -- --out .any2mcp/materials
```

在[中文示范窗口](docs/branches.md)确认允许试算，点击「学习并验证」。系统从四组批次号、工单号和答案中，找出 CSV 库存与 ODS 需求的查询列，确定减法两个参数的顺序。试算 `LOT-E` 和 `WO-05`，应得到库存 108、需求 21、余量 87。将 `.any2mcp/materials/bundle/mcp.json` 中的配置交给本机 MCP 客户端即可调用 `material_balance`。

[分支发现](docs/graph-discovery.md)也能直接从输入和最终答案学习跨软件任务。[周转箱调度](docs/dispatch-graph.md)同时使用 OpenAPI、可见网页表格、CSV 和 WebAssembly。运行 `npm run dispatch-graph -- --out .any2mcp/docks --live`，更换库位，观察余量与装车口分别受哪些参数影响。这两个示例使用合成数据，全程只读，不会扣减库存。

## 给出起点和答案，让系统找出操作顺序

在仓库根目录执行。需要 Node.js 20.19+、npm、Chrome 或 Playwright Chromium。输出选一个新目录。

```sh
npm ci --ignore-scripts
npm run find-route -- --out .any2mcp/fair
```

在[书展窗口](docs/discover.md)点击「自动发现并验证」。前两张票同时符合两套分区表，系统会请你补充 `T50` 的正确答案。点击「补充这条示范」，填入「星空厅」，再次验证。试试新票号 `T61`，应该返回「雪松厅」。生成的 `locate_hall` 工具只需一个票号，客户端启动配置在 `.any2mcp/fair/bundle/mcp.json`。

也可以重复传入 `--file` 或 `--page`，使用自己的非敏感来源。CLI 的 `discover` 从无序的[文件](docs/dataset-relations.md)、[网页表格](docs/table-relations.md)、[OpenAPI 列表](docs/spec-relations.md)和已批准的单输入工具中寻找最多四步的只读流程。另一个[真实程序组合示例](examples/routes/demo.mjs)将本机 ICU 文本转换插入文件与网页之间，再从 HTTP API 取回结果。

## 从四行示范生成自己的 MCP

准备 Node.js 20.19+、npm 和 Chrome 或 Playwright Chromium。第一次运行可以直接使用预填的本机样例。

```sh
npm ci --ignore-scripts
npm run labels -- --out .any2mcp/first
```

在[示范窗口](docs/lesson.md)点击「学习并验证」。两行用于推断，每项操作和最终任务各留一行验收。生成后试 `E50`。CSV、网页表格和两个候选 GET 中选出的接口会分别查找，全部一致才返回 `deliveryZone`。窗口会列出推断出的列和操作。关闭后可用 `.any2mcp/first/task.json` 重新启动。输出目录请使用新路径。

- **换自己的来源**　加 `--file`、`--page` 或 `--spec` 等参数。可以单独使用[六种文件格式](docs/dataset-examples.md)中的一种，也可以同时从[可见网页](docs/table-examples.md)与[获准 API](docs/spec-examples.md)学习。只使用已审核的非敏感本地数据。
- **交给其他软件继续处理**　在 macOS 标准版 VS Code 上运行 `npm run labels -- --with-editor --out .any2mcp/editor`。给出交接值后，系统从文件和[真实编辑器](docs/editor-chain.md)学会 `E50 → deliveryZone → DELIVERY_ZONE`。会短暂打开独立编辑器窗口。另有 `--with-vim` 预填示例。
- **不用界面**　`preview-lesson` 检查示范结构，`learn` 生成并独立复验 MCP 包，`refresh --lesson` 检查旧任务。示范者指定可使用的软件顺序。顺序未知时，可从已有目录[搜索并组合工具](docs/generate.md)。

## 试用整套工具库

这台测试机同时启用图片、Python、JavaScript 和计算模板等选项后有 **14 类来源、227 项可调用操作**，包括命令行处理、ICU 文本转换、语言服务、单位换算、办公软件、结构化文件、图像处理和插件。同一个软件可以提供多项操作。[工具库](docs/library.md)可以按中文名称查找，修改参数后实时运行。每次只向执行进程开放一个操作。生成和验证目录需要本机安装相应软件，具体步骤见[试用指南](docs/trial.md)。

## 从示范学会反复查价，让三种来源互相核对

给两组货号和期望结果，再留一组独立验收。生成器分别从 [ODS 表格](docs/ods.md)、[OpenAPI 列表](docs/spec-lookup.md)和[可见网页表格](docs/table-examples.md)学习查价，推断如何调用同一个工具两次，再把两项单价交给 WebAssembly 计算差价。每组示范都使用本机合成数据，无需模型密钥或办公软件。

使用 Node.js 20.19+、npm 和已安装的 Chrome 或 Playwright Chromium。在仓库根目录执行以下命令，输出目录要选新路径。

```sh
npm ci --ignore-scripts
npm run quotes -- --out .any2mcp/quotes --live
```

在[只读试用窗口](docs/trial.md)输入 `P12` 和 `P10`，运行 `price_gap`，三条流程都应返回 4500 分和 310 分，差价为 4190 分。试着交换货号或输入不存在的 `P00`。程序先对 12 组新输入做真实调用，再演示一处价格变化和一条缺失记录。只要有一方无法回答或结果不同，就不给出报价。三个来源共用合成台账，不能据此证明原始数据正确。

关闭窗口后可以打开 `.any2mcp/quotes/index.html` 查看结果，或使用同目录的 `quotes.json` 接入 stdio 客户端。[实验说明](docs/quotes.md)列出示范、推断、留出和故障场景。想用同一窗口试用另外六个已生成的任务，见[文本和图书检索工作台](docs/portfolio.md)。

## 用一张表和一个计算网页学会运费报价

[四步配送实验](docs/warehouse.md)只给出两笔订单的示范中间值、正确结果和一次单位确认。系统从 50 项获准操作中选出四项，将 [XLSX 查表](docs/xlsx.md)、[LibreOffice Calc 减法](docs/calc.md)、千克换克和网页区域报价连起来。另用一笔验收，重启后再核对 12 笔。客户端只需调用 `shipment({"parcel":"PK-107"})`，实测返回净重 501 克，费用 600 分。

完整实验需要 macOS、本机 LibreOffice、Darwin units、Chrome 或 Playwright Chromium，以及 Node.js 20.19+ 和 npm。在已安装项目依赖的仓库根目录运行 `npm run warehouse -- --out .any2mcp/warehouse`。打开 `.any2mcp/warehouse/index.html` 对照每一步，用同目录的 `gateway.json` 启动独立 MCP 服务。全部示例使用合成数据。

可以分别运行 `npm run xlsx`、`npm run calc` 和 `npm run show-select`。读取简单的单表 XLSX 无需 Office。网页示范支持有标签的数字框和固定选项的下拉框。

## 直接演示，让系统学会步骤之间怎样传值

先看[库存演示](docs/teacher.md)。在授权的本机计算页填写库存和预留数量，点击所需按钮并选中结果。系统生成一个可以重复调用的网页工具。再在[中文教学工作台](docs/teacher-ui.md)演示两轮从 CSV 查询库存、把两列数值交给计算页的过程，即可预览生成的字段连接。用另一件商品独立验收后，客户端只需调用 `free_stock(sku)`。

需要 Node.js 20.19+、npm 和已安装的 Chrome 或 Playwright Chromium。以下命令使用合成数据和无头浏览器，实际启动本机 MCP 服务。最后一步变更页面，检查旧工具会停止运行。

```sh
npm ci --ignore-scripts
npm run inventory
```

- 想自己录制网页操作，请看[三次点击示范](docs/show.md)。当前支持自包含、无副作用且有标签的本机数字计算页。
- 想接入已授权的其他工具，请看[录制服务与多工具工作流](docs/teacher.md)。`npm run teacher -- --out .any2mcp/shipping` 可生成新的独立运费服务和三项操作的教学配置。
- 只知道输入和正确答案时，可用下方的自动搜索。遇到多个可行解释，系统会要求补充能区分结果的示范。

## 程序或数据更新后，学过的任务还能用吗

[录制任务的维护与回退](docs/recorded.md)给出了三个独立实验。先执行上面的依赖安装步骤。

| 运行命令 | 可复查的结果 |
| --- | --- |
| `npm run upgrade` | [网页控件换位](docs/relocate.md)时，定位到库存计算的第三步。经确认后在新布局上重试。若计算逻辑也改变，就阻止发布 |
| `npm run peer-upgrade` | [插件升级](docs/peer-upgrade.md)前后，分别复验方法和完整任务 |
| `npm run delivery -- --out .any2mcp/delivery` | macOS 上组合 CSV、[系统单位换算](docs/units.md)与配送插件。打开 `.any2mcp/delivery/index.html` 对照原版、候选版和回退版，再用 `candidate/gateway.json` 调用新任务 |

录制时可选 `--keep-examples` 留下仅供复验的明文输入和答案。默认关闭。更新会生成新目录，旧文件和依赖仍需保留。示例不会切换客户端。

## 从大工具库生成一个可用的任务

给出货单号和运费，两条路线都能算出同样的金额。补充示范时看见的仓区和配送区域，系统就能判断应该查询哪一列、怎样选取计费方法。它会把查货单、查区域和算运费三项操作生成一个独立的 `shipping_fee`，用未参与选择的第三笔订单验证，再通过新客户端核对十二笔订单。

在可信的本机环境中运行。需要 Node.js 20.19+ 和 npm。可按安装情况省略 `--with-office`、`--with-lsp`、`--with-calc` 和 `--with-units`。省略单位换算时须同时省略 `--measure`。第二条命令会实际运行本机程序与仓库中的合成配送插件，完整实验需要几分钟。

```sh
npm ci --ignore-scripts
npm run library -- --out .any2mcp/library --with-lsp --with-office --with-units --with-calc --measure
```

打开 `.any2mcp/library/index.html` 筛选工具、查看每项的实测输入输出并选择配置。`tasks/shipping_fee/mcp.json` 只提供运费查询，`studio.json` 另有教学与新建任务权限。示例不会改动客户端设置。

这台测试机上，未启用图片和 Python 时得到 **10 类、168 项可调用操作**，包括 32 项 macOS 单位换算和 16 项 Calc 运算。同一程序可以提供多项操作。实验为每项操作单独启动客户端并核对输出。运费任务从全部授权项学习，搜索调用 470 次，通过 3 组验证，导出的服务只获得选中三项的权限。

`--measure` 会试两组数字。一组能定位到英寸换厘米，另一组乘 1000 的样例却有五种解释。系统暂停发布，列出单位方向。实验另行提供两种业务含义，分别生成千克换克和升换毫升的独立工具。详见[工具库与复现实验](docs/library.md)。

| 其他实验 | 能看到什么 |
| --- | --- |
| `npm run walkthrough` | 把 CSV 换成本机网页，先验证同价路线会被拒绝，再补充中间观察值完成学习 |
| [纠正地名读音](docs/library.md) | 让 VS Code 格式化 JSON 并由 ICU 转写。在 14 条业务复验中发现“成都”“长沙”误读，再用独立词表和纠正示范重新生成 |
| `npm run peer` | [接入已审核的本机 MCP 插件](docs/peer.md)，从公开工具说明筛选只读方法并用独立样例复验 |
| `npm run lsp` | [通过语言服务器协议](docs/lsp.md)学习 VS Code 的 JSON、CSS、HTML 编辑能力，当前限已核实的 macOS 版本 |
| `npm run icu` | 从 [ICU](docs/icu.md) 的转换列表发现和验证文字处理能力，组合汉字转拼音与调号转数字 |

## 让一个 MCP 客户端教出另一个 MCP 服务

告诉客户端三笔订单的货号、预留量和期望结果。它通过 [学习服务](docs/studio.md) 提交样例后，Any2MCP 从授权目录选出 CSV 查询与 WebAssembly 计算，推断参数如何传递，再用独立的第三笔订单复验。生成的 `available_parts` 可以交给另一个客户端单独运行。整个演示只需要 Node.js 20.19+ 和 npm，无需浏览器或模型密钥。

```sh
npm ci --ignore-scripts
npm run studio -- --out .any2mcp/workshop
```

打开 `.any2mcp/workshop/index.html`，切换 10 笔新订单，或选一件商品观察它能否区分标价、门店价和网售价。真实客户端已经在生成页面前跑完实验。回放页本身离线工作。试用单项任务可查看 `tasks/available_parts/mcp.json`。同目录树根部的 `studio.json` 另有学习和新建文件权限，仅适合受信客户端。

| 进一步实验 | 看点 |
| --- | --- |
| `npm run studio:catalog -- --with-office --out .any2mcp/commands` | 从本机通过验证的程序中选择。测试机上有 63 项操作，生成的去重工具仅获得 `sort` 权限。[依赖](docs/kit.md) |
| `npm run challenge` | 两条样例指向三个可能答案，系统会[推荐下一条值得核实的输入](docs/challenge.md) |
| `npm run rpc` 和 `npm run wasm` | 分别从 [OpenRPC](docs/rpc.md) 文档导入本机查询、从[受限数字插件](docs/wasm.md)学习计算 |
| `npm run interop` | 库存接口切换传参方式后，[复验两项任务](docs/refresh.md)。计算插件变化时检查独立查询能否继续工作 |

## 一次生成六个可调用的任务

运行下面的命令，可以得到统一 MCP 配置、每个任务的独立配置和离线回放页。它使用本机命令、Vim、SQLite 及 TSV，包含清单去重与统计、数值排序、中文简化、零件编号整理和两种馆藏查询。需要兼容的本机程序，详见[依赖和输入示例](docs/portfolio.md)。

```sh
npm ci --ignore-scripts
npm run workbench -- --out .any2mcp/workbench
```

打开 `.any2mcp/workbench/index.html` 查看 60 条新输入的回放。在 `bundle/gateway.json` 核对本机路径、授权和版本后，可用一个 MCP 服务访问六项任务。每次调用都会重新核对具体任务的版本，底层操作保持私有。仅需部分功能时可以单独取用各任务的配置。

## 运行演示

需要 Node.js 20.19+、npm 和桌面版 Google Chrome。基本演示无需 Pandoc。组合演示需要 PATH 中的 Pandoc 以及 tr、wc。

```sh
npm ci --ignore-scripts
npm run demo
```

没有本机 Chrome 时，可以在安装 npm 依赖后运行 `npx playwright-core install chromium`，然后在当前终端执行 `export ANY2MCP_BROWSER=chromium`。使用可见的示范窗口需要图形桌面。

演示启动两个本地 HTTP 服务与一个临时浏览器，自动演示一次提交，从 OpenAPI 文档导入标题工具，并用官方 SDK 客户端启动独立的 stdio MCP 服务。最后一步从笔记服务独立读回数据，确认原示范之外仅增加了指定的一条笔记。

```text
1. Learned save_note from a live form submission and make_title from OpenAPI.
2. MCP tools: make_title, save_note
3. Tool result: { confirmed: 'Reading · 分布式系统' }
4. Independently read back the demonstration and exactly one new note. PASS
```

若要在仓库之外使用 CLI，可运行 `npm run pack:local` 生成私有安装包，或用 `npm run test:package` 做一次隔离安装、调用与验证。安装包包含运行时及 macOS 示例助手，不包含个人清单、请求日志或本机程序。详见[安装指南](docs/installation.md)。

## 把工具包导出为可搜索的配置目录

如果希望直接挑选工具，可以在仓库根目录执行以下命令。先确保本机程序和 PATH 来源可信。需要同时检查 LibreOffice 时在第二行末尾添加 `--with-office`。

```sh
npm ci --ignore-scripts
npm run profiles -- --out .any2mcp/profiles
```

打开 `.any2mcp/profiles/index.html`，按中文用途、程序名或参数查找。每份配置只允许一个操作，导出时单独启动 MCP 客户端检查指纹、权限和工具名称。文件包含本机绝对路径，保留在原目录，审核后再选取所需条目。不会改动已有客户端。参见[导出说明](docs/kit.md)。

## 让系统自己选工具

本版可以在明确授权的目录里尝试多个工具。提供几组业务输入输出即可，不需要预先指定调用哪个工具或怎样传值。[选择和批量生成指南](docs/generate.md)介绍了任务格式、调用上限和授权方法。

| 演示 | 实际工作 |
| --- | --- |
| `npm run dispatch` | 从静态网页自动识别订单查询，联接 CSV 物料清单和真实 Vim，用 3 个角色生成 `packing_slip`。核对 10 个新订单，并检查源文件变化。需要浏览器和兼容的系统 Vim |
| `npm run benchmark:discover -- --with-office` | 在本机可验证的命令中搜索一个能复现示例的操作，再用 20 组新输入测试。没有安装 LibreOffice 时省略 `-- --with-office` |
| `npm run portfolio` | 三个任务共用 API 和本地快照。模拟接口升级，检查影响到的任务与输出，再更新运输表、恢复原版并核对结果。见[整包维护](docs/portfolio.md) |
| `npm run refresh` | 模拟 API 投影变更和网页按钮移位，定位中断步骤，分别重新学习，复验新版本。原版本保持不变。见[升级与回归](docs/refresh.md) |

也可以单独运行 `npm run site`、`npm run dataset` 或 `npm run vim`。`npm run cards`、`npm run sqlite` 和 `npm run vim-chain` 分别验证网页卡片、SQLite 离线导出和连续两步编辑。这些演示只接触自建网站、合成样本和当前机器上明确支持的程序。`generate --discover` 的候选可以收到任务样例和中间数据，限于已审核、无副作用的操作与非敏感输入。

## 从几组样例生成 MCP

`npm run generate` 会启动一个本地库存服务和网页计算器。只告诉生成器候选来源和几组期望结果，它会尝试不同的参数组合，找到唯一匹配训练数据的最短流程。最后将流程作为 `remaining(shelf, reserved)` 交给真实 MCP 客户端。

```text
货位 shelf ──► 库存查询 ──► 商品名 item
                    └──► 数量 quantity ──► 网页计算器 ──► 余额 balance
预留量 reserved ────────────────────────────┘
```

两个工具的参数名不同，示例没有预先写好调用顺序。先用独立样例复验，再用十个新货位核算结果。网页出现变化后，原工具会停止。

要在本机保留一组免浏览器的工具，可以用下面的命令。需要 `sort`、`cut` 和 `wc` 通过本机检查。前一步发现软件，后一步学习“按成绩排序”和“清单去重并统计”两个任务。只在可信程序上使用非敏感样例。

```sh
node dist/cli.js learn-packs --tools .any2mcp/programs
node dist/cli.js generate examples/generate/scores.json examples/generate/review.json \
  --tools .any2mcp/programs --allow-pack cut --allow-pack sort --allow-pack wc \
  --confirm-samples --out .any2mcp/review
```

检查 `.any2mcp/review/report.json` 中的步骤与各角色接收的字段。`.any2mcp/review/mcp.json` 只包含这两项任务的启动配置。每项任务独立运行，固定流程和所选工具的版本。[生成、复验和批量发布指南](docs/generate.md)

| 还可以接入 | 实测方式 |
| --- | --- |
| [网页交互控件](docs/widget.md) | `npm run widget` 从结果推断控件顺序、按钮和显示区域 |
| [GraphQL](docs/graphql.md) | `npm run graphql` 从本地 SDL 编译固定查询，从车次号查站名再查站台 |
| [VS Code](docs/editor.md) | `npm run editor` 从纯文本样例选择编辑动作。需要 macOS 正式版，将短暂打开两个测试窗口 |

## 把接口查询和原生应用合成一个工具

例如只告诉系统目标是计算剩余库存，并提供货位 `aisle` 和预留量 `held`。生成的 MCP 工具 `available_stock` 能自己查库存，再把数量交给另一个角色操作原生计算面板。实际步骤见[库存实验](examples/stock.mjs)。

1. 从两组查询及预期结果推断 JSON 查询参数和嵌套字段，留出一组复验。`npm run json` 单独验证分页、多条与空结果。[JSON 学习](docs/json.md)
2. 在受信任的 AppKit 测试面板上尝试输入框顺序、按钮与输出框的 8 种组合，验证唯一匹配路径。[原生控件学习](docs/native.md)
3. `suggest` 按字段和约束连线，`draft-team` 推导分工与交接，`config --team` 绑定版本。通过客户端用 20 个新货位逐一调用，对照独立计算结果。零匹配和多匹配都会停止。

完整实验要求 macOS、图形会话、Swift 和 macOS SDK。先检查 [StockDesk.swift](examples/native/StockDesk.swift)，再执行 `npm run stock`。学习会在当前用户权限下编译源文件并触发候选按钮。只使用已审阅、仅做纯计算的测试面板。

| 可选实验 | 实际操作 |
| --- | --- |
| `npm run spec` | 将 FastAPI 生成的 OpenAPI 文档导入，连接本地响应示例，按展品编号查询，再用其展馆字段调用另一个工具 |
| `npm run benchmark:api` | 使用 uv 和 Python 3.12 临时启动真实 FastAPI 服务。按文档导入两项 GET，再对默认模式拒绝的数组查询使用样例学习。也可[显式指定唯一键](docs/spec-lookup.md)，逐项验证。[复现说明](docs/spec.md) |
| `npm run native` | 在两种 AppKit 布局上学习大小写转换和库存计算。参见[源码与运行边界](docs/native.md) |
| `npm run team-readback` | 标题生成、日程写入与独立查询由三个 MCP 进程负责。跨客户端重复请求只写入一次。[团队回读](docs/teams.md) |

## 从未专门适配的程序和网站学习

```sh
npm run discover
```

这个演示在本机启动一个展览检索网站，再通过项目开发依赖 Prettier 排版检索结果。最终客户端只调用 `museum_export(keyword)`。过程可以按步骤检查。

1. 浏览器用两个关键词提交同一查询表单，跳转到另一个页面，观察表格结构和返回内容的变化。[跨页检索](docs/search.md)
2. 根据已保存的命令帮助和输入输出样例提议参数。示例程序对照事先审核的选项后，实测四个组合，用第三组样例验证唯一匹配的选项。[本机程序学习](docs/filter.md)
3. 将网页结果的 `rows` 交给排版工具。验证单条、多条和没有命中时的完整输出。[组合请求](examples/suggestions/exhibitions.json)

如果只知道输入和期望输出，也可以让 `synthesize` 在授权的内置工具中试出一条流程。例如[成绩表样例](examples/synthesis/scores.json)只给出原始数据和排好序的分数。程序推导出取第二列，再按数字排序，最后用未参与选择的数据复验。[从样例合成工作流](docs/synthesis.md)

## 批量生成 MCP 工具

如果希望先看看本机有哪些软件可以直接交给 Agent，运行以下命令。它们会用固定样本验证已支持的本机程序，并将清单写入新目录。请确认所用本地程序和 PATH 中的 Pandoc 来源可信。

```sh
npm run build
node dist/cli.js learn-kit --out .any2mcp/kit
node dist/cli.js catalog 'sort read' --tools .any2mcp/kit
node dist/cli.js config --tools .any2mcp/kit --allow-pack sort --only sort_unique
```

本机默认从 22 个程序生成了 59 个可调用条目。使用 `learn-kit --with-office --out .any2mcp/extended` 后，从 23 个程序生成并实测 63 个条目，包括部分功能重叠的 jq 转换。实际结果取决于安装情况。上例的最后一条命令在通过验证的 sort 上只开放去重排序。详见[批量发现与选择](docs/kit.md)。

## 把工作交给多个 Agent

```sh
npm run team
```

[示例](examples/teams/reading-note.json)把标题生成和笔记写入分给两个角色。每个角色单独启动 MCP 进程，研究角色只拿到主题，写入角色接收标题与请求编号。客户端只看到 `reading_note`。示例在重启后重复请求，并从笔记服务核对结果。

`draft-team` 可从工作流自动生成分工和字段交接草案，`team-plan` 检查授权与工具版本。`config --team` 发布组合工具。若希望各 Agent 自行调用基础工具，`agent-config` 能分别生成它们的客户端配置。详见[角色授权、交接与直接调用的差别](docs/teams.md)。

| 其他演示 | 验证内容 |
| --- | --- |
| [`npm run office`](docs/office.md) | 使用本机 LibreOffice Writer 和 Calc 转换文本与盘点表，核对导出结果 |
| [`npm run journey`](docs/journey.md) | 从两次真实预约学习填写、预览、确认和回执，在本地测试站验证重试 |
| [`npm run repair`](docs/repair.md) | 让网页更换按钮和表头，核对训练和留出样例，在新目录生成兼容原字段的修复候选 |

## 从目标自动组合工具

```sh
npm run lifecycle
```

给定输入 `topic` 和目标动作 `save_note`，程序会找到能将 `topic` 转为 `title` 的 `make_title`，校验字段和依赖关系，再将两个工具封装为 `reading_note`。实验还会核对真实 REA 导出的[声明证据样本](docs/rea.md)、比较工具版本和检查回滚副本。最后客户端传入三个新主题，实验独立读回三条笔记。生成建议本身不会执行写入。

## 从两个网页学会按编号保存书名

```sh
npm run books
```

客户端调用一次 `save_book(code, requestId)`。Any2MCP 根据[馆藏表格](docs/table.md)的表头确定输入与返回字段，按编号读取书名，再将书名填入另一个网页的笔记表单。演示会重启 MCP 服务并发送相同的请求，服务返回上次的确认记录。最后两本不同的书只产生两条新笔记。详见[请求日志](docs/journal.md)。

## 从多个软件生成一个工具

```sh
npm run showcase
```

客户端只能看见一个 `schedule_session`。它收到 Markdown 标题、主讲人和活动分类，内部执行下图中的四项操作。整个示例在临时目录完成，不改变现有 MCP 客户端配置。

```mermaid
flowchart LR
  A[Markdown 标题] --> B[Pandoc 转纯文本]
  B --> C[wc 统计词数]
  D[主讲人] --> E[tr 合并空格]
  B --> F[网页日程工具]
  E --> F
  G[活动分类] --> F
  F --> H[返回确认标题与词数]
  C --> H
```

网页操作从两次示范中学习。第二次示范帮助区分第一次示范中恰好相同的标题与主讲人。实际调用时浏览器依次填写两项文本、选择分类、预览、确认，刷新后检查结果。最后再通过独立日程接口读回全部字段。

| 想做什么 | 命令或指南 |
| --- | --- |
| 从命令帮助和输入输出推导程序参数 | [配置草案与试运行](docs/filter.md) |
| 学习从查询表单到结果页的流程 | [多页面检索](docs/search.md) |
| 从输入输出推导一条执行路径 | [流程合成](docs/synthesis.md) |
| 独立核对应用中的实际记录 | `npm run readback`，见[写入前后核验](docs/readback.md) |
| 按编号查找网页中的一行 | [表格学习](docs/table.md) |
| 发布前检查同一输入是否仍返回预期值 | [只读回归检查](docs/verification.md) |
| 防止断线重试造成重复写入 | [请求日志](docs/journal.md) |
| 审核接口声明 | [REA Evidence 与 OpenAPI](docs/rea.md) |
| 解析未知命令的帮助或验证已支持的程序 | [帮助学习](docs/help.md) |
| 从输入和目标生成流程 | [自动编排](docs/suggest.md) |
| 软件升级后比较清单和回滚 | [版本维护](docs/maintenance.md) |
| 示范多步任务 | `npm run planner` 后按终端提示操作，见[多步网页学习](docs/flows.md) |
| 从本机程序批量生成工具 | `node dist/cli.js learn-packs --tools .any2mcp/cli`，见[20 个程序的候选工具](docs/toolpacks.md) |
| 读取 macOS 应用声明、验证原生控件 | [桌面应用](docs/desktop.md) |
| 将一次输入传给多个工具，或只向客户端交付组合工具 | [工作流](docs/workflows.md) 与[日程示例](examples/workflows/schedule-session.json) |
| 用独立维护的网页检查泛化 | `npm run benchmark:web`，首次下载固定版本的示例代码，见[外部基准](docs/flows.md#外部基准) |

## 亲自示范一次

在第一个终端运行 `npm run lab` 并保持它开启。它会生成包含实际端口和目录的命令。在仓库根目录打开第二个终端，按需使用这些命令。

1. 执行 `import`，从 [OpenAPI 示例](examples/titles.openapi.json) 读取 `make_title` 的参数和响应契约。
2. 执行 `teach`。看到终端的 Ready 后，在 Chrome 窗口输入测试标题，点击一次 **Save note**。示范会实际新增一条测试记录。工具名取自表单名称，确认字段取自提交后唯一与输出匹配的输入。可用 `--name` 和 `--match` 显式指定。
3. 执行 `inspect` 审查两份 JSON 声明。检查目标、字段、来源、结果条件和已知限制。示范输入不会写到声明中。
4. 执行 `pipe`。它先调用 `make_title`，将返回的 `title` 传入 `save_note`。打开第一个终端打印的笔记地址即可看见记录。
5. 用 `config` 输出带绝对路径的 `mcpServers` 配置。支持该格式的客户端可以使用这个条目。其他客户端可使用同样的 `command`、`args` 和可选的 `env`。客户端会自行启动 `serve`，直接运行 `serve` 会等待标准输入。

实验数据保存在内存中。停止实验后数据消失，下次启动可能会换端口，需要生成相应配置。工具清单保留在本地的 `.any2mcp/`，同名文件不会被覆盖。

## 接入一个真实的 CLI

已安装 Pandoc 时，从仓库根目录执行以下命令。它们只需要 Node、项目依赖和 PATH 中的 Pandoc。

```sh
npm run build
node dist/cli.js learn-pandoc --tools .any2mcp/pandoc
node dist/cli.js list --tools .any2mcp/pandoc --allow-pandoc
node dist/cli.js call pandoc_gfm_to_plain '{"text":"## Hello **MCP**"}' --tools .any2mcp/pandoc --allow-pandoc
node dist/cli.js config --tools .any2mcp/pandoc --allow-pandoc
```

本机支持并通过试转时，第三个 CLI 命令返回 `{"text":"Hello MCP"}`。如需连接网页，在实验打印的同一工具目录下执行 `learn-pandoc`，把 `pipe` 的源和目标改成 `pandoc_gfm_to_plain.text save_note.title`，输入改为 `'{"text":"## Hello **MCP**"}'`，并添加 `--allow-pandoc`。完整案例见[跨软件测试](test/pandoc.test.mjs)。

## 支持的范围

| 来源 | 当前可以学习的能力 | 约束 |
| --- | --- | --- |
| [网站能力发现](docs/site.md) | 识别指定静态页面上的可见表格、[键值卡片](docs/cards.md)和唯一查询键，报告可后续示范的操作 | 同批 1 至 8 个明确指定的同源页面，发现阶段不执行脚本、不跟随链接 |
| [结构化文件](docs/dataset.md) | CSV、TSV、JSON 对象数组、[简单 XLSX](docs/xlsx.md)、[单表 ODS](docs/ods.md) 和 [SQLite 单表快照](docs/sqlite.md)自动推断唯一键，按键查询指定列 | 受审小型文件，按内容与格式授权，文件变化即停止 |
| [Vim](docs/vim.md) | 从 15 个固定文本动作中学习单步或[两步序列](docs/vim-chain.md) | 已在 macOS 系统 Vim 实测，必须通过独立输入管道探针 |
| [网页小工具](docs/show.md) | 试验输入顺序、可见按钮与输出的组合，或示范数字框和固定单选菜单 | 已审阅的单页本机纯计算工具，文档或控件结构变化时停止 |
| GraphQL | 从 SDL 离线生成固定查询，支持受限输入对象和标量、枚举及根列表 | 本机可信只读服务，拒绝写入、订阅与部分响应 |
| VS Code | 从纯文本样例推断已支持的内置变换 | macOS 正式版，临时测试窗口与临时文件 |
| 跨页填写 | 从 2 至 6 组样例学习 GET 预览、POST 确认与回执 | 同源三页静态表单，预览参数进入 URL，每组示范会尝试真实写入 |
| [Calc](docs/calc.md) | 固定模板运算，独立核对定点数结果 | 受信任的 macOS LibreOffice，临时配置和禁网，限数字输入 |
| [系统单位换算](docs/units.md) | 验证固定方向，比较有歧义的单位 | macOS Darwin units，限受支持的正十进制数 |
| LibreOffice | 文本转 HTML、文档统计、TSV 转 CSV 和 HTML | 固定转换，临时独立配置，不接触已打开的文档 |
| 跨页检索 | 通过两次原生 GET 表单提交学习同源结果表 | 只读静态 HTML，结果为字符串字段和 JSON 数组文本 |
| 网页表格 | 指定表头或[用样例推断](docs/table-examples.md)表、键与输出列，支持中文 | 本机静态 HTML，最多 16 列和 1000 行数据，读取时重新验证 |
| 网页示范 | 单页表单的必填文本、长度、按钮与确认字段 | 单个带 aria-label 的 form 和 output，每个文本框有 label 和 name，提交后同页 output 精确显示一个输入值 |
| [示例 JSON 查询](docs/json.md) | 用户指定的 GET 地址、参数别名、嵌套字段、列表和数字分页 | 需要多组变化样例和独立复验，明确页长与行键，最多 100 条，序列化输出上限 4096 字符 |
| [本机 MCP 服务](docs/peer.md) | 读取已审核服务的工具列表，从示范与留出样例验证单个操作 | 仅接受受信任的单文件 SDK 服务与受限导入。`--allow-peer`、`--allow-peer-tool` 分别绑定文件和别名 |
| [语言服务器](docs/lsp.md) | 按语言协商格式化、文档符号与折叠范围 | 已核实的 VS Code 版本与文档子集，按语言 `--allow-lsp` |
| [ICU](docs/icu.md) | 验证已注册的转换标识、固定样例和独立输入 | 已审阅子集，`--allow-icu` 授权，可用 `--only` 选择单项 |
| [OpenRPC](docs/rpc.md) | 从本地文档选取 JSON-RPC 2.0 方法，按名称或位置传值 | 仅限核实过的本机只读方法，同时传 `--allow-origin` 和 `--allow-rpc` |
| [WebAssembly](docs/wasm.md) | 从多组样例定位数值导出函数和实参次序 | 仅限已审阅的无导入整数算术子集，按文件 `--allow-wasm`，运行时复核 |
| [扩展 OpenAPI](docs/spec.md) | 从 3.0 / 3.1 JSON 文档导入带路径参数、必填查询参数和嵌套对象的 GET，可选[数组按键查行](docs/spec-lookup.md) | `import-spec` 只支持有限类型与本地引用，逐项报告拒绝原因，默认离线导入，[示范模式](docs/spec-examples.md)只读取逐项批准的 GET 数组 |
| 原生测试面板 | 学习 Swift AppKit 控件间的输入顺序、动作和读数 | 需提供并逐次批准测试源码，不访问其他应用或既有窗口 |
| 原有 OpenAPI 3.1 JSON | 有 operationId 的 GET，必填字符串查询参数和固定 JSON 对象响应 | 仅支持[示例](examples/titles.openapi.json)覆盖的严格子集，不含引用、鉴权、模板路径和嵌套响应 |
| Pandoc | 根据已安装版本列出的读写格式，逐项试转 CommonMark、GFM、Markdown 和 HTML 到纯文本 | 专用适配器，仅允许文本输入，无文件名、命令参数或自定义可执行文件 |
| 多步网页 | 从 1 至 8 次示范对齐文本、下拉选择、按钮和回车 | 同一文档，最后一次动作最多一个 POST，结果是一个可唯一匹配的文本值 |
| 本机工具包 | 以 20 个程序的 42 项预设操作为候选，逐项实测后生成 MCP | 数量取决于平台和安装情况，未开放任意命令 |
| CLI 帮助 | 从本地帮助文本提取候选、选项和枚举，绑定 jq 与 Python json.tool | `learn-help` 对未知程序只列候选，纯文本程序可进一步做样例学习 |
| 文本程序 | 选项草案、样例学习和独立复验，无需为程序编写专用模块 | 只允许可信程序及人工审阅的有限选项组合，标准输入输出，不提供系统沙箱 |
| [macOS 窗口](docs/desktop-live.md) | `live-desktop` 读取原生控件和结果，按授权生成操作工具 | 只启动指定测试应用的新实例，不接管现有进程 |
| 桌面元数据 | 原生示例程序的控件与已指定 macOS 软件的声明 | `learn-desktop` 只对 MeasureDesk 操作按钮，外部应用只读元数据。自有测试面板使用 `learn-native` |
| 工具协作 | 单字段 pipe 或最多 64 个步骤的依赖图，支持将整个流程编译为 MCP 工具 | 工作流按依赖顺序执行，仅末步允许一次显式授权写入 |

网页和 API 仅接受自己拥有或明确获准操作的本地测试应用，地址限定为 `http://127.0.0.1:端口`，端口至少 1024。不要使用敏感数据。项目不会读取现有浏览器档案，也不支持任意网站登录、任意桌面软件控制或自动安装外部分析引擎。

## 权限和失败处理

- 运行时只注册明确授权的来源。用 `--allow-filter` 指定已审阅的本机程序配置。用 `--allow-pack` 或 `--allow-help` 选择程序，用 `--allow-desktop` 指定完整应用 ID，用 `--allow-native` 提供审核过的 Swift 源码，用 `--allow-dataset` 选择数据文件，用 `--allow-vim` 开启受限文本编辑，用 `--allow-editor` 授权临时 VS Code 实例，用 `--allow-office` 开放已验证的 LibreOffice 操作。重复传入 `--only 工具名` 可进一步限定工具范围。网页写操作还需 `--allow-write 工具名`。授权覆盖该服务的整个生命周期，客户端调用时不会再次弹窗。只读工具也需要确认目标服务可信。
- `--readback` 将目标写入和另一个只读查询包装为一个工具。首次提交前先确认主键不存在，提交后再比对指定字段。存在冲突时不会覆盖已有记录。
- 使用全新的浏览器上下文，限制同源请求。目标网页本身仍能执行逻辑，运行时不提供系统级沙箱。只加载自己审查过的清单，配置文件和终端历史可能含本机路径或参数。
- `PRECONDITION_FAILED` 表示执行器在尝试提交前停止。遇到 `OUTCOME_UNKNOWN` 或客户端断连，应先到目标应用核对结果。重复调用或手动重新示范可能再次写入。可在服务启用 `--write-journal`，为重试复用同一个 `requestId`。日志无法覆盖其他客户端独立发起的写入或撤销已经发生的操作。
- 检查表单回显只能证明页面给出了对应反馈。独立读回才能证明业务状态正确。本项目在测试应用中额外做了读回。

运行 `npm test` 执行编译与测试，运行 `npm run check` 检查格式。外部工具、macOS 和图形环境相关测试会根据本机可用条件运行或标注跳过。仓库保持私有，npm 包禁用发布。
