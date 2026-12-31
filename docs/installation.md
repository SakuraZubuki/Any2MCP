# Any2MCP 本地安装包

Any2MCP 从用户授权的网页示范、接口文档和本机程序生成有明确权限范围的 MCP 工具。安装包是私有 CLI，包含编译后的运行时、macOS 和 Linux 界面桥。npm 依赖、本机程序、浏览器和用户学习出的工具清单均需另行准备。源码仓库包含完整实验、测试和示例。

## 构建和安装

使用 Node.js 20.19 以上版本和 npm。在源码仓库中运行以下命令。`pack:local` 独立编译并检查打包内容，报告本机路径和 SHA-256 摘要。它不会将包上传到 npm。

```sh
npm ci --ignore-scripts
npm run pack:local
```

在要使用 CLI 的项目目录运行下列命令。将第一行的文件名换成报告中的绝对路径。安装会在当前目录写入项目依赖，首次运行需要 npm 依赖源或已填充的缓存。

```sh
npm install --ignore-scripts --no-audit --no-fund /path/to/any2mcp-version-digest.tgz
./node_modules/.bin/any2mcp --version
./node_modules/.bin/any2mcp --help
```

安装时不会启动学习、读取用户目录或修改 MCP 客户端配置。

先用非敏感样例试验。下列命令均在安装目录运行，每次生成服务请使用新目录。`--confirm-open` 允许启动应用，`--confirm-edit` 允许改变状态，`--confirm-trials` 会真实试用。执行前检查服务的 `report.json` 和 `mcp.json`，只授权所需的工具。应用更新后请重新核验。

## 检查 macOS 应用并试用本机接口

`./node_modules/.bin/any2mcp analyze /System/Applications/TextEdit.app` 只读取应用包中的公开声明。只有经过支持的执行器试用后才会生成原生接口服务。例如已安装可信的 LibreOffice 时，替换下方路径。

```sh
./node_modules/.bin/any2mcp analyze /Applications/LibreOffice.app \
  --out writer --confirm-open --confirm-trials --confirm-edit --only export_odt
```

核对 `writer/report.json` 后用 `writer/mcp.json` 连接。`export_odt` 接收 `text`，在临时目录导出并回读。用同一个 MCP 连接读取结果中的资源 URI。断开后文件不再可取。试用会运行真实软件。若在同一命令中指定 `--only export_xlsx` 或 `--only export_ods`，Calc 会接收矩形字符串数组 `rows`，重新打开导出的电子表格并逐格比对。兼容编辑器的 `lsp_json_format` 等操作只需 `--confirm-open --confirm-trials`。

应用升级时，运行 `./node_modules/.bin/any2mcp review-native writer --pin "$PIN" --app /Applications/LibreOffice.app --confirm-open --confirm-trials --confirm-edit`。`PIN` 为原服务摘要。核对差异后，用 `--out 新目录 --expect 新的源摘要` 仅发布重新试验通过且合约和见证均未变化的动作。

## 从 macOS 原生窗口生成工具

在图形会话中使用有辅助功能权限的终端和系统 Swift 工具。选择可信、已退出、允许读取窗口所有内容的单窗口应用。把示例路径替换为测试应用的实际位置。先生成只读服务，查看 `preview/report.json` 的 `identity.candidates`，再单独批准控件。以下第二条命令仅适用于窗口里有对应英文标签的应用。

```sh
./node_modules/.bin/any2mcp live-desktop ./TripLedger.app --confirm-open --out preview
./node_modules/.bin/any2mcp live-desktop ./TripLedger.app --confirm-open --confirm-edit \
  --allow-control Amount --allow-control Nights --allow-control Calculate --out desk
```

把 `desk/mcp.json` 的条目加入 MCP 客户端，让 AI 调用 `desktop_read`，根据界面填写金额和晚数，再点击计算并回读结果。同一连接共用一个新应用实例，关闭时请求它退出。启动本身可能恢复数据、写入偏好或联网。临时目录不能隔离应用的系统权限。只在接受全部影响的测试环境使用。`--confirm-trials` 会重复实际操作两轮，只适用于可随时丢弃的测试数据和无外部影响的动作。

