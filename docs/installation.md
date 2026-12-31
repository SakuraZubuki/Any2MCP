# Any2MCP 本地安装包

Any2MCP 从用户授权的网页示范、接口文档和本机程序生成有明确权限范围的 MCP 工具。安装包是私有 CLI，包含编译后的运行时和 macOS 示例助手。npm 依赖、本机程序、浏览器和用户学习出的工具清单均需另行准备。源码仓库包含完整实验、测试和示例。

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

## 从应用本身生成网页工具

对已审阅、允许在断网副本中执行的本机 HTML，可以直接让 `live-explore` 从可见界面生成 MCP。示例文件 `my-app.html` 内嵌脚本和样式。对外置静态资源，每个文件须另加 `--asset 文件名`。仅查看时去掉 `--confirm-edit`。

```sh
./node_modules/.bin/any2mcp live-explore ./my-app.html \
  --confirm-open --confirm-edit --visible --out page-service
```

将 `page-service/mcp.json` 里的服务加入支持 stdio 的客户端即可。连接后调用 `web_read` 获取实际可用动作。生成器会在独立临时副本中为每条候选路径尝试两次，包括可能改变页面的操作。`--only` 限制发布给模型的工具。只使用可信、非敏感、允许自动试用的页面，禁止外部联网效果、普通表单导航和剪贴板访问。使用独立的 Chrome 上下文，不登录，断开即清空。隔离措施无法保障运行不可信网页的安全。

### 关闭客户端后接着工作

如果可信的本机网页本身用 `localStorage` 或简单的 IndexedDB 记录保存内容，在 `live-explore` 或 `live-web` 中加入 `--confirm-store`。这些应用文件不应包含真实账户或敏感信息。下面的文件名是示例，请替换为已审阅的应用入口。

```sh
./node_modules/.bin/any2mcp live-explore ./notebook.html \
  --confirm-open --confirm-edit --confirm-store --out notebook
```

- `notebook/mcp.json` 可以读写。`notebook/read-only.mcp.json` 提供 `web_read` 和当前视口截图。如果生成器独立验证了文档切换，还会提供 `web_open_document`。复用同一份配置，先读取已有内容。只做查看时请只接入只读配置。
- `notebook/data.json` 在本机明文存放应用数据。每次成功操作后如观察到支持的存储发生稳定变化，返回的 `appData.changed` 为真并更新 `appData.revision`。仅填写表单可能没有写入存储。重开应用核对界面才知道任务是否完成。
- 数据不能跨服务挪用。试用页面、读取界面和截图都不保存工作数据。服务不用已有浏览器配置，不接入登录态。纯 DOM、标签页 `sessionStorage` 和需要远程接口的数据不保留。默认省略 `--confirm-store` 时仍使用临时连接。
- 并发客户端遇到 `LIVE_WEB_DATA_CONFLICT` 后，应重新连接并查看现状。多步任务中已保存的修改会保留，遇到中断时请先核对。不要把数据文件、配置或任务记录提交到版本库。

### 在同一应用中切换笔记

若生成报告有 `identity.documents`，先用 `web_read` 查看 `documents.titles` 和 `documents.active`。例如用 `web_open_document({"row":"周末安排"})` 切到另一条可见笔记。核对返回的选中标题和编辑区。多条笔记时，修改和删除工具都要求 `document` 填当前完整标题。改名后随即使用新标题。只读连接可以切换，不会写入服务的应用数据。创建、改名和删除需要可写连接及对应工具。

仅对本机单页、单个标题框和一个正文编辑框、单个可见列表进行验证。列表标题必须完整可见且互不重复，最多 32 项。搜索框需要为空。切换不支持路径、滚动查找、富文本或依赖网络的应用。切换后若检测到应用存储变动，服务会停止该会话。

### 接入包含多个 HTML 文件的本机网站

选择一个已审阅、可自动试用的本机入口。用 `--page` 逐一声明其他 HTML 文档，用 `--asset` 声明各页所需的脚本和样式。文件名相对于入口所在目录。下例假设有三张页面和两个公共资源。

```sh
./node_modules/.bin/any2mcp live-explore ./index.html \
  --page edit.html --page review.html --asset style.css --asset app.js \
  --confirm-open --confirm-edit --out site
```

将 `site/mcp.json` 中的服务加入客户端。`web_read` 返回当前文档 `path` 和可见控件。使用带 `tool` 的链接时无需参数。每个跳转工具都绑定到一个来源页和一个实际验证过的目标页。打开后检查 `navigated` 和当前页的 `controls`，再决定下一步。切换页面沿用同一个临时标签页。退出后不保留临时网页数据。没有 `--confirm-edit` 时仅查看初始页面。链接在探索与使用时都可能触发页面脚本。

最多 12 个附页。入口和附页名称只使用 ASCII 字母、数字、下划线、连字符和 `.html`，附页可在子目录。仅支持明确声明的本机文件之间的普通链接。没有提供任意网址跳转、登录会话、网络写入或自动目录扫描功能。

### 在网页弹窗中操作

当 `web_read` 返回 `dialog` 时，使用本次 `controls` 中带 `tool` 的控件。打开前的背景控件暂不可用。原生 `showModal()` 和声明为模态的 ARIA 对话框支持单层切换。原生弹窗可以通过无导航的 `method="dialog"` 表单关闭。

按行打开的编辑器需要在弹窗中单独显示唯一行名。打开后检查 `dialog.row`，编辑后由 AI 按指令选择保存、取消或停留。关闭时 `dialogEffect` 为 `updated` 表示目标行可见状态改变，`unchanged` 表示未观察到行变化。普通弹窗的 `closed` 仅说明它已关闭。请核对返回的值，必要时重新打开查看。草稿仅在当前连接中保留，退出后可查看任务记录和截图。

