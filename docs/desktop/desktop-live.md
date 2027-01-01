# 从应用窗口生成 MCP Server

`live-desktop` 从新窗口的辅助功能树识别控件，生成可通过 stdio 连接的 MCP 服务。AI 可以读取窗口、选择已授权工具并根据回读继续操作。只使用可信应用和非敏感测试数据，窗口文字、控件值与参数都可能出现在模型输入和记录中。

## Linux 虚拟桌面

先完成[仓库构建](../../README.md#从桌面软件开始)。以下示例在本机 Docker 中运行真实 GTK 和 Qt 应用，无需操作宿主桌面。先审阅 [Dockerfile](../../examples/desktop-live/Dockerfile)。构建时需要联网，运行时指定本机镜像的完整 ID，禁用网络，不挂载宿主目录。

```sh
docker build -t any2mcp-gtk:0.40 - < examples/desktop-live/Dockerfile
IMG=$(docker image inspect --format '{{.Id}}' any2mcp-gtk:0.40)
```

不知道该选哪种学习方式时，运行 `npm run connect -- /usr/bin/mousepad --auto --linux-image "$IMG"`。输入 `OPEN`，程序会在新实例中比对窗口，读取菜单标题，最多查看一个可确认的编辑菜单。无需模型或示范。也可在[安装目录](../installation.md#从-linux-窗口生成工具)用 `any2mcp connect`。

- [计算器和编辑器](#无需示范的操作发现)列出建议按键或命令。没有可识别的编辑菜单时，仍会检查是否只有一个可写的空白正文。
- [独立设置](#独立设置)会列出开关和有界整数，也可以识别[互斥选项与增减按钮](#互斥选项与增减按钮)。核对初始值、试验值及范围后，输入 `TRIAL` 逐项试写和复原。
- [联动表单](#从字段变化发现工具)先展示样本，输入 `PROBE` 后才试写。核对候选工具后，输入 `TRIAL` 允许重复试验。没有建议或放弃试验时只提供读取。

若想手选单个控件，可先试用 Mousepad。

```sh
node dist/cli.js analyze /usr/bin/mousepad --linux-image "$IMG"
npm run connect -- /usr/bin/mousepad --linux-image "$IMG"
```

1. `analyze` 只检查系统登记与程序摘要。支持 `/usr/bin` 下直接安装、由系统所有的 ELF 应用。只接受能直接启动的[桌面入口](https://specifications.freedesktop.org/desktop-entry/latest/exec-variables.html)，不执行登记文件中的命令行。允许登记时附带 [Qt 标题](https://doc.qt.io/qt-6/qguiapplication.html)占位符 `--qwindowtitle %c`，启动不传参数。
2. `connect` 输入 `OPEN` 打开新实例，查看只读预览。核对 `Document` 后输入它的编号，再用 `TRIAL` 同意实际试写。按提示回车只生成服务。导入输出的 `mcp.json` 后，客户端可使用 `desktop_set_document` 填写空白文档，再用 `desktop_read` 核对。断开后文档丢弃。
3. [Linux 桥](../../runtime/linux/Session.py)通过 [AT-SPI2](https://gnome.pages.gitlab.gnome.org/at-spi2-core/libatspi/) 读取单窗口。每次连接都会新建 [Xvfb 显示](https://manpages.debian.org/bookworm/xvfb/xvfb-run.1.en.html)和 [D-Bus 会话](https://manpages.debian.org/bookworm/dbus-daemon/dbus-run-session.1.en.html)。本机 Linux 普通用户装齐镜像中的依赖后可去掉 `--linux-image`。此时程序可能访问本机文件和网络。

[手选控件](../installation.md#从-linux-窗口生成工具)需绑定预览摘要，明确指定最多 16 个工具。普通控件的两轮试验按指定顺序执行，只有能重复观察到变化的控件才会发布。按键顺序会影响结果。默认不读取菜单。`--menus` 只列名称，`--menu Edit` 只检查指定分支，按完整路径选取操作。可试用撤销和重做等最初禁用的命令，需要先选能启用它的动作。只在可丢弃的环境试用。菜单名无法保证动作无副作用。暂不接管现有窗口或原地保存文档。

### GNOME 计算器和编辑器

```sh
docker build --target drafts -t any2mcp-gtk:drafts - < examples/desktop-live/Dockerfile
EDIT=$(docker image inspect --format '{{.Id}}' any2mcp-gtk:drafts)
npm run connect -- /usr/bin/gnome-calculator --auto --linux-image "$EDIT"
npm run connect -- /usr/bin/gedit --auto --linux-image "$EDIT"
```

分别用 `OPEN` 预览并用 `TRIAL` 试验。计算器只试同一面板内的数字、四则运算和等号，每次比对实际按键、历史算式、历史答案和主显示。gedit 只给未命名空白文档试写。标题、文档名应同时出现星号，标题栏按钮必须保持不变，不能调用保存或打开。仅确认了英文 `Untitled` 布局。按[自动传值](#自动把结果写入另一款软件)组合两端时使用 `"$EDIT"`，同一镜像可省略 `--with-linux-image`。

也可用 `--target panels` 构建另一个镜像，按上方方式取其 ID 为 `PANELS`，将应用名分别换成 `qalculate-gtk` 和 `gnome-text-editor`。前者交叉核对按键、选中的表达式、屏幕公式和绘图区的整数结果。后者只试写英文 `New Document` 空白草稿，逐次核对标题和分组。只接受最多 100 个 UTF-16 码元的字母数字、单空格或换行分隔的词组及六位十六进制颜色码。

### Qt 应用

运行下方命令，用 `TRIAL` 试算。将 `kcalc` 换成 `featherpad` 可试验编辑器操作。换成 `color-picker` 时，先用 `PROBE` 探测表单，核对两组建议后再输入 `TRIAL`。

```sh
docker build --target qt -t any2mcp-qt:0.55 - < examples/desktop-live/Dockerfile
QT=$(docker image inspect --format '{{.Id}}' any2mcp-qt:0.55)
npm run connect -- /usr/bin/kcalc --auto --linux-image "$QT"
```

镜像中的 `xprop` 在独立 Xvfb 内公布当前会话的[辅助功能总线地址](https://raw.githubusercontent.com/qt/qtbase/5.15/src/platformsupport/linuxaccessibility/dbusconnection.cpp)。预览时不展开 Qt 弹出菜单，执行时只选指定菜单下能核验的直接命令。Color Picker 的两个同名文本框列在 `passive` 中，可随试写联动，不用作输入或结果。它的 Sat 和 Val 上限为 255，输入 210、153、204 可从 HTML 字段读回 `#528fcc`。

**独立对话框**　针对把非模态对话框作为唯一主窗口的 Qt 程序，仅试写有明确标签的有界数值。文本框只读，不开放按钮或菜单。用 [DIALOGS 镜像](../validation.md#桌面软件)试用 `npm run connect -- /usr/bin/kcolorchooser --auto --linux-image "$DIALOGS"`。依次核对 `OPEN`、`PROBE` 和 `TRIAL`。可把生成的 RGB 工具与同一镜像的 Pluma 大写工具[组合](#把两次传值合成一个工具)。

## 按目标生成多个工具

先准备上面的 `IMG` 和[本机模型](live-agent.md#1-启动本机模型)。每个 `--suggest` 描述一项任务，最多四项。无需指定菜单、字段名或学习方式。

```sh
npm run connect -- /usr/bin/pluma --linux-image "$IMG" \
  --suggest '把整篇文档的英文字母全部转为大写' \
  --suggest '把整篇文档的英文字母全部转为小写' \
  --endpoint http://127.0.0.1:18742 --model local-operator
```

1. 输入 `OPEN`。模型只收到目标、可用控件的标签、类型、数值范围、运算说明和菜单名。每个目标至多进一步查看一个菜单分支。预览不传字段值，未匹配整组目标时只开放 `desktop_read`。
2. 两项都应先填入 `Document`、选择 `Edit › Select All`，再分别执行 `Change Case › All Upper Case` 和 `All Lower Case`。确认所有动作都可在临时窗口中反复执行后输入 `TRIAL`。若有不符，直接回车保留只读服务。
3. 生成后可输入“把英文全文 Spring tide 改为全部大写”，让同一模型选工具，核对回读 `SPRING TIDE`。此时模型可见调用参数和界面结果。直接回车则仅生成配置。通过 `mcp.json` 连接后，工具运行和切换无需模型。`desktop_read` 和 `live://session/export/txt` 只返回最近一项已核验结果。

同一入口可识别独立结果字段、原字段变化和计算器的两数运算。比如在 [Gcolor3](#从表单生成多参数工具) 分别要求 HSV、RGB 转颜色代码，两项可以共享输出、接受不同参数。这里的表单工具名还会标识输入字段，预览看 `suggestions.plans[].name`，生成后以 `actions` 为准。计算器每项只授权数字、一个运算符和等号。最多试用 16 个不同控件。任一项试验未通过，整组不发布。通过重复试验的动作仍须另行验证业务含义。

直接使用 `live-desktop` 时，先以 `--suggest`、模型参数和 `--confirm-open` 生成只读预览。核对 `report.json` 中 `suggestions.plans` 的顺序和 `identity.candidates` 中的完整标题。保持应用和镜像不变，改用新输出目录与 `--apply-suggestions <预览目录/report.json> --approve-suggestions <suggestions.approval> --confirm-open --confirm-edit --confirm-trials`。此步不再使用模型。`identity.batch` 按目标顺序保存试验依据。

## 独立设置

准备 [FORMS 镜像](../validation.md#桌面软件)，运行 `npm run connect -- /usr/bin/gucharmap --auto --linux-image "$FORMS"`。输入 `OPEN` 预览。只想查找设置时，把 `--auto` 换成 `--discover-settings`。

核对 Bold、Italic 和 Font Size 后输入 `TRIAL`。[生成器](../../src/live/desktop-settings.ts)在两个新实例中逐项改变设置、独立回读、恢复初值。最多试验八项。若其他可见状态改变或整组无法复原，停止发布。窗口恢复不能证明外部状态没有变化，仍需使用可丢弃的实例。

连接 `mcp.json` 后，让 AI 把字号调到 34，开启粗体，保持斜体关闭。工具 `desktop_set_font_size` 接受 5 至 400 的整数，`desktop_set_bold` 和 `desktop_set_italic` 接受布尔值。用 `desktop_read` 核对三项。同值请求不会再次操作，重连时不重放试验。

### 互斥选项与增减按钮

```sh
docker build --target stepper -t any2mcp-stepper:0.59 - < examples/desktop-live/Dockerfile
STEP=$(docker image inspect --format '{{.Id}}' any2mcp-stepper:0.59)
npm run connect -- /usr/bin/gnome-metronome --auto --linux-image "$STEP"
```

输入 `OPEN` 核对四个拍号和 `Increase BPM`、`Decrease BPM`。输入 `TRIAL` 后，[增减试验](../../src/live/desktop-stepper.ts)核对步长并复原。[选择试验](../../src/live/desktop-choice.ts)依次选遍其余拍号并复原，再换拍号、加一步、恢复拍号、减一步。两项试验各在两个新实例执行。每个动作独立回读，窗口中其他状态必须保持一致。

让 AI 把拍号改成 3/4，速度改成 104 BPM。`desktop_select_time` 接受原始选项名，如 `3/4 Time`。`desktop_set_bpm` 接受距初值最多 12 步的整数，本例为 88 至 112。用 `desktop_read` 核对两项。换用 `--discover-stepper` 可只授权调速。两种服务均不开放播放。

只识别一组同级的 2 至 6 项，必须恰好选中一项。普通切换按钮还要有共同词尾。[GTK 4 的可交互状态](https://github.com/GNOME/gtk/blob/4.18.6/gtk/a11y/gtkatspicontext.c#L204-L211)沿父级逐层复核。试验只覆盖有限组合，运行中读数偏离预期时关闭会话。

## 从字段变化发现工具

适用于改动输入后自动更新结果的窗口。先准备[含 Gcolor3 的 FORMS 镜像](../validation.md#桌面软件)，运行 `npm run connect -- /usr/bin/gcolor3 --linux-image "$FORMS" --discover-fields`。发现过程无需模型、示范或颜色换算规则。

1. 输入 `OPEN` 核对七个数值框及各自的三个样本。仅对可信且可丢弃的窗口输入 `PROBE`。这会实际写入字段。三轮试验逐项改变输入，第二轮反向。第一轮无影响、反向后产生影响的字段在末轮后移。每轮在两个新实例中重放。此时服务仍只提供 `desktop_read`。
2. 核对两组候选。Blue、Green、Red 和 Hue、Saturation、Value 都会影响 Color Name，Opacity 仅改变数值镜像。输入 `TRIAL` 后，程序另开实例，分别核对单项影响和新的组合。两次确认时直接回车都可保留只读服务。
3. 用生成的 `mcp.json` 连接。传入字符串参数 `red=13, green=82, blue=174` 应得到 `#0d52ae`。同一连接换用另一项工具，传入 `hue=210, saturation=60, value=80` 应得到 `#528fcc`。可用 `desktop_read` 复核最近一次结果。

[探测](../../src/live/desktop-field-probes.ts)只试写空白文本和有界整数，最多 8 个输入、16 个可观测字段，不点按钮。[分组](../../src/live/desktop-field-groups.ts)排除直接回显和彼此改写的输入，优先使用无需试写的结果字段，最多建议四组，每组一至三个输入。有限样本可能漏掉条件依赖或多解，仍需人工核对业务含义。[安装版命令](../installation.md#从-linux-窗口生成工具)也可分步执行。

## 无需示范的操作发现

`--discover-operations` 从可见控件推荐试验范围，不需要填写示范、操作步骤或控件编号。输入 `OPEN` 后核对每个完整标题和理由。确认所有建议控件可安全反复试验，再输入 `TRIAL`。没有建议或直接回车时保留只读服务。非交互方式见[安装版命令](../installation.md#无示范生成一组操作)。

```sh
npm run connect -- /usr/bin/galculator --linux-image "$IMG" --discover-operations
npm run connect -- /usr/bin/geany --linux-image "$IMG" --menu Edit --discover-operations
```

[推荐器](../../src/live/desktop-operations.ts)只覆盖以下控件组合。应用名称不参与匹配。程序会多次启动软件，只有实测并校验的操作进入服务。

| 窗口 | 试验和调用范围 |
| --- | --- |
| 数字键盘 | 数字 0–9、可识别的运算键和唯一结束键。用 3 组输入试验候选按键，另用 1 组留出输入复验。`desktop_add`、`desktop_subtract`、`desktop_multiply`、`desktop_divide` 接收 `left`、`right` 两个最多六位的非负整数字符串。除数非零且必须整除。 |
| RGB 数值框 | 三个 0 至 255 的 Red、Green、Blue 输入框。试验参数与字段的六种排列。`desktop_rgb_to_hex` 接收 `red`、`green`、`blue` 十进制整数字符串，在两个新进程核对显示值并独立验证颜色。Gcolor3 使用 [forms 镜像](../validation.md#桌面软件)。 |
| 空白文本编辑器 | `--auto` 可自行检查 Edit 分支。手动使用 `--discover-operations` 时要指定 `--menu Edit` 才会在该英文分支中[推荐菜单](../../src/live/desktop-editor-suggest.ts)。按[编辑器验证规则](#从编辑器操作生成文本工具)试验，输入为 `value` 字符串。支持[跨窗口传值](#跨窗口原样传值)与[升级复验](#复验新版编辑器)。 |

`identity.operationProposal` 保存本次审批范围。`identity.operations` 或 `identity.textOperations` 记录通过验证的路径。计算器和颜色工具要求整组任务都能唯一确定，失败时不发布。只能核验展示的结果，无法证明应用没有其他副作用。

## 从控件示范生成任务

把[加法示范](../installation.md#从示范学习桌面任务)存为 `add.json`。使用上面的镜像启动交互接入。

```sh
npm run connect -- /usr/bin/mate-calc --linux-image "$IMG" --learn-task add.json
```

输入 `OPEN`，只选 0 到 9、`add` 和 `result` 对应的编号。核对示范和执行范围，输入 `TRIAL`。在生成的服务中，模型可以直接用两个字符串参数调用 `desktop_task_add`。换成 Galculator 时，将目标改为 `/usr/bin/galculator`，并将示范步骤和选中控件里的 `add`、`result` 换成 `+`、`=`。加号可能不改变显示，系统只把它作为已验证序列的一步，绝不自动重按。

只知道答案时，删除 `add.json` 每条训练记录里的 `steps`，将上面的 `--learn-task` 换成 `--discover-task`。若有建议，输入 `AUTO` 后核对控件、理由和结束键，再输入 `TRIAL` 试用。也可以手选编号，例如在 MATE 中额外授权 `subtract` 测试干扰项。程序将反复试用选中的控件，可能向任意获准字段填写任意参数。只授权可安全重复的动作。其他软件的接入示例见[字号调整](../installation.md#只给输入和期望结果)。

[搜索器](../../src/live/desktop-task-search.ts)按步骤数递增试验，比较每条路径在各组训练中符合预期的读数位置。`identity.task.search.attempts` 保存各步视图摘要及匹配位置，`selected` 指向唯一获选路径。重连时复核搜索记录，不再执行淘汰的方案。Galculator 在按下一运算符时就可能显示结果。确认推荐中的 `=` 为结束键后，搜索只尝试以该键结束的路径。手选模式若多条同长路径都通过，仍报 `DESKTOP_TASK_AMBIGUOUS`，可改用明确的按键示范。

[步骤推断](../../src/live/desktop-trace.ts)只使用获准的控件和训练记录。`report.json` 的 `identity.task` 包含参数绑定、唯一读数位置和双轮视图摘要。[整数校验](../../src/live/desktop-relation.ts)独立检查真实结果。其他操作可显式允许[重复验证](../installation.md#从示范学习桌面任务)，例如在 Pluma 中设置 `Document`、全选、执行 Title Case，或在 Gcolor3 中输入三个颜色分量。示范以明文保存。每次执行另开实例，只授权可安全重复的操作。

用 `live-agent` 连接加法服务和上面的 Mousepad 服务，沿用[跨窗口命令](#跨窗口原样传值)的连接与共享参数，去掉 `--pipe-text`，将目标改为“用第一个软件算 28 加 47，把它返回的数值原样写到第二个窗口”。核对 `desktop.txt` 与 `other-desktop.json` 里 Document 的值是否都是 `75`。

## 从表单生成多参数工具

有独立结果字段时，可让[本机模型](live-agent.md#1-启动本机模型)从控件标签、类型和范围推荐输入与结果。以 [forms 镜像](../validation.md#桌面软件)中的 Gcolor3 为例。

```sh
npm run connect -- /usr/bin/gcolor3 --linux-image "$FORMS" \
  --suggest-form '将色相、饱和度、明度三个数转换成十六进制颜色代码' \
  --endpoint http://127.0.0.1:18742 --model local-operator
```

1. 输入 `OPEN` 只读预览。核对输入依次为 `Hue:`、`Saturation:`、`Value:`，结果为 `Color Name:`，没有按钮。推荐时不传字段值。若建议有误，直接回车退出。
2. 仅在可反复试写的隔离窗口输入 `TRIAL`。生成后用 `mcp.json` 连接，调用 `desktop_form_color_name`，传入 `{"hue":"210","saturation":"60","value":"80"}`。用 `desktop_read` 和 `live://session/export/txt` 核对 `#528fcc`。换成 `300、60、100` 应得到 `#ff66ff`。
3. 检查 `report.json` 的 `identity.form`。程序逐项改变输入，另换一组全新值，每组都在两个新进程中核对窗口和结果。重连后首次调用先复验最后一组，再用新参数执行两次。重复一致只能说明结果可复现，业务含义仍需独立验收。

直接用 `live-desktop` 时，先读预览的 `formProposal`。另起一次生成命令，按顺序用 `--allow-tool` 授权 1 至 3 个空文本框或有界整数控件，末尾可加一个按钮。用 `--discover-form <结果控件名>` 指定单独的读数位置，结果控件不授予写权限。保留同一镜像，提供 `--approve-visible` 和启动、编辑、试验授权。生成和运行均无需模型。

## 从编辑器操作生成文本工具

使用上述镜像，先核对 `Edit` 分支的预览，再按任意顺序选择 `Document` 和 1 至 6 个菜单项。输入 `TRIAL` 后，程序会在多个新实例中反复试写合成文本。只选择你允许反复执行的命令。

```sh
npm run connect -- /usr/bin/geany --linux-image "$IMG" --menu Edit --discover-text
npm run connect -- /usr/bin/mousepad --linux-image "$IMG" --menu Edit --discover-text
```

| 应用 | 除空白文档外，选取 Edit 分支中的菜单项 | 已验证的效果 |
| --- | --- | --- |
| Geany | Commands › Duplicate Line or Selection、Commands › Move Line(s) Down、Format › Increase Indent、Select All、Format › Toggle Case of Selection | 复制首行、首行下移、首行缩进、整篇切换大小写 |
| Mousepad | Duplicate Line / Selection、Move › Line Up、Increase Indent、Convert › Strip Trailing Spaces | 复制末行、末行上移、末行缩进、删除行尾空白 |
| Pluma | Select All、Change Case 下的 All Upper Case、All Lower Case、Invert Case | 大写、小写、逐字母反转大小写 |

[学习器](../../src/live/desktop-text-search.ts)先试单个命令。若发现唯一能稳定全选的命令，再用它复试原先禁用、无变化或只改变一个单词大小写的命令。至少两组样本须符合已知规则，大小写操作另测纯小写和纯大写。以 Geany 为例，全小写会转为大写，混合大小写会转为小写。Pluma 的 Title Case 可用下面的实测试验或[控件示范](#从控件示范生成任务)。

`report.json` 的 `identity.discovery.attempts` 保存试验记录，`identity.textOperations` 列出通过验证的操作和步骤。已有明确顺序时，可改用 `--learn-text` 依次选择空白文档、可选的全选命令和一个变换，查看 `identity.trials` 和 `identity.textOperation`。两种模式都只开放 `desktop_read` 和通过核验的变换。每次调用都会操作实际编辑器并核验全文。可从同一连接的 `live://session/export/txt` 取回最近的已核验结果。

### 按任务描述推荐控件

已有[本机模型](live-agent.md#1-启动本机模型)时，可以只给应用路径和目标。以 Pluma 为例，先准备上面的 `IMG`。

```sh
npm run connect -- /usr/bin/pluma --linux-image "$IMG" \
  --suggest-effects '将整篇文档转换成英文标题大小写' \
  --endpoint http://127.0.0.1:18742 --model local-operator
```

1. 输入 `OPEN`。程序读取窗口，向指定的本机模型发送目标、菜单名、控件标签、类型和数值范围。最多读取一个菜单分支。字段内容和窗口正文不参与推荐。只读服务仅开放 `desktop_read`。
2. 核对 `Document`、`Edit › Select All`、`Edit › Change Case › Title Case`。全部符合预期且可反复试验时输入 `TRIAL`，程序按[字段变化规则](#试验未知命令对字段的影响)试验。直接回车或没有建议时保留只读服务。
3. 生成后回车即可使用 `mcp.json`，服务运行无需模型。也可输入新任务，例如“把 raven creek 转换成标题大小写”，程序将界面数据、工具和结果交给同一模型，用 MCP 操作应用，检查实际回读是否为 `Raven Creek`。

直接调用 `live-desktop` 时，`--suggest-effects` 仅用于只读预览。`report.json` 中的 `effectProposal` 记录所选菜单、字段及命令，可能为空。核对后另用 `--discover-effects`，按建议保留 `--menu`（如有）、逐个 `--allow-tool`，并提供 `--approve-visible` 窗口摘要以及启动、试验和编辑授权。推荐可能选错菜单或方向，不能自动视作授权。

### 试验未知命令对字段的影响

不知道应用会返回什么时，用 `--discover-effects` 指定可反复试验的控件。只在可丢弃的环境中授权没有外部副作用的动作。程序会多次启动应用并实际执行命令。窗口变化无法证明没有其他副作用。

```sh
npm run connect -- /usr/bin/pluma --linux-image "$IMG" --menu Edit --discover-effects
```

输入 `OPEN`，按表中完整名称选择编号，顺序不限。核对范围后输入 `TRIAL`。每次只选一个空文本框或有界整数控件，以及 1 至 5 个按钮或菜单命令。`FORMS` 的构建方式见[验证说明](../validation.md#桌面软件)。

| 程序、镜像与菜单 | 可选的试验范围 | 通过 MCP 传入字符串 `value` 后的回读示例 |
| --- | --- | --- |
| Pluma · IMG · Edit | Document、Select All、Change Case › Title Case | `new day` → `New Day` |
| Geany · FORMS · Edit | Document、Select All、Format › Join Lines | 三行 `甲`、`乙`、`丙` → `甲 乙 丙` |
| Mousepad · IMG · Edit | Document、Move › Word Left、Move › Line Up | Word Left 将 `reading room` 改为 `room reading` |
| Gucharmap · FORMS · View | Font Size、Zoom In、Zoom Out、Normal Size | 放大 `32` 得到 `38.0`，缩小 `29` 得到 `24.0`。Normal Size 恢复固定值，未发布。 |

[学习器](../../src/live/desktop-effects.ts)先试单个命令，只有观察到唯一、稳定的全文选择操作才会组合执行。三个合成输入必须分别产生不同的非空新值，且每组的两次独立试验结果和窗口状态一致。`report.json` 的 `identity.effects` 记录试验、步骤和目标字段。数值变化方向一致时，工具会在 MCP 元数据中声明方向。

生成的 `desktop_effect_*` 工具每次在新实例中运行两遍。新连接首次使用每个工具前会复测已知输入。结果不变、状态不一致或出现相反方向都会停止。`desktop_read` 和 `live://session/export/txt` 返回核验过的字段值。**可重复不代表业务含义正确**，请用新输入独立验收。[跨窗口传值](#跨窗口原样传值)时第一步使用此类工具要选 `--pipe-result`。

### 跨窗口原样传值

启动[本机模型](live-agent.md#1-启动本机模型)，把 `A`、`B` 设为生成的 Geany 与 Mousepad 服务目录，核对两份报告的 `pin` 后执行。

```sh
node dist/cli.js live-agent "$A" --pin "$PIN_A" --with "$B" --with-pin "$PIN_B" \
  --confirm-open --confirm-edit --confirm-share --linux-image "$IMG" \
  --endpoint http://127.0.0.1:18742 --model local-operator --out .any2mcp/lines \
  --goal '请在第一个编辑器中把首行向下移动一行，接着让第二个编辑器将末行复制一次。' \
  --pipe-text 'Moss
Sky
Bay 3'
```

预期 `desktop.txt` 依次是 Sky、Moss、Bay 3 三行，`other-desktop.txt` 还要多一行 Bay 3。

按第一个窗口选择模式。编辑器用 `--pipe-text '原文'`，桌面任务用 `--pipe-result`。在 `--goal` 写明两步操作。例如把 `A` 换成 Galculator 后，可以先算 `26 × 13`，再让 Mousepad 复制末行，得到两行 `338`。更换服务时同步更新指纹和输出目录。

第二步也可以是带参数的任务。例如把 `B` 换成 Gcolor3，指定“把 28 和 47 相加，结果作为红色分量，绿色取 92，蓝色取 203，转换成十六进制颜色”。用[两个镜像](../validation.md#桌面软件)时，录制、组合和手动启动服务都要加 `--linux-image "$IMG" --with-linux-image "$FORMS"`，顺序与应用一致。生成的 `mcp.json` 已包含这两项。

使用 `--suggest` 生成的服务作为第一步时用 `--pipe-result`。同一服务中若有多套参数，模型先选定两项工具，再按选中的参数填写，第二步用 `$result` 标记唯一接收字段。客户端先校验其余参数，再将窗口、操作结果和导出文件一致的全文填入该字段。第二步输入不合规时停止。编辑器只接受 1 至 512 个 UTF-16 码元。交接原文不会发回模型，本地记录含明文。未指定模式时模型可以自由追加步骤。

### 把两次传值合成一个工具

把上面的 Geany 和 Mousepad 示例再运行一次。保持两个操作和接收字段不变，换成三行新文字，用 `--out .any2mcp/lines-check` 保存结果。两次输入、交接全文和最终结果都要不同。也可以用两次 `--pipe-result` 示范。检查两份 `session.json` 中的实际步骤和两个窗口的导出文件，确认允许重放这些样例。

```sh
compose_desktop_example() {
  node dist/cli.js compose-desktop "$A" --pin "$PIN_A" --with "$B" --with-pin "$PIN_B" \
    --linux-image "$IMG" --demo .any2mcp/lines --check .any2mcp/lines-check "$@"
}
compose_desktop_example
```

预览只读本地文件。核对两个程序、操作、输入字段和 `binding` 中的传值方向。把 `approval` 赋给 `PLAN`，再执行以下命令。发布前会用真实 MCP 客户端分别重放两组输入，核对中间状态、操作结果、独立回读和导出文本。

```sh
compose_desktop_example --approve-plan "$PLAN" --confirm-open --confirm-edit --confirm-share --confirm-trials \
  --out .any2mcp/line-service
```

连接 `.any2mcp/line-service/mcp.json`。这个例子的写工具只需第一步的输入，例如传入 `{"value":"North\nStone\n湾 7"}`，应读到 Stone、North、湾 7、湾 7 四行。用 `desktop_read` 重查两侧，或在同一连接取回 `live://session/export/txt`。手动启动组合服务或使用 `live-agent` 时仍须加 `--confirm-share`。

对于 Galculator 和 Gcolor3，核对 `first.text` 传给 `second.red`。调用 `desktop_task_add_then_rgb_to_hex` 时传入 `{"left":"32","right":"77","then_green":"18","then_blue":"147"}`，预期得到 `#6d1293`。客户端将计算器显示的 `109` 填入红色分量，调用方不能覆盖。其余字段通常加 `then_` 前缀，重名或超长时以预览的 `plan.target.parameters` 为准。

也可从两次普通双窗口会话学习“调整设置，再把读数写入空白文档”。用[节拍器](#互斥选项与增减按钮)作为 `A`，在同一个 `STEP` 镜像中[接入 Mousepad 的空白文档](#自动把结果写入另一款软件)作为 `B`。第二个服务只能有一个空白多行控件，不带菜单。沿用[跨窗口命令](#跨窗口原样传值)，将镜像改为 `"$STEP"`，去掉 `--pipe-text` 及其原文。分别要求模型执行以下任务，使用两个新输出目录。

1. 选 6/8 拍，再设为 103 BPM，把读到的两行原样写入第二个窗口。
2. 保持初始拍号，只改到 98 BPM，再把两行原样写入第二个窗口。

核对两次的 `session.json`、`desktop.json` 和 `other-desktop.json`。将 `--demo`、`--check`、镜像和两端指纹换成实际值，按上面的流程预览并批准。至少一次须展示完整顺序，另一次只可省略已在目标值的步骤。新工具接受 `{"time":"3/4 Time","bpm":102}`，应导出 `3/4 Time` 和 `102` 两行。学习[独立设置](#独立设置)时一次只传一个控件，字号输入 `44` 时原样保留读数 `44.0`。

组合限两个服务和一次原样交接。保留两个原服务目录和相同版本的引擎，运行时无需模型或示范目录。0.72 可复核 0.60 至 0.71 的设置示范，须重新生成两端服务。除版本和对应审批摘要外，清单必须一致。Linux 窗口桥摘要变化时请重新示范。

### 自动把结果写入另一款软件

准备[镜像](../validation.md#桌面软件)。以下示例将 Galculator 的实际计算结果原样写入 Geany。无需模型或跨窗口示范。

```sh
npm run connect -- /usr/bin/galculator --auto --linux-image "$IMG"
npm run connect -- /usr/bin/geany --auto-document --linux-image "$STEP"
```

分别输入 `OPEN`，核对操作和样本后用 `TRIAL` 同意试验。将两个服务目录设为 `A`、`B`，将各自 `report.json` 中的 `pin` 设为 `PIN_A`、`PIN_B`。

`--auto-document` 只批准唯一空白正文，不看菜单。可换用 Mousepad 或 [Qt 镜像](#qt-应用)中的 FeatherPad。Geany、FeatherPad 还要检查辅助框和状态栏。每轮试写一行和两行，重复两轮。仅当标题增加前导星号、1 至 4 个辅助框保持空白、写入后的状态仅行数不同才接受。后续按正文行数复核，额外变化会结束会话。证据见 `identity.documentEvidence`。

```sh
compose_report() {
  node dist/cli.js compose-desktop "$A" --pin "$PIN_A" --with "$B" --with-pin "$PIN_B" \
    --linux-image "$IMG" --with-linux-image "$STEP" --discover-result "$@"
}
compose_report
```

预览只读两个清单。每项 `choices` 列出一个已验证操作、参数、传值方向、两组试验输入和预期输出摘要。用自备示范时，预览会显示样本输入。选择 `plan.first` 为 `desktop_multiply` 的那一项，将它的 `approval` 赋给 `PLAN`。确认可在两端试写和共享结果后执行。

```sh
compose_report --approve-plan "$PLAN" --confirm-open --confirm-edit --confirm-share --confirm-trials \
  --out .any2mcp/product-report
```

两组输入各在新窗口试用，再由 MCP 客户端各重放一次。导入 `.any2mcp/product-report/mcp.json`，让 AI “算 37 乘 16，把实际结果写进文档”。输入 `{"left":"37","right":"16"}` 应读到 `592`。用 `desktop_read` 复核两端，通过同一连接的 `live://session/export/txt` 取回文本。只开放所选组合及回读。保留两份来源和镜像，每次调用打开新窗口，不保存到原软件。

- **在第二端执行文字变换**　用 [Gcolor3](#从字段变化发现工具) 和 [Pluma](#无需示范的操作发现) 的 `--auto` 服务，将镜像换成 `"$FORMS"` 和 `"$IMG"`。核对 `plan.first` 的 RGB 输入、`plan.second` 为 `desktop_uppercase` 及 `transform.description`。预览会列出候选组合，只批准其中一项。两次试验应产生不同结果，且至少有一次变换生效。输入 `{"red":"9","green":"125","blue":"202"}` 时，来源显示 `#097dca`，编辑器和 TXT 均应为 `#097DCA`。
- **换来源**　`--discover-result` 也可选经验证的文本变换、表单或示范任务。传递的原文限 1 至 512 个 UTF-16 码元。更换任一端时同步更新路径、镜像和指纹，重新预览并使用新目录。
- **设置报告**　用[独立设置](#独立设置)的 Gucharmap 服务作为 `A`，将函数中的 `"$IMG"` 和 `--discover-result` 换成 `"$FORMS"` 和 `--discover-state`。此模式使用预览顶层的 `approval`，传递全部设置。输入 `{"bold":true,"italic":false,"font_size":34}` 应得到 `Bold=true`、`Italic=false`、`Font Size=34.0` 三行。[互斥选项与增减按钮](#互斥选项与增减按钮)传递应用返回的原始读数。

### 复验新版编辑器

把 `B` 和 `PIN_B` 设为原服务目录和独立保存的摘要。以下用[多目标 Pluma 服务](#按目标生成多个工具)。复验前面的 Mousepad 服务时，将 `APP` 换成 `/usr/bin/mousepad`。

```sh
docker build --target upgrade -t any2mcp-gtk:upgrade - < examples/desktop-live/Dockerfile
NEW=$(docker image inspect --format '{{.Id}}' any2mcp-gtk:upgrade)
APP=/usr/bin/pluma
review_desktop_example() {
  node dist/cli.js review-desktop "$B" --pin "$PIN_B" --app "$APP" \
    --linux-image "$NEW" --confirm-open "$@"
}
review_desktop_example
```

预览不会试写。`available` 列出能定位的旧操作，`relocated` 标记控件位置变化，`removed` 表示未找到所需控件。按 `plans` 核对路径和结果字段，可追加 `--only 工具名` 限定操作。把已核对的 `approval` 赋给 `APPROVAL`，试验时保持或缩小批准范围。

```sh
review_desktop_example --approve-visible "$APPROVAL" --confirm-edit --confirm-trials \
  --out .any2mcp/renewed
```

检查 `unchanged`、`changed` 和 `skipped`。服务只保留效果与参数契约均通过的操作。没有工具通过时 `service` 为 `null`。新服务的 `live.json` 中 `source.retainedFrom` 指向原摘要。旧服务和配置保持原样，确认后将客户端切换到新目录中的 `mcp.json`。版本范围见[安装说明](../installation.md#升级后复验桌面工具)。

- **独立设置**　复验 Gucharmap 时用 `APP=/usr/bin/gucharmap` 和新版 `NEW=$FORMS`，两步都加 `--only desktop_set_font_size` 可只保留字号。位置移动可重新定位，角色、范围或初值变更时排除该项。获批项须全部通过两轮回读和复原，重连也无法操作被排除的设置。
- **多目标服务**　`--suggest` 生成的表单、字段变换和计算器工具无需模型即可复验。控件身份或数值范围不符会标记为 `changed`，不试写该项。其余获批操作在新实例中比较读数位置、试验输入与结果。样本吻合不保证所有输入都正确。改名项需重新学习。
- **文本编辑服务**　Mousepad 0.5.10 升到 0.6.3 时，Edit › Move › Line Up 改名为 One Line Up。若要保留此项，先从 `alternatives` 核实新菜单项。给上面的预览和试验命令都加上 `--rebind desktop_move_last_line_up=desktop_menu_edit_move_one_line_up`，使用新预览的摘要。

## macOS 测试窗口

使用已登录图形桌面的 Mac、已有辅助功能访问权限的终端、Swift 命令行工具、Node.js 20.19+ 和 npm。示例程序以 macOS 14 为最低部署目标。下列命令从仓库根目录运行，输出目录每次需换成新的。

**仅使用允许启动、读取和操作的可信应用与测试数据。** 只读预览也会启动应用，可能恢复内容、保存偏好或联网。程序会请求一个新实例，在断开后请求退出。临时主目录无法阻止原生程序访问外部资源或真实偏好。请先退出同一应用，不要在实验中自行切换它的窗口或修改数据。窗口文字、控件值和参数可能出现在模型输入、记录与终端中。

以下示例使用仓库内的[测试面板](../../examples/desktop-live/fixtures)。已有其他应用时，省略面板构建步骤，替换 `app`，并按实际窗口选取标签。

```sh
npm ci --ignore-scripts
npm run build
node examples/desktop-live/build.mjs --out .any2mcp/desktop/fixtures
app="$PWD/.any2mcp/desktop/fixtures/TripLedger.app"
node dist/cli.js live-desktop "$app" --confirm-open --out .any2mcp/desk-preview
```

`.any2mcp/desk-preview/mcp.json` 只提供 `desktop_read`，返回当前窗口的标题、文本和控件。查看 `.any2mcp/desk-preview/report.json` 的 `identity.candidates`，每项包括候选工具名和对应控件。选择本次任务所需的控件，重复传入标签。

```sh
node dist/cli.js live-desktop "$app" --confirm-open --confirm-edit \
  --allow-control Amount --allow-control Nights \
  --allow-control 'Include tax' --allow-control Calculate \
  --out .any2mcp/ledger
```

把 `.any2mcp/ledger/mcp.json` 中的 `mcpServers` 条目合并到可信的 stdio 客户端，保留应用、服务目录和运行时的原始位置。每次连接都会重新检查指纹。向 AI 提出具体目标即可。

> 每晚房费为 125，住两晚，勾选含税并计算。告诉我窗口显示的总价。再把房费换成 17.09，住三晚，告诉我新的结果。

两次屏幕读数分别应为 `USD 280.00` 和 `USD 57.42`。客户端也可以使用[本地模型](live-agent.md)，例如复用上面生成的服务。

```sh
pin=$(node -p 'require("./.any2mcp/ledger/report.json").pin')
node dist/cli.js live-agent .any2mcp/ledger --pin "$pin" --confirm-open --confirm-edit \
  --endpoint http://127.0.0.1:18742 --model local-operator --trace \
  --goal '每晚 125，住两晚，勾选含税，点击计算后读取总价。' --out .any2mcp/receipt
```

若已准备好[本机 GGUF 和 llama-server](live.md)，可以复用同一份已核对的服务和摘要，让启动器临时运行模型。新的连接会打开全新的窗口。这个命令也支持网页与编辑器服务，跨应用时再提供 `--with`、`--with-pin` 和 `--confirm-share`。

```sh
node examples/live/local.mjs --agent .any2mcp/ledger --pin "$pin" --confirm-open --confirm-edit \
  --goal '每晚 17.09，住三晚，勾选含税，计算并回读总价。' --out .any2mcp/another
```

`session.json` 保留每次工具调用和回读，`desktop.json` 是任务结束时独立读取的窗口内容。桌面服务不需要截屏。工具的 `dispatched` 表示操作已经派发，`applied` 表示观察到了目标值或按键引起的可见变化。例如，按下乘号可能暂时没有可见变化。此时要检查后续读数，不能据此重复按键。操作中断后请先核对应用，程序无法撤销已经产生的影响。

### 同名控件和应用菜单

默认不读取菜单。`npm run connect -- /path/to/MyApp.app --menus` 只列出可用顶层菜单名。改用 `--menu Review` 才读取该分支，最多指定六个顶层菜单。菜单内容可能暴露文件名或用户数据，请只选择允许模型查看的分支。

```sh
node examples/desktop-live/build.mjs --review --out .any2mcp/review-desk
npm run connect -- .any2mcp/review-desk/ReviewDesk.app --menu Review
```

在预览中依次选择 `North › Title`、`North › Apply`、`South › Title`、`South › Apply` 和 `Review › Swap results`。输入 `TRIAL` 后会真实执行两轮所选动作。客户端可以要求 AI 分别填写两栏、应用并交换结果。核对两项结果已互换且草稿未动。新菜单路径已在离屏控件上测试，系统跨进程操作仍待验证。

使用 CLI 时，预览和生成应带同样的 `--menu`。生成时传 `--confirm-open --confirm-edit --approve-visible <identity.approval>`，再为每个选项传 `--allow-tool <候选名称>`。选择菜单项还需 `--confirm-trials`，只认窗口内容改变，不认菜单高亮。

### 用真实软件和网页做一次跨应用任务

[科学计算器和报价应用](desktop-sources.md)来自两个独立项目。前者直接编译原版 Swift，后者使用内存偏好以避免保留报价。准备 Chrome 和[本机模型与 llama-server](live.md)，先按[共用网页样本说明](../web/explore-sources.md#准备共用网页样本)获取或复核 MDN 的 IndexedDB 笔记，再下载并审阅固定版本的桌面应用源码。首次获取需要网络。使用默认路径时按以下步骤操作。

```sh
node examples/desktop-live/fetch.mjs --out .any2mcp/desktop/apps
```

确认源码和本地偏好实现后执行下列命令。仅使用本次构建的程序。演示会对指定测试应用自动授予以下范围的操作权限，`--verify` 只复核上游文件，不能证明已有二进制的来源。

```sh
node examples/desktop-live/fetch.mjs --out .any2mcp/desktop/apps --verify --build
node examples/live/local.mjs --desktop --mode cross --visible --out .any2mcp/product
```

[演示程序](../../examples/desktop-live/demo.mjs)为整个初始计算器键盘和本地断网笔记页分别生成服务。它允许模型在两个服务间传递数据。AI 根据真实状态决定如何算出 12 乘以 7，并用读数在网页创建笔记。验收要求工具回读中先出现结果，之后网页输入同一数值，最后列表显示 `Product` 和 `84`。会话断开后网页临时数据被丢弃，保留在 `.any2mcp/product/cross` 中的是证据和截图。

用其他目标再试一次。自选任务没有内置正确答案，请查看两边最终状态。已自行启动模型服务时，将 `node examples/live/local.mjs --desktop` 换成 `node examples/desktop-live/demo.mjs --endpoint http://127.0.0.1:18742`，保留其余参数。

```sh
node examples/live/local.mjs --desktop --mode cross --visible --out .any2mcp/second \
  --goal '在桌面计算器计算 13 × 6 并按等号。用网页笔记创建标题为 Second 的笔记，正文只填计算器显示的数字，提交保存。'
```

完成前面的面板构建后，`node examples/live/local.mjs --desktop --mode all --visible --out .any2mcp/five` 依次执行五项验收。`cross` 连接两款应用，`scientific` 单独操作计算器，`price` 只允许报价应用的价格预设和销量滑块，`title` 和 `trip` 分别允许中文标题与英文账单测试面板的全部初始候选。运行结果见 `checks.json`。默认演示中只有报价和两个面板启用两轮试用。

### 生成和失效规则

- 默认只读。`--allow-control` 只接受唯一标签。同名项可用带分组的预览逐项授权。完整名称仍重名、缺失或身份改变时停止操作。`--only` 可进一步过滤发布给模型的工具。未展开菜单时，`--approve-visible` 可代替逐个标签，传入审阅过的 `identity.approval`，授权预览里的整组初始候选。该值绑定应用路径与内容、桥接代码、应用标识、初始界面和控件清单。新出现的控件不会自动获得权限。
- 默认根据系统声明的可写属性和按键动作生成工具。可选 `--confirm-trials` 会实际执行最多 16 个获准控件，按 `--allow-tool` 指定顺序或默认控件树顺序连续操作，在第二个新实例重复，再核对启动状态。只在可以反复试用且无外部影响的应用使用。任一轮证据不一致就停止。`identity.trials` 记录样本、前后状态摘要和新出现的标签，只发布有可见结果的动作。该选项不能和 `--only` 同用。试用证明这一组状态变化可重复，不能保证任意顺序、任意参数都有效。
- [系统桥接程序](../../runtime/macos/Session.swift)只对新启动的进程和原窗口操作。无需全局按键、剪贴板或其他进程的窗口。拒绝已经运行的相同应用、多窗口、受保护输入和嵌入网页等情况。应用升级、初始状态或布局变化时应重新检查并生成。对话框、动态列表、纯画布和登录流程尚未覆盖。
- 当前限 384 MiB 应用包、12,000 个目录项、单文件 160 MiB、480 个界面节点和 64 个候选控件。Linux 最多深入 32 层，带独立计算结果的面板计入同名菜单按钮后可观测至 128 个控件。同名按钮不授予操作权。磁盘或界面超过限制会停止。桌面服务不会自动判断一个按钮是否涉及付款、发布或删除。不要在有真实副作用的应用上授权整组候选。
- [分层复验](../validation.md)分别测试离屏 AppKit 和跨进程辅助功能操作。