同名控件请按预览的 `title` 区分，生成时传入 `--approve-visible` 加 `identity.approval` 和各自的 `--allow-tool 工具名`。默认不读取菜单。加 `--menus` 查看菜单名，改用 `--menu Review` 才会读取 Review 分支。生成时保留相同菜单范围，菜单项还必须逐项授权并启用 `--confirm-trials`。所选动作将按顺序执行两轮。这里只适合无外部影响的测试环境。

## 从 Linux 窗口生成工具

本机 Linux 使用普通用户、Xvfb、D-Bus、Python 3 和系统 AT-SPI2 绑定。只接入可信的、系统登记的 `/usr/bin` 程序。也可在 Mac 上使用本机 Docker 中已安装的可信 Linux 镜像。镜像构建见源码的 `examples/desktop-live/Dockerfile`。镜像模式下，以下每条命令都需追加 `--linux-image "$IMAGE"`，变量值为完整的本地镜像 ID。

```sh
CLI=./node_modules/.bin/any2mcp
"$CLI" analyze /usr/bin/mousepad
"$CLI" live-desktop /usr/bin/mousepad --confirm-open --out linux-view
```

审阅 `linux-view/report.json`。若只需操作空白文档，请在第二条命令中把输出目录换成 `linux-editor`，再追加 `--confirm-edit --confirm-trials --approve-visible 预览摘要 --allow-tool desktop_set_document`。预览摘要取自 `identity.approval`。会在新实例中执行两轮试验。仅支持临时会话，断开即丢弃文档。直接启动本机程序可能联网或接触文件。镜像模式禁止联网且不挂载宿主目录。

默认不读取菜单。预览时用 `--menus` 查看顶层名称，换成 `--menu Edit` 只检查 Edit 分支。生成时保留分支、预览摘要与试写授权，用多个 `--allow-tool` 指定一个空白多行编辑器和获准菜单项。两种模式任选其一。

- `--learn-text` 依次指定文档、可选的全选操作和一项变换。
- `--discover-text` 无需排序。选择 1 至 6 个菜单项后，程序会在新实例内用合成文本多次试验，尝试直接执行或先全选。只批准可安全重复的操作。

两组不同输入都须符合已知规则，大小写操作另测全大写和全小写。服务只公开 `desktop_read` 和通过验证的变换，每次调用传入 `value`。同一连接可从 `live://session/export/txt` 取回最近的已核验结果。断开后丢弃临时文档。

对于未知命令，可单独用 `--discover-effects`。沿用预览摘要和试写授权，选择一个空文本框或有界整数控件和 1 至 5 个按钮或菜单命令。例如在 Pluma 的 Edit 菜单预览中选 Document、Select All 和 Change Case › Title Case。只在无外部影响的临时环境授权。生成的 `desktop_effect_*` 工具接受一个字符串 `value`，回读同一字段。只验证变化可重复，结果仍需独立验收。

跨两个桌面服务传值时，给 `live-agent` 加上 `--with`、`--with-pin` 和 `--confirm-open --confirm-edit --confirm-share`。在 `--goal` 里按顺序指定每个软件各做一个操作，并选择一种模式。

- 第一步是编辑器变换时用 `--pipe-text '原文'`，是桌面任务（含 `desktop_effect_*`）时用 `--pipe-result`。
- 第二步可以是编辑器变换或桌面任务。在目标中写明哪一个字段接收全文和其余参数值，例如“先算 28 加 47，结果作为红色分量，绿色 92，蓝色 203，转成十六进制颜色”。

客户端核对窗口、资源和操作结果后，直接把回读全文交给第二个软件。编辑器输入限 1 至 512 个 UTF-16 码元。只用非敏感数据，命令行和记录可能含原文。两个窗口的结果分别保存在 `desktop.txt` 和 `other-desktop.txt`。