### 按网页中的行名操作

同一张表或列表的每行都可能有相同的按钮。`web_read` 中出现 `row` 和 `tool` 时，传入该工具当前可用的完整行标题。例如调用列表上的 `web_press_delete`，参数可以是 `{"row":"Oats"}`。工具名以生成结果为准。数量框等还需传 `value`。同名行或已消失的目标不会按序号回退。每次都要复核实际结果，尤其是 `rowEffect` 为 `unavailable` 时，它仅表示该行不再提供可辨认的控件。

生成器会在两个独立的测试副本中重放同一条路径。行操作要适用于新标题，还需在有其他行的情况下对不同标题重复验证，确认其他可观察行未改变。单一证据只对原始试验前状态有效。升级 CLI 后请重新生成服务，保留旧版目录可继续使用原有服务。

## 让 AI 操作一个真实软件窗口

`live-code` 可以把本机 macOS 稳定版 VS Code 的一份临时纯文本文档交给 AI 连续操作。下面的命令生成服务，核对可用命令并真实启动验证。使用新的输出目录。

```sh
sample=$(mktemp)
printf '标题\npear\napple\npear\n结束' > "$sample"
./node_modules/.bin/any2mcp live-code "$sample" \
  --confirm-open --confirm-edit --out editor-service
```

把生成的 `editor-service/mcp.json` 里的服务添加到支持 stdio 的 MCP 客户端。告诉 AI “请读取文档，只整理标题和结束之间的行，去重后升序排列”。它可以在一次连接内选择范围、编辑和读取结果。原文件只用于创建副本，断开连接会关闭临时窗口。

`live-web` 支持指定的本机空白待办网页，可从可见控件学习添加、勾选、撤回和筛选。页面必须可信且允许在隔离副本中运行。只允许本机回环地址或明确点名的 HTML 和静态资源，不能接管已登录页面。用 `--visible` 显示浏览器窗口。

```sh
./node_modules/.bin/any2mcp live-web http://127.0.0.1:8787/ \
  --confirm-open --confirm-edit --visible --out board-service
```

有本机 llama-server 时，还可用 `live-agent` 直接发送自然语言任务。以下命令假定服务别名为 `local-operator`。将 `EDITOR_PIN` 换为生成时核对的摘要。本机模型将看到文档和工具返回值。`editor-result` 包含 `session.json` 记录和从 VS Code 回读的 `result.txt`。

```sh
./node_modules/.bin/any2mcp live-agent editor-service --pin EDITOR_PIN \
  --confirm-open --confirm-edit --endpoint http://127.0.0.1:18742 \
  --model local-operator --goal '先读取文档，只给中间三行去重、排序。' --out editor-result
```

使用 `--with 另一份服务目录 --with-pin 另一份摘要 --confirm-share` 可以让同一个模型操作两个网页、两个编辑器或一对网页和编辑器。只给它处理任务所需的权限。若只需要从编辑器抽取文本，创建编辑器服务时省略 `--confirm-edit`。安装包不附带模型、VS Code、Chrome 或网页源码。

## 用同一入口接入表格和程序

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

## 首次使用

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

网页功能需要 Chrome 或已安装的 Playwright Chromium。仅接入自己拥有或明确获准操作的本机测试应用。使用 `teach`、`teach-flow` 与 `teach-journey` 做示范会执行真实动作。跨页教学需要 2 到 6 组样例，预览参数进入 URL，每组最多实际提交一次。对网页写入应使用独立的 `--allow-write` 授权，可通过 `--write-journal` 记录重试编号。不确定是否已经写入时，应先到目标应用独立核对。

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

## 从程序文档示例批量生成工具

`inspect-jsdoc` 读取单个自包含 CommonJS 文件的 `@example`，静态列出可复验的调用组和行号。`compare-jsdoc` 还可对照一份 Markdown 文件，单独报告相同参数的答案冲突。示例值默认省略，仅在已确认材料可以显示时添加 `--show-examples`。

```sh
CLI=./node_modules/.bin/any2mcp
"$CLI" inspect-jsdoc ./library.cjs
"$CLI" compare-jsdoc ./library.cjs --reference ./README.md
```

只对已审阅、完全可信、无副作用的本机程序使用学习命令。确认后会运行整个文件的初始化代码，并调用选中的导出。Worker 和 VM 上下文不能安全运行不受信任的代码。仅支持无需导入、同步返回单个字符串、数字或布尔值的运算。不要把未审查的下载文件作为输入。

为每个选中的组添加 1 至 3 个独立验收值。假设报告中 `pluralize` 组已有两条以上示例且不含 `child`，将下面的 `group` 换成该组 `id`，保存为 `review.json`。`PIN` 取已审阅文件的 `sourceDigest`。

```json
{"version":1,"tools":[{"name":"children_label","group":"REVIEWED_GROUP_ID","checks":[{"args":["child"],"expected":"children"}]}]}
```

```sh
"$CLI" learn-jsdoc ./library.cjs --plan review.json --pin "$PIN" --confirm-jsdoc \
  --allow-export pluralize --tools .any2mcp/names
"$CLI" call children_label '{"arg1":"category"}' --tools .any2mcp/names \
  --allow-jsdoc ./library.cjs --allow-export pluralize --only children_label
```

验收计划中的参数和答案类型与源码保持一致。生成后的 MCP 按 `arg1` 至 `arg3` 的顺序接收字符串，在受控运行器中还原类型。输出为 `result` 字符串。来源文件变化时要重新检查版本。CLI 包不包含 Lodash 和 inflection，私有源码通过开发依赖提供这两份可复现实验。

## 从多步本机网页生成工具

`learn-wizard` 从合成输入和预期结果学习 2 至 4 次点击。只在自己审阅过的、无登录、无副作用的单文件本机 HTML 上试用。学习会尝试页面上的多个按钮。初始 GET 必须是只读的，JavaScript 需内联。每次点击切换到下一组有标签的输入框、单选下拉框和普通按钮。终屏仅显示 `output` 或 `role="status"` 结果。详情随私有源码提供，见 `docs/wizard.md`。

例如，使用源码中的印刷演示时，先在另一个终端运行 `node examples/wizard/app.mjs 43124`。在已安装 CLI 的目录将 `REPO` 设为源码仓库的绝对路径。确认该页面由你刚启动的服务提供。

```sh
CLI=./node_modules/.bin/any2mcp
ORIGIN=http://127.0.0.1:43124
"$CLI" learn-wizard "$ORIGIN/print" --name duplex_price --confirm-wizard \
  --examples "$REPO/examples/wizard/lesson.json" --tools .any2mcp/print
"$CLI" call duplex_price '{"paper":"Plain","pages":"25","copies":"8"}' \
  --tools .any2mcp/print --allow-origin "$ORIGIN" --only duplex_price
```

示例预期返回 984 分。接入自己的页面时，将 `training` 设为 2 至 6 组示范，`heldOut` 设为 1 至 3 组独立验收。每组形如 `{"input":{"copies":"3","pages":"3","paper":"Plain"},"expected":"171"}`。全程只允许 1 至 4 项业务输入，每项恰好填写一次。使用不同的示范来消除歧义。保留原服务和端口，页面内容变化后需另行复核。

## 直接录制一次任务的多轮示范

本机准备好 Chrome 或 Playwright Chromium 后，可用 `teacher-ui` 打开一个独立的中文教学窗口。以下命令只授权已经审阅的去重排序。工作区的父目录须存在，并与基础工具目录分开。

```sh
"$CLI" teacher-ui --tools .any2mcp/kit --workspace .any2mcp/recorded \
  --confirm-samples --only sort_unique --allow-pack sort
```

可把下文示例的前两组分别作为新一轮输入，在工具中选择 `sort_unique`，将 `text` 对应到 `records`。每轮执行后选择返回的 `text` 并取名 `result`。预览字段连接，输入任务名 `taught_sort` 和第三组独立验收样例。多行值应输入实际换行，注意结果末尾的换行符。通过后，用新输入试运行。生成的消费者配置在 `.any2mcp/recorded/taught_sort/mcp.json`，只开放组合后的单项工具。

将命令名换成 `teacher-config` 可打印同范围的教学服务配置。`mcpServers.any2mcp_teacher` 允许受信任的 MCP 客户端逐步调用已授权操作、读取每一步的输出、保存通过复验的任务。只使用可交给这些程序处理的非敏感数据。关闭会话会丢弃内存中的未发布示例。外部程序和客户端可能自行记录输入。下面的 `studio-config` 另有仅提交输入输出示例、自动搜索组合的模式。

对已审阅的本机数字计算页面，还可以先运行 `show-widget http://127.0.0.1:端口/路径 --name available --confirm-widget --tools .any2mcp/calculators`。依次填写带标签的空数字框和单选下拉框、点击一个计算按钮、选中对应结果，共做三轮。至少需要一个数字框。菜单只支持 2 至 16 个固定代码，选项或顺序变化会中止复验。命令会重新打开页面复验，不会自动授予执行权。使用时另行提供精确的 `--allow-origin` 和 `--only available`。暂限无登录、无副作用、自包含且有明确标签的计算器。

## 维护录制出的工作流

教学默认不保留示范值。若要以后重新验收，启动 `teacher-config` 或 `teacher-ui` 时可显式传入 `--keep-examples`。它会在工作区另存明文 `<任务名>.examples.json`，包含训练和验收的任务输入与预期结果。只选择非敏感材料，单独保管该文件。工作流目录、复验报告和消费者配置不包含这些示例。文件名冲突时不覆盖。

对上文录制的排序任务，先核对原版本的 `pin`，再使用录制维护模式。若录制时未保存样例，可以自行准备 `{"version":1,"name":"taught_sort","sources":"granted","examples":[...]}`，其中 `examples` 使用下文的三组示范。

```sh
printf 'PIN > '
read -r PIN
"$CLI" refresh .any2mcp/recorded/taught_sort.examples.json \
  --recorded --bundle .any2mcp/recorded/taught_sort --pin "$PIN" \
  --confirm-samples --allow-pack sort
```

多次调用同一工具时，诊断按步骤编号报告。`--restore --out 新目录` 可重新发布仍然健康的原版本。新的 `show-widget` 网页示范若带有可唯一识别的控件摘要，网页换位后可在原有授权下加入 `--confirm-widget --out 新目录` 自动重定位并复验。若更换本机 MCP 插件，另用 `--replace-peer 审核单文件`、两份 `--allow-peer` 和原有的各项操作授权。对两份已批准的数据快照，`--replace-dataset 旧摘要=新摘要` 要求列名、顺序不变，另加 `--allow-column-reorder` 可接受相同列改序。程序只发布复验成功的新版本，保留旧目录。真实软件本身的升级、恢复与客户端切换需要另行处理。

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