### 把跨软件操作发布成一个工具

对同一对服务使用相同的两步操作和接收字段，分别保存两次 `live-agent` 的输出目录为 `demo` 和 `check`。输入、交接文本和结果都要不同。将 `A`、`B` 设为两个原服务目录，使用对应的已审核指纹。以下为镜像模式的预览命令。

```sh
"$CLI" compose-desktop "$A" --pin "$PIN_A" --with "$B" --with-pin "$PIN_B" \
  --linux-image "$IMAGE" --demo demo --check check
```

两个镜像不同时，`live-agent`、`compose-desktop` 和 `live-serve` 均须另加 `--with-linux-image "$SECOND_IMAGE"`。

核对操作和两份样例后，在命令末尾追加 `--approve-plan "$PLAN" --confirm-open --confirm-edit --confirm-share --confirm-trials --out combined`，其中 `PLAN` 是预览中的 `approval`。重放成功后连接 `combined/mcp.json`。新工具接收首个操作的参数和 `plan.target.parameters` 列出的第二步参数，只导出第二个窗口的结果。保留两个原服务目录和相同版本的运行时，调用时无需模型或样例目录。

### 无示范生成一组操作

`--discover-operations` 先给出一组可核对的控件。只在可信、可反复启动且没有外部影响的环境试验。以下命令使用上面的 `CLI`，镜像模式在两次命令中都加 `--linux-image "$IMAGE"`。

```sh
"$CLI" live-desktop /usr/bin/mate-calc --confirm-open --discover-operations --out buttons
```

检查 `buttons/report.json`。`operationProposal.controls` 应只有数字键、四则运算键和结果键，`finish` 只能作为末键。确认可反复操作后，将 `operationProposal.approval` 赋给 `GROUP`。若建议为空，只保留读取服务。

```sh
"$CLI" live-desktop /usr/bin/mate-calc --confirm-open --discover-operations \
  --approve-operations "$GROUP" --confirm-edit --confirm-trials --out arithmetic
```

连接 `arithmetic/mcp.json`。先用 `{"left":"17","right":"9"}` 调用 `desktop_multiply`，再用 `{"left":"92","right":"4"}` 调用 `desktop_divide`，应分别读到 `153` 和 `23`。`desktop_read` 和 `live://session/export/txt` 返回当前连接最后核验的结果。原始按键不会开放给模型。应用、镜像、菜单范围或建议改变时需重新预览。不能混用手选授权或其他学习模式。

### 从示范学习桌面任务

先用 `"$CLI" live-desktop /usr/bin/mate-calc --confirm-open --out calc-view` 预览。把以下内容保存为 `add.json`。`training` 记录参数、按键和预期显示值，`heldOut` 只提供新参数和答案，用于检验归纳的步骤。示范会原样保存在 `live.json`。只用合成数据和可安全反复执行的临时实例。

```json
{
  "name": "add",
  "training": [
    {"input":{"left":"12","right":"34"},"steps":["1","2","add","3","4","result"],"output":"46"},
    {"input":{"left":"56","right":"78"},"steps":["5","6","add","7","8","result"],"output":"134"},
    {"input":{"left":"90","right":"21"},"steps":["9","0","add","2","1","result"],"output":"111"}
  ],
  "heldOut": [{"input":{"left":"45","right":"6"},"output":"51"}]
}
```

在 `calc-view/report.json` 核对 `identity.candidates` 中的数字键、加号和等号，确认与下方授权清单完全一致。将 `identity.approval` 赋给 `APPROVAL`。镜像模式给预览和生成命令都加上相同的 `--linux-image "$IMAGE"`。

```sh
"$CLI" live-desktop /usr/bin/mate-calc --confirm-open --confirm-edit --confirm-trials \
  --approve-visible "$APPROVAL" --learn-task add.json --out calc-add \
  --allow-tool desktop_press_0 --allow-tool desktop_press_1 --allow-tool desktop_press_2 \
  --allow-tool desktop_press_3 --allow-tool desktop_press_4 --allow-tool desktop_press_5 \
  --allow-tool desktop_press_6 --allow-tool desktop_press_7 --allow-tool desktop_press_8 \
  --allow-tool desktop_press_9 --allow-tool desktop_press_add --allow-tool desktop_press_result
```