在源码仓库中执行 `npm run studio -- --out .any2mcp/workshop` 可复现跨提供方实验。OpenRPC 仅支持经独立核实的本机只读方法，调用需要同时批准来源和工具。WebAssembly 仅接受受限的无导入整数运算模块，须提交样例并对指定文件授权。两者都需要你事先核实目标可信。

## 使用本机单位转换

macOS 上，`discover-units --tools 目录` 从固定的单位对中选出可由本机 Darwin units 复现的工具。`learn-kit --with-units` 也可把这些工具加入批量发现。执行时显式授权 `--allow-units` 和工具名。输入必须是正十进制字符串，整数部分最多 9 位，小数部分最多 6 位。结果使用最多 12 位有效数字。

```sh
"$CLI" discover-units --tools .any2mcp/units
"$CLI" call units_kg_to_gram '{"value":"0.821"}' --tools .any2mcp/units --allow-units --only units_kg_to_gram
```

当多个单位方向都能解释相同数字时，`a2m_compare` 可在 `unitQuestions` 中列出已验证的方向。按真实业务含义在任务文件或 `a2m_learn` 输入中指定 `"conversions":[{"step":1,"from":"kg","to":"gram"}]`。步骤从 1 起算，符号来自 `a2m_catalog`。省略 `via` 时只支持直接换算。有中间示范时可标注相应步骤。授权和独立验收仍然必需。

## 使用本机 Calc 运算

macOS 上，`discover-calc --tools 目录` 可验证受信任的 LibreOffice Calc 支持的 16 种固定运算。`learn-kit --with-calc` 可批量加入。调用时使用 `--allow-calc` 与 `--only`。例如 `"$CLI" call calc_subtract '{"left":"0.704","right":"0.203"}' --tools 目录 --allow-calc --only calc_subtract`。每个数字最多 4 位整数和 3 位小数。只把数字填入固定本地模板，临时配置与禁网策略不隔离整个文件系统。此功能与 `--allow-office` 独立。

## 大目录、插件与独立配置

以下命令会实际运行受信任的本机程序并创建新目录。选择 `--with-icu` 会读取本机 ICU 的转换列表并按内置样例逐项验证。`--with-lsp` 会在临时目录中运行经版本核对的 VS Code 语言服务器，目前支持 macOS 稳定版 1.151.0。可按安装情况去掉对应选项。语言服务器只接收受限的合成文档。`--with-office` 额外运行本机 LibreOffice。

```sh
"$CLI" learn-kit --out .any2mcp/extended --with-icu --with-lsp
"$CLI" catalog 'icu' --tools .any2mcp/extended
"$CLI" export-profiles --tools .any2mcp/extended --out .any2mcp/profiles \
  --allow-icu --allow-lsp json --allow-pack sort
```

`export-profiles` 为每项获准只读操作单独启动 stdio 客户端，检查只暴露当前操作和约定指纹，再把配置和 `index.json` 一起发布到新目录。单项配置使用固定路径和版本，运行时需保留原工具目录。不会修改客户端配置。

对自己完全信任的自有单文件 MCP 服务，`discover-peer <file> --confirm-peer` 可以启动服务并列出受支持方法。`learn-peer <file> --confirm-peer --operation <远端方法> --name <本地别名> --examples <文件> --tools <目录>` 使用三到十二组样例核对结果。样例文件为 `input` 和 `output` 对象的数组，末条独立留出。运行时同时要求 `--allow-peer <file>` 和 `--allow-peer-tool <本地别名>`。只接受受限 SDK 导入和扁平字符串契约，模块限制不能提供系统级隔离。请勿运行未审阅代码。

学习服务最多接受 256 项基础操作。支持 MCP 资源的客户端可以先读 `any2mcp://catalog/index`，再按需读取各组声明。支持提示词的客户端可使用 `teach_from_examples`、`compare_routes`、`verify_after_change`。若示范中有可见的中间交接值，可在至少两条训练记录中提供有序的 `via` 字符串数组，表示相邻步骤间传递的一个值。每个位置必须出现不同值，末条留出不带 `via`。默认搜索最多三步，可设 `maxSteps` 至四步。大目录的实际调用上限可用 `maxCalls` 调高至 512，示例和中间值都可能交给获准操作。

在源码仓库运行 `npm run library -- --out .any2mcp/library --with-lsp --with-office`，可生成离线工具目录、每项独立配置和学习服务。实验使用内置合成数据与已审核的本地配送服务，目录数量随安装环境改变。浏览 `.any2mcp/library/index.html` 无需启动客户端。

## 从样例生成可复验的工具包

安装包内的 `generate` 可以读入一个或多个任务文件。先将下面的示例保存为 `distinct.json`。输入的换行按 JSON 方式转义。

```json
{
  "version": 1,
  "name": "distinct_items",
  "sources": [{"kind": "catalog", "name": "sort_unique"}],
  "examples": [
    {"input": {"lines": "z\na\nz\n"}, "output": {"items": "a\nz\n"}},
    {"input": {"lines": "blue\nblue\n"}, "output": {"items": "blue\n"}},
    {"input": {"lines": "3\n2\n3"}, "output": {"items": "2\n3\n"}}
  ]
}
```

```sh
"$CLI" generate distinct.json --tools .any2mcp/kit --allow-pack sort --confirm-samples --out .any2mcp/distinct
"$CLI" call distinct_items '{"lines":"B\nC\nB\nA"}' --tools .any2mcp/distinct/tools --allow-pack sort --workflow .any2mcp/distinct/distinct_items.json
```

生成器用前两组样例选择字段对应关系，通过独立 MCP 会话复验全部三组。核对 `.any2mcp/distinct/report.json` 后，可将同目录 `mcp.json` 的配置用于本机客户端。配置绑定工作流和工具摘要。移动目录后需要重新导出。源文件不随产物复制，请自己保留样例用于 `verify distinct.json --project`。

只使用非敏感测试样例。`--confirm-samples` 会允许多个候选尝试不同参数，默认可能传递所有任务输入和中间字段。请在授权前核对每个候选。工具包只能自动组合只读操作。指定 2 至 16 个任务文件会同时得到两份可选的客户端配置。`mcp.json` 每项任务一个独立的 MCP 服务，`gateway.json` 通过一个 stdio 入口公开全部任务。选用其中一种，避免重复注册。入口只接受已审核的任务名、整包摘要及所需授权，每次调用会启动仅承担该项任务的独立工作进程。生成后保留整包目录和文件位置，另存可信的摘要与任务文件用于维护。

## 重复使用同一工具和核对多个来源

任务文件和 `a2m_learn`、`a2m_compare` 的参数可包含 `"maxUsesPerTool":2`。它允许在同一流程中使用一个已授权工具两次，例如分别按左右两个货号查价。支持 1 至 4，默认 1。整个任务仍最多 4 步。重复模式下每次调用都用独立的 `call1`、`call2` 等步骤标识，`from` 仍按提供工具及字段限制数据流。

若两至四个只读任务使用相同的输入输出示例和留出行，且你已授权把每个输入交给所有这些任务，可以在多项目 `generate` 中增加 `--agree-as price_gap`。成功后多出 `agreement.json`。该入口只公开名为 `price_gap` 的操作，要求所有任务返回的全部公开字段逐一完全相等。任意一方拒绝或结果不同，客户端不会得到候选值。领域、数据版本和计量单位需自行核对。使用共同程序或数据源的任务可能同时算错。

重新生成整包时，在 `refresh --out 新目录` 上再次指定 `--agree-as price_gap` 才会导出该入口。也可在已有 `serve-batch` 启动参数末尾增加同名选项，在运行时执行逐次对照。仅直接启动不会重放教学样例。请保留原有整包摘要并审阅授权范围。

## 维护整包和恢复旧版

用 `refresh 第一个项目.json 第二个项目.json --bundle 整包目录 --pin 整包摘要 --confirm-samples` 加上实际选中工具的授权，检查每项公开任务。摘要来自已审核的生成报告顶层 `pin`。较早版本可用 `batch-pin 任务名一=任务摘要一 任务名二=任务摘要二` 根据分别留存的可信配置计算。请勿从待检目录自行取值作为信任依据。

重新学习时增加 `--out 新目录` 和相应读操作许可。恢复已保留的历史版本时，传入该历史目录及其摘要，另加 `--restore --out 新目录`。原始来源仍需可用，若任一旧行为无法复验则不导出。更换数据快照时，需要同时授权原文件和新文件，用 `--replace-dataset 旧摘要=新摘要` 明确指定替换关系，保留样例预期与列顺序。快照更新和自动重学分开操作。

## 在授权目录中自动选工具

`generate` 支持 `"sources":"granted"`。在前面的 `distinct.json` 中将 `sources` 数组替换为这个字符串后，增加 `"maxSteps":1` 与 `"maxCalls":512`。为这次搜索传入 `--discover` 和 `--confirm-samples`。下例授权三个程序参与尝试，最后只会保留确实使用的项。未通过授权的程序不会收到样例。

```sh
"$CLI" generate distinct.json --tools .any2mcp/kit --allow-pack sort --allow-pack cut --allow-pack wc \
  --discover --confirm-samples --out .any2mcp/found
```

单项使用时，`refresh` 接受任务目录和审核过的配置中的 `--pin`。它会复验先前的工作流，输出每个样例完成的步骤、中断位置与不匹配的字段。在 `.any2mcp/found` 内，找到 `mcp.json` 参数中的 `--pin` 后一项。将其与独立保存的摘要核对后，在下列提示处粘贴。

```sh
printf 'PIN > '
read -r PIN
"$CLI" refresh distinct.json --bundle .any2mcp/found --pin "$PIN" --allow-pack sort --confirm-samples
```

健康时不会生成副本。对明确内嵌的 JSON、网页计算器和已声明查询，`--out 新目录` 可按失败步骤尝试重新学习。只能修复与原接口和权限相容的变更。原工作流、清单及现有客户端保持不变，需核对新报告后再决定是否切换。

## 更多来源

- `learn-table 本机地址 --name quote --examples 文件` 使用三组 `{"input":{"key":"P01"},"output":{"price":"1340"}}` 形式的对象组成的 JSON 数组。前两组推断可见表格、唯一键和目标列，第三组独立验证。与 `--key` 和 `--caption` 互斥。仅处理已授权的本机静态页面。执行另需 `--allow-origin`。
- `import-spec 文档 --origin 本机来源 --operation 操作名 --lookup-key 列名` 将一个已审核的 OpenAPI GET 根数组读成按键查询。只支持当前响应中的 1 至 256 条对象，另加的 `key` 在本地匹配。请确认服务只读且无登录、无敏感数据。