连接 `calc-add/mcp.json`。用 `{"left":"28","right":"47"}` 调用 `desktop_task_add`，再用 `desktop_read` 确认读到 `75`。只公开这两个工具。同一会话可从 `live://session/export/txt` 取回最近一次核验的文本。

- 每份示范含 2 至 7 组训练和 1 至 2 组留出，各组输入不同。填写 1 至 3 个有变化的字符串参数。每组最多 24 步，最多授权 16 个控件。按键或菜单用预览中的完整标题或工具名，文本或数值框用 `{"tool":"Red:","value":"13"}`。数字键只能复用训练中作为参数出现的数字。
- 每组试验均在新实例中运行两次。结果位置或参数绑定有歧义时停止。若学到唯一整数算式，每次调用另行核算窗口结果，输入为最多六位的非负整数，除法须整除。
- 无法核算时，必须在示范顶层显式加 `"repeat":true`。每次连接首次调用会先复试一组留出答案，每个请求再在两个新实例中执行，要求各步视图与结果一致。这只能检验可重复性，无法排除两次得到同一错误结果。应用升级后须重新预览并生成。

### 只给输入和期望结果

没有操作步骤时使用 `--discover-task`。它会反复组合获准控件，可能把任意参数写到任意选中字段。仅限可丢弃、可重复执行且没有外部影响的环境，数据仍会明文保存。`training` 和 `heldOut` 都不接受 `steps`。例如要让 Gucharmap 调整预览字号，把下面的示范存为 `size.json`。

```json
{
  "name": "preview_size",
  "repeat": true,
  "training": [
    {"input":{"points":"11"},"output":"13.0"},
    {"input":{"points":"17"},"output":"20.0"}
  ],
  "heldOut": [{"input":{"points":"29"},"output":"34.0"}]
}
```

先只读预览。镜像模式使用 Dockerfile 的 `forms` 阶段，两次命令都加 `--linux-image "$IMAGE"`。

```sh
"$CLI" live-desktop /usr/bin/gucharmap --menu View --confirm-open \
  --discover-task size.json --out size-view
```

在 `size-view/report.json` 核对 `taskProposal.controls`。这里应只有 `Font Size` 和 `View › Zoom In`，每项附有推荐理由。将 `taskProposal.approval` 赋给 `TASK_APPROVAL`。它绑定当前窗口、应用版本、镜像、全部示范及控件分工。留出答案不参与推荐。预览服务只公开 `desktop_read`，预览目录不保存示范原文。

```sh
"$CLI" live-desktop /usr/bin/gucharmap --menu View --confirm-open --confirm-edit \
  --confirm-trials --approve-task "$TASK_APPROVAL" --discover-task size.json --out size
```

若 `taskProposal` 为空或推荐不合适，改用 `--approve-visible "$APPROVAL"` 配合逐项 `--allow-tool`，其中 `APPROVAL` 取 `identity.approval`。两种授权方式不能混用。正式生成时，示范保存在本地服务目录。

核对 `size/report.json` 的 `identity.task.search` 和 `plan`。预期只需设置字号并放大一次。连接 `size/mcp.json`，用 `{"points":"32"}` 调用 `desktop_task_preview_size` 应读到 `38.0`。客户端只拿到核验过的任务和读取工具。`live-agent` 发现模型再次请求同一个任务的最近一组参数时，会先独立回读。若结果仍一致，跳过重复操作，在 `session.json` 中记录 `skippedTaskRepeats` 次数。结果不同则停止。直接通过 MCP 调用不合并请求。