- `learn-site <urls...> --confirm-read` 读取逐项指定的本机同源测试页面，从可见静态表格推断唯一查询键。发现阶段不执行站点脚本或访问其他链接。运行时按 `--allow-origin` 授权。
- `learn-dataset 文件 --name 工具名` 从本地 CSV、TSV 或 JSON 对象数组生成按键查询。`--key` 指定键，重复 `--column` 限制输出。只在已审核的小型非敏感数据上使用，`--allow-dataset 文件` 按内容摘要和格式授权。文件更新后需要重新审核和学习。
- `learn-site` 也接受同一容器下一组 `article` 内的 `dl` 键值记录，仅适用于明确授权的本机静态页面。
- `learn-dataset` 支持已审核的简单 XLSX 和 ODS 离线快照。仅支持一个可见的矩形数据表，拒绝公式、宏、外链和隐藏内容。文件上限 512 KiB，解包总量上限 4 MiB。读取不需要本机 Office。按 `--allow-dataset 文件` 另行授权。
- `learn-dataset` 还可读取可信的单表 SQLite 离线导出。文件最大 512 KiB、最多 2,048 行。需受信任的 Python 3.11+、SQLite 3.37+ 和 `deserialize`、`setlimit` 支持。不要提供在用的数据库或带有敏感数据的文件。
- `learn-vim --name 工具名 --examples 文件 --confirm-vim` 在系统 Vim 中试验固定文本动作，`--allow-vim` 授权调用。仅适用于满足本机探针要求的环境。示例为 3 至 8 对 `input` 和 `output` 字符串组成的数组。可在学习时添加 `--max-steps 2`，在已验证的固定编辑动作中尝试两步组合。

## 从接口和原生控件学习

`import-graphql schema.graphql --url 本机地址` 从 SDL 编译固定查询。执行前须确认目标服务确实只读。`learn-widget` 可从输入输出对学习纯计算网页的控件路径，`--confirm-widget` 允许实际试按按钮。这两类工具均需 `--allow-origin`。

`learn-editor` 用标准安装的 macOS 正式版 VS Code 和临时测试窗口学习文本转换。学习时需要 `--confirm-editor`，每次调用时需要 `--allow-editor`。窗口内容会在屏幕短暂可见，临时文件可能含文本。避免在敏感内容上使用。

`import-spec` 编译本地 OpenAPI 文档中的 GET 声明，返回支持与拒绝列表。`learn-json` 结合已知只读 URL 和多组输入输出，推断参数别名、嵌套字段和结果集合。只有在明确加入 `--confirm-read` 后才会向该地址发起真实查询。分页需要用户列出参数和总数路径。使用时通过 `--allow-origin` 与 `--only` 指明批准的来源和工具。

`learn-native` 在 macOS 上编译用户审阅过的单个 Swift 测试面板，并尝试不同输入、按钮和输出组合。源代码以当前账户权限执行。仅对可信、所有操作均为纯计算的测试源码传入 `--confirm-native`。调用时要用 `--allow-native 文件` 提供匹配原摘要的源码。安装包不包含开发用的 Swift 测试面板、Python 服务或 JSON Server。

## 扩展工具和角色

如需额外验证本机安装的 LibreOffice，将 `--with-office` 传给 `learn-kit`。它使用临时配置目录和合成数据测试 Writer 和 Calc。调用时仍需 `--allow-office`，建议再用 `--only` 选择具体操作。安装包不附带 LibreOffice。

已有工作流时，用 `draft-team 文件 --out 团队文件` 生成角色分工，`team-plan 团队文件` 预检后，`config --team 团队文件` 给出只公开组合工具的启动配置。上述命令都需附带相应的 `--tools` 和授权。`agent-config 团队文件 --role 角色名` 会单独授予该角色的基础工具，可自主传参。角色进程共享本机账户。若需要由流程强制约束字段来源，只分发组合工具配置。

如果已有独立读回规则，可以在 `draft-team` 时加入 `--readback 规则文件` 和 `--write-journal 日志目录`，为最后一次写入生成单独的观察角色。请审核生成的查询键和状态标记。后续用 `--team` 时只需提供团队文件、原授权及相同的日志目录。

查表和搜索工具发生文案变更时，`repair 请求文件 --out 新目录` 可结合原清单、来源和明确的 `--only` 范围生成经过样例复验的候选，须审核后再部署。完整格式和示例见私有源码仓库中的 `docs` 目录。

## 从同一组示范生成完整工具

下面的例子只用本地文件。准备 `stock.csv` 和 `lookup.json`。同名文件也在源码的 `examples/labels` 目录里。

```csv
货号,字段
A10,stockCount
B20,boxWidthCm
C30,parcelWeight
D40,billingStatus
E50,deliveryZone
```

```json
{
  "version": 1,
  "name": "product_field",
  "routes": [[{ "kind": "dataset" }]],
  "examples": [
    { "input": { "sku": "A10" }, "output": { "field": "stockCount" } },
    { "input": { "sku": "B20" }, "output": { "field": "boxWidthCm" } },
    { "input": { "sku": "C30" }, "output": { "field": "parcelWeight" } },
    { "input": { "sku": "D40" }, "output": { "field": "billingStatus" } }
  ]
}
```

```sh
CLI=./node_modules/.bin/any2mcp
"$CLI" preview-lesson lookup.json
"$CLI" learn lookup.json --allow-dataset stock.csv --confirm-samples --out observed
```

第一条只检查示范结构。第二条用前两行推断文件中的列，用 C30 验收单步，用 D40 单独验收最终工具。审核 `observed/mcp.json` 后可将其中的服务配置交给支持 stdio 的 MCP 客户端。调用 `product_field` 并传 `{"sku":"E50"}`，应得到 `{"field":"deliveryZone"}`。文件路径和内容摘要会固定在授权和部署中，请保持原文件可用。示范窗口和模拟服务器只在源码仓库中提供。

## 只给起点和终点