- 有输入框时，按参数名排序，尝试分配到不同字段并追加零至两个按钮或菜单动作。纯数字键盘用训练中出现的数字，多个参数需要能推断出唯一整数关系来确定输入顺序，推荐清单中的 `finish` 只能作为最后一步。手选时不指定末键，所有获准运算键均参与试验。
- 搜索最多考察 36 个方案、60 轮训练试验、384 次控件操作。只有唯一的最短方案和唯一结果位置才能进入重复试验与留出验证。遇到歧义、超出搜索范围或无法稳定复现时不发布。可缩小授权范围、补充训练数据或改用 `--learn-task` 提供明确步骤。

### 升级后复验编辑器

`review-desktop` 接受 0.39 起的 `--learn-text` 和 0.40 起的 `--discover-text` 服务。先用 `"$CLI" review-desktop "$OLD" --pin "$PIN" --app /usr/bin/mousepad --confirm-open` 只读预览。`OLD` 是旧服务目录，`PIN` 是原先核对过的摘要。镜像模式每次都要指定新镜像的 `--linux-image "$IMAGE"`。

核对 `plans` 和 `approval`，再在同一命令上追加 `--approve-visible "$APPROVAL" --confirm-edit --confirm-trials --out ./renewed`。可重复传 `--only 操作名` 限定复验范围。菜单改名后默认排除。若要尝试 `alternatives` 中的同组新菜单，先加 `--rebind 旧操作名=新菜单工具名` 重新预览，保留映射并使用新摘要复验。原窗口必须可丢弃，试验会多次启动并写入合成文本。仅通过复验的操作会写入新目录，`service` 为空时不发布。旧目录不变。

## 让 AI 操作一个真实软件窗口

`live-code` 可以把本机 macOS 稳定版 VS Code 的一份临时纯文本文档交给 AI 连续操作。下面的命令生成服务，核对可用命令并真实启动验证。使用新的输出目录。

```sh
sample=$(mktemp)
printf '标题\npear\napple\npear\n结束' > "$sample"
./node_modules/.bin/any2mcp live-code "$sample" \
  --confirm-open --confirm-edit --out editor-service
```

把生成的 `editor-service/mcp.json` 里的服务添加到支持 stdio 的 MCP 客户端。告诉 AI “请读取文档，只整理标题和结束之间的行，去重后升序排列”。它可以在一次连接内选择范围、编辑和读取结果。原文件只用于创建副本，断开连接会关闭临时窗口。

有本机 llama-server 时，还可用 `live-agent` 直接发送自然语言任务。以下命令假定服务别名为 `local-operator`。将 `EDITOR_PIN` 换为生成时核对的摘要。本机模型将看到文档和工具返回值。`editor-result` 包含 `session.json` 记录和从 VS Code 回读的 `result.txt`。

```sh
./node_modules/.bin/any2mcp live-agent editor-service --pin EDITOR_PIN \
  --confirm-open --confirm-edit --endpoint http://127.0.0.1:18742 \
  --model local-operator --goal '先读取文档，只给中间三行去重、排序。' --out editor-result
```

使用 `--with 另一份服务目录 --with-pin 另一份摘要 --confirm-share` 可以让同一个模型操作两个服务。只给它处理任务所需的权限。若只需要从编辑器抽取文本，创建编辑器服务时省略 `--confirm-edit`。安装包不附带模型、VS Code、Chrome 或网页源码。

## 从应用本身生成网页工具

对已审阅、允许在断网副本中执行的本机 HTML，可以直接让 `live-explore` 从可见界面生成 MCP。示例文件 `my-app.html` 内嵌脚本和样式。对外置静态资源，每个文件须另加 `--asset 文件名`。仅查看时去掉 `--confirm-edit`。

```sh
./node_modules/.bin/any2mcp live-explore ./my-app.html \
  --confirm-open --confirm-edit --visible --out page-service
```

将 `page-service/mcp.json` 里的服务加入支持 stdio 的客户端即可。连接后调用 `web_read` 获取实际可用动作。生成器会在独立临时副本中为每条候选路径尝试两次，包括可能改变页面的操作。`--only` 限制发布给模型的工具。只使用可信、非敏感、允许自动试用的页面，禁止外部联网效果、普通表单导航和剪贴板访问。使用独立的 Chrome 上下文，不登录，断开即清空。隔离措施无法保障运行不可信网页的安全。

浏览器需要 Chrome 或 Playwright Chromium。`--confirm-store` 只适用于支持本地存储的页面，会保留可能包含敏感信息的状态。需要人工示范的网页可查 `teach --help`。真实提交需要单独授予 `--allow-write`。若无法确认是否已经写入，先到目标应用独立核对。

## 从三组示范生成第一个查表工具

在安装目录创建两份文件。第一份 `lanes.csv` 包含四行记录，第四行保留给客户端试用。

```csv
job,lane
J26,west
J48,east
J72,south
J98,north
```

第二份 `lane.json` 演示工单到通道的对应关系，第三笔只用来验收。示范文件中不填写来源路径、程序参数或权限。

```json
{
  "version": 1,
  "name": "find_lane",
  "examples": [
    { "input": { "job": "J26" }, "output": { "lane": "west" } },
    { "input": { "job": "J48" }, "output": { "lane": "east" } },
    { "input": { "job": "J72" }, "output": { "lane": "south" } }
  ]
}
```

先执行预览。应看到 `provider` 为 `dataset`、格式 `csv`、4 行、2 列，`confirmRun` 为 `false`。

```sh
./node_modules/.bin/any2mcp preview-adapt lane.json --source routing=lanes.csv
```

核对来源和权限，将下方 `REVIEW_PIN` 替换成预览中的 `pin`。使用全新输出目录。

```sh
./node_modules/.bin/any2mcp adapt lane.json --source routing=lanes.csv \
  --pin REVIEW_PIN --confirm-samples --out lanes
```

把 `lanes/mcp.json` 中的服务交给 MCP 客户端，调用 `find_lane({"job":"J98"})` 应返回 `{"lane":"north"}`。保留目录和原始数据。若数据文件改版，先为两条命令都加上 `--previous lanes/adapt.json`，重新核对变更，再用新的批准摘要生成到另一目录。

其他入口同样使用 `--source 标识=位置`。本机匿名网页额外要求 `--confirm-read`。对于 Python 和带文档示例的 JavaScript，另行明确 `--candidate 标识.函数名`。本地计算和交互网页在生成时额外要求 `--confirm-run`。只在已审核的可信程序或页面上使用。`--help` 列出具体参数。

## 只开放一个命令行工具

以下命令会运行受支持的本机程序，用固定样例核对输入输出，将通过检查的清单写入新目录。请先确认本机系统工具与 PATH 中的 Pandoc 来源可信。本地 CLI 功能主要针对 macOS 和 Linux，实际可用条目取决于系统版本。

```sh
CLI=./node_modules/.bin/any2mcp
"$CLI" learn-kit --out .any2mcp/kit
"$CLI" catalog 'sort read' --tools .any2mcp/kit
```

若清单中有 `sort_unique`，可以用下面的命令检验调用并生成只开放去重排序工具的客户端配置。

```sh
"$CLI" call sort_unique '{"text":"z\na\nz\n"}' --tools .any2mcp/kit --allow-pack sort --only sort_unique
"$CLI" config --tools .any2mcp/kit --allow-pack sort --only sort_unique
```

`config` 只打印 MCP 配置。请核对绝对路径和权限，再把所需设置加入对应客户端。移动或移除该项目目录会使配置里的路径失效。已加载的工具仍需显式授权。

## 让 MCP 客户端教会系统新任务

沿用上面的 CLI 与工具目录。确认本机的 `sort_unique` 可用后，运行以下命令查看配置。工作区的父目录须已存在，工作区与工具目录应彼此独立。

```sh
"$CLI" studio-config --tools .any2mcp/kit --workspace .any2mcp/tasks \
  --confirm-samples --only sort_unique --allow-pack sort
```