若不清楚涉及的文件、操作或执行顺序，将前一节的 `lookup.json` 中的 `"routes": [[{ "kind": "dataset" }]]` 改成 `"sources": [{ "kind": "dataset" }]`，保存为 `find.json`。执行以下命令，使用同一份 `stock.csv`。

```sh
CLI=./node_modules/.bin/any2mcp
"$CLI" discover find.json --allow-dataset stock.csv \
  --confirm-samples --confirm-handoffs --out located
```

一个 `dataset` 声明覆盖命令行中逐份批准的文件。重复 `--allow-dataset` 可组合多份文件。系统搜索最多四步的只读流程，单独验证后才发布 `located/mcp.json`。有多个同样短的候选时退出码为 2，不创建目标目录。可在训练区加入能区分选择的新记录，仍将最后两行留作验收。`--suggest-keys` 允许从来源选择并显示一个建议查询的键。`--keep-examples` 可保存含原始示例和推断中间值的 `located/evidence/project.json`，供 `refresh` 使用。

`--confirm-handoffs` 表示允许已明确批准的工具接收来自不同候选步骤的试算值。请仅使用可信只读程序和非敏感数据。其他来源和窗口用法见私有仓库的 `docs/discover.md`。

## 从多个输入和答案发现依赖

在 `find.json` 声明 `"topology":"graph"`，或给出多个输入字段或多个输出字段。与线性示范一样，最后两行用于复验。每个字段都要在训练区变化。每条输入可以有 1 至 4 个字符串，每条输出有 1 至 8 个字符串，整个任务最多 4 步。以下是一个可单独运行的小例子。先将两份内容分别保存为 `items.csv` 和 `pair.json`。

```csv
sku,code,label
A10,stockCount,库存
B20,boxWidthCm,箱宽
C30,parcelWeight,包裹重量
D40,billingStatus,缴费状态
E50,deliveryZone,配送区
F60,warehouseCode,仓库
```

```json
{
  "version": 1,
  "name": "product_pair",
  "sources": [{ "kind": "dataset" }],
  "maxSteps": 2,
  "examples": [
    {"input":{"left":"A10","right":"B20"},"output":{"field":"stockCount","label":"箱宽"}},
    {"input":{"left":"B20","right":"C30"},"output":{"field":"boxWidthCm","label":"包裹重量"}},
    {"input":{"left":"C30","right":"D40"},"output":{"field":"parcelWeight","label":"缴费状态"}},
    {"input":{"left":"D40","right":"E50"},"output":{"field":"billingStatus","label":"配送区"}}
  ]
}
```

```sh
./node_modules/.bin/any2mcp discover pair.json --allow-dataset items.csv \
  --confirm-handoffs --confirm-samples --out pair
```

用 `pair/mcp.json` 启动 MCP。传入 `{"left":"F60","right":"A10"}`，可得到 `{"field":"warehouseCode","label":"库存"}`。在 `pair/report.json` 中检查 `discovery.graph` 的取值列和依赖。

接入现有工具时，在 `sources` 中增加 `{"kind":"catalog","name":"工具名"}`，并给出 `--tools`、逐个 `--only` 和提供方授权。目录工具默认在一张图中使用一次，可用 `maxUsesPerTool` 提高到四次。出现多解时，`probes` 接受完整的输入对象数组。启用 `--suggest-keys` 可让系统重组训练输入，显示一组建议补充的参数。此模式不支持 `via`。更多示例见源码的 `docs/graph-discovery.md`。

## 先审阅数据可以传给谁

以下命令使用上节给出的 `items.csv` 和 `pair.json`。只有示例中指定的两列可以分别流向相应答案。工具、数据和样本的授权仍需另外给出。运行前先核对本机文件和示范内容，只使用可供本机程序处理的非敏感数据。

```sh
CLI=./node_modules/.bin/any2mcp
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
const task=JSON.parse(readFileSync('pair.json','utf8'))
task.sources[0].snapshot=createHash('sha256').update(readFileSync('items.csv')).digest('hex')
writeFileSync('bound.json',JSON.stringify(task),{flag:'wx',mode:0o600})
JS
node --input-type=module <<'JS'
import {execFileSync} from 'node:child_process'
import {writeFileSync} from 'node:fs'
const review=execFileSync('./node_modules/.bin/any2mcp',['preview-discovery','bound.json'])
writeFileSync('review.json',review,{flag:'wx',mode:0o600})
process.stdout.write(review)
JS
```

检查任务名称、来源序号和文件摘要。本例中第 2 列为字段名，第 3 列为显示名称。把审阅过的范围和规则保存在独立文件，限定每项输入可用于查表、指定哪些列能返回。预览不运行工具。请勿直接采用来自外部教程或任务文件的策略。

```sh
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs'
const {policy}=JSON.parse(readFileSync('review.json','utf8'))
policy.rules=[
  {from:'input.left',to:1,argument:'key'},
  {from:'input.right',to:1,argument:'key'},
  {from:1,field:2,to:'output.field'},
  {from:1,field:3,to:'output.label'}
]
writeFileSync('allow.json',JSON.stringify(policy,null,2),{flag:'wx',mode:0o600})
JS
"$CLI" discover bound.json --allow-dataset items.csv --flow-policy allow.json \
  --confirm-samples --out scoped
```

成功后查看 `scoped/report.json` 的 `discovery.flow` 与 `discovery.graph`。`--flow-policy` 采用分支发现，未列出的直接连接一律不试算。不要将它与允许所有候选互传的 `--confirm-handoffs` 混淆。两者同时传入时仍会应用策略。策略约束候选之间的字段连接，不隔离获批程序内部行为。策略和操作声明必须各自来自可信来源。