输出的 `mcpServers.any2mcp_studio` 可以交给受信任的 stdio 客户端。该客户端将获得用样例试运行授权操作、在工作区新建任务和调用这些任务的能力。请只使用无敏感内容的样例。其他客户端只需使用生成的单项配置。

先调用 `a2m_catalog` 核对目录，再以如下参数调用 `a2m_learn`。最后一组单独留作复验。

```json
{
  "name": "distinct_records",
  "examples": [
    { "input": { "records": "b\na\nb" }, "output": { "result": "a\nb\n" } },
    { "input": { "records": "2\n1\n2" }, "output": { "result": "1\n2\n" } },
    { "input": { "records": "z\nx\nx" }, "output": { "result": "x\nz\n" } }
  ]
}
```

成功后保存返回的 `name` 和 `pin`，加上 `"input":{"records":"d\nc\nd"}` 交给 `a2m_run`。也可独立启动 `.any2mcp/tasks/distinct_records/mcp.json`，直接调用 `distinct_records`。在同一工作区再次学习请使用新任务名。`a2m_check` 可核对多组新样例。若多个解释均符合训练数据，可以让 `a2m_compare` 对比你提供的新输入，再独立核实推荐输入的正确答案。

## 从 XLSX 计算模板学习

`inspect-sheet` 静态读取单张可见工作表里的表头、整数输入和逐行重复的公式。仅处理已批准的小型工作簿。支持首行文本表头、1 至 32 行数据、2 至 16 列以及有限的整数公式。默认报告列引用和缓存分歧，不打印单元格内容。需要查看原始材料时可加 `--show-examples`。原有 `learn-dataset` 仍只负责查表。

```sh
CLI=./node_modules/.bin/any2mcp
"$CLI" inspect-sheet ./template.xlsx
```

例如模板 A 列是每箱容量，B 列是件数，C 列从 `ROUNDUP(B2/A2,0)` 开始逐行填充。将下面的三条独立示范保存为 `cases.json`，最后一条只供验收。所有字段使用规范的整数字符串。

```json
[
  {"input":{"units":"9","size":"4"},"output":{"boxes":"3"}},
  {"input":{"units":"21","size":"5"},"output":{"boxes":"5"}},
  {"input":{"units":"30","size":"6"},"output":{"boxes":"5"}}
]
```

学习和调用需要 macOS 与可信的本机 LibreOffice Calc。程序把经过解析的整数和允许的运算重建为临时表，逐格对照独立计算，保留工作簿原件。核对上一步的 `sourceDigest` 后，把 `PIN` 设为该值。

```sh
"$CLI" learn-sheet template.xlsx --pin "$PIN" --name carton_count \
  --examples cases.json --confirm-sheet --tools .any2mcp/cartons
"$CLI" call carton_count '{"units":"45","size":"8"}' --tools .any2mcp/cartons \
  --allow-sheet template.xlsx --allow-sheet-tool carton_count --only carton_count
"$CLI" config --tools .any2mcp/cartons --allow-sheet template.xlsx \
  --allow-sheet-tool carton_count --only carton_count
```

预期输出 `{"boxes":"6"}`。只有多种解释时需要消歧。`compare-sheet template.xlsx --pin "$PIN" --examples cases.json --confirm-sheet --show-examples` 在相邻整数上尝试找到区分问题。由示范者独立核对正确答案，补到训练区，保留最后一条。也可显式指定 `--bind size=A`。工作簿升级后重新核对摘要，在新目录用 `learn-sheet` 加 `--previous 旧目录/carton_count.json` 复验相同示范。工作簿文件和工具别名均需授权。请保管清单、工作簿、示范文件及含绝对路径的本机配置。

## 查找其他命令

运行 `./node_modules/.bin/any2mcp --help` 查看全部命令，用 `./node_modules/.bin/any2mcp 命令名 --help` 核对参数。接口导入、示范录制、Python 和 JavaScript 接入、工作流组合及升级步骤见源码仓库的 `docs/README.md`。