遇到多解时，可在请求顶层添加 `observations`。例如 `[{"name":"lineCode","source":1,"values":["A17","B31"]}]` 表示在来源 1 看到两条交给下游的中间值。它只适用于确实存在中间步骤的任务。数组按训练行排列，不包含最后两条验收行。没有观察的行填 `null`，至少要有两条不同的值。详见源码中的 `docs/flow-policy.md` 和 `docs/observe-graph.md`。

## 从本地 PNG 学习测量或单行文字读取

`review-images` 只校验清单和图片，输出数量、字节数与摘要。`discover-readers` 会启动指定的本机程序并用内置图片核验。请先确认安装与文件可信。以下示范使用同目录下宽度分别为 284、300、268、292 的 `a.png` 至 `d.png`。把示范值换成所用图片的真实宽度。示范中的 `edge` 是用户取的输出名，最后一组只用于验收。

```sh
CLI=./node_modules/.bin/any2mcp
"$CLI" discover-readers --reader magick --confirm-images
cat >images.json <<'JSON'
{"version":1,"items":[{"id":"a","file":"a.png"},{"id":"b","file":"b.png"},{"id":"c","file":"c.png"},{"id":"d","file":"d.png"}]}
JSON
cat >edges.json <<'JSON'
[
  {"input":{"image":"a"},"output":{"edge":"284"}},
  {"input":{"image":"b"},"output":{"edge":"300"}},
  {"input":{"image":"c"},"output":{"edge":"268"}}
]
JSON
"$CLI" review-images images.json
"$CLI" learn-image images.json --reader magick --examples edges.json \
  --name measure --tools measurements --confirm-images
"$CLI" call measure '{"image":"d"}' --tools measurements \
  --allow-reader magick --allow-images images.json --only measure
"$CLI" config --tools measurements --allow-reader magick \
  --allow-images images.json --only measure
```

学习时可加 `--expect-images` 和已审阅的图集摘要。可同时选用 `magick`、`exiftool`、macOS 的 `sips`，分别重复 `--reader` 和 `--allow-reader`。它们必须与文件头的宽高一致。也可单独选用 `tesseract` 学习一行英文字母或数字，此时示范值应改为图中文字。识别结果可能有误，需要独立核对。

图集限同目录的 3 至 64 个不同 PNG，每个文件最多 4 MiB、每边最多 4096 像素、面积最多 4194304 像素，合计最多 32 MiB。只接受非交错 8 位灰度或 RGB，可有透明通道，仅含 IHDR、IDAT 和 IEND。带附加元数据的图片会被拒绝。每次调用均复核整个图集。增加图片请将新清单传给 `learn-image`，提供原示范、原参数、`--previous measurements/measure.json --pin 原工具指纹` 和新的 `--tools` 目录。在授权新图集之前请核对 `diff` 报告。基础工具的 `config` 自动携带所选目录的版本摘要，它与上述单个工具指纹用途不同。

本机工具及其依赖需要单独安装。私有安装包不含浏览器教学界面和示范素材，源码仓库中的 `docs/raster.md` 说明如何运行。程序以本机用户权限运行，请仅处理可信、获准的文件。

## 从自有 Python 模块推断调用

需要可信的本机 CPython。以下示例在当前目录创建一个小型换算模块与三组样例。只使用自己审核过的源码。静态检查适用于单文件的纯计算子集，运行进程并非系统级沙箱。具体安装位置及限制请看源码仓库的 `docs/python-engine.md`。

```sh
CLI=./node_modules/.bin/any2mcp
cat >pages.py <<'PY'
def full_pages(length: int, size: int):
    return length // size

def sheets(length: int, size: int):
    return {"count": (length + size - 1) // size, "last": length % size}
PY
cat >pages.json <<'JSON'
[
  {"input":{"batch":"5","total":"17"},"output":{"boxes":"4"}},
  {"input":{"batch":"6","total":"46"},"output":{"boxes":"8"}},
  {"input":{"batch":"9","total":"73"},"output":{"boxes":"9"}}
]
JSON
"$CLI" inspect-python pages.py
```

对照源码、函数名和签名。将 `DIGEST` 设为你审阅过的 `sourceDigest`。首次学习输出到一个新目录。

```sh
DIGEST=审阅过的源码摘要
"$CLI" learn-python pages.py --expect-source "$DIGEST" \
  --candidate full_pages --candidate sheets --name pack_size \
  --examples pages.json --confirm-python --tools packing
"$CLI" call pack_size '{"batch":"7","total":"36"}' --tools packing \
  --allow-python pages.py --allow-function pack_size --only pack_size
"$CLI" config --tools packing --allow-python pages.py --allow-function pack_size --only pack_size
```

结果是 `{"boxes":"6"}`。固定的函数为 `sheets`，执行顺序为 `total`、`batch`。仅返回 `count` 对应的字段。运行时拒绝非规范整数、未授权来源、程序变化及输出结构变化。配置里的 `--pin` 绑定所选工具，程序升级后应保留原文件和清单并重新验收。语义对称导致多解时，优先增加能区分算法的示范，或用 `--bind total=length` 明确提供已知的参数关系。

批量学习见源码中的 `docs/python.md`。`preview-python-kit` 先核验计划和允许的模块，`learn-python-kit` 用 `--expect-plan` 固定审阅结果。所有工具都通过后才创建目标目录。对模块的授权与每个工具别名的授权相互独立，批量生成不会自动开启服务。
