# 让 AI 找到并编辑尚未打开的笔记

> 打开森林徒步这篇笔记，把正文中的九点改成十点，保留原来的标题和其他文字。

打开应用时，编辑区里是“读书会”。侧栏还有“摄影展”和“森林徒步”。模型需要从服务拿到可选标题，切到“森林徒步”，读出原来的时间和地点，决定如何改，再检查应用返回的内容。任务里没有提供正文、控件名、工具名或点击顺序。

## 从自己的应用生成服务

使用 Node.js 20.19+ 和 Chrome。在仓库根目录安装依赖、构建，换成自己已审阅且允许试用的单页入口。只能处理本机可离线运行的应用副本。不要使用个人账户或敏感数据。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js live-explore /path/to/notes/index.html \
  --asset style.css --asset script.js \
  --confirm-open --confirm-edit --confirm-store --out .any2mcp/my-notes
```

单文件页面移除两项 `--asset`，其他应用按需列出入口实际引用的样式和脚本。`--confirm-edit` 允许在临时副本里试用候选动作。省略 `--confirm-store` 时，退出就清空本次操作。授权保存时，服务在本机目录的 `data.json` 保留明文数据，独立于浏览器个人资料和应用原文件。工具返回值、截图和模型记录也可能含有正文。

1. 查看 `report.json` 的 `actions` 和 `identity.documents`。未通过两轮验证的侧栏不会获得 `web_open_document`。搜索另行验证，证据在 `identity.documents.search`。实际可调用的工具以 `actions` 为准。
2. 在支持 stdio 的 MCP 客户端中加入 `mcp.json` 里的服务。启用 `--confirm-store` 后还会生成 `read-only.mcp.json`。只查看时用这份配置，可以使用已验证的切换和搜索工具，不会获得修改工具。客户端会看到侧栏上所有可用的标题、当前文档和应用的可见内容。
3. 让 AI 自己读取状态、决定下一步。先试着新建两篇不同的笔记，再另开一轮对话，要求只更新其中一篇。最后用只读连接分别打开两篇，核对正文。请保留原服务目录和已核对的摘要。

### 模型能看到什么

`web_read` 以及每个动作的返回值都带有可见控件。以下截取一个已经生成的 QuickNotes 服务的部分字段。

```json
{
  "documents": { "active": "读书会", "titles": ["读书会", "摄影展", "森林徒步"] },
  "controls": [
    { "kind": "document", "label": "Open document", "row": "森林徒步", "tool": "web_open_document" }
  ]
}
```

模型可以调用 `web_open_document({"row":"森林徒步"})`。收到 `switched`、当前标题和完整正文后，它才有足够信息构造 `web_set_start_typing_your_note({"document":"森林徒步","value":"周六十点在北门集合"})`。正文工具来自该应用的占位文本，在 Scribble 中对应 `web_set_write`。这些示例调用来自实际任务，演示不会将其传给模型。

- 服务按当前完整标题查找，只有其他标题可供切换。`documents.offscreen` 列出需要滚动才能操作的标题。用同一条 `web_open_document` 打开屏外记录，服务会滚动并重新核对目标，成功时返回 `switched.scrolled: true`。列表重新排序后，下一步以最新回读为准。
- 多条记录时，更新和删除需要提供当前标题 `document`。重命名后立即改用新标题。缺少目标、重名、填入旧标题、标题无法核对或界面与证据不符时，服务会拒绝或中止。只有一条笔记时，编辑字段可以只传 `value`。
- 打开文档会改变当前视图。生成器和服务都比较切换前后受支持的应用存储。检测到变化时停止，不将这次变化写入工作目录。页面脚本仍会运行，只能试用可信的应用。
- 只读查询可以不提标题。例如“去看照片作品的活动时间和地点是什么？” 模型先根据问题判断是否需要按主题找一篇文档。需要时仅给它候选标题和用户问题，借此避免当前选中项和日期干扰判断。选择后必须切换到目标，才能用正文回答。选择结果在 `session.json` 的 `readingTarget`，完整界面仍保留在记录中。此步骤仅用于单个保存数据的应用且本轮为读取。标题语义接近时仍可能选错。
- 自带的 `live-agent` 从服务描述和最新视图构造可选动作。请求中只有一个可识别的完整标题时，更新前优先约束到该文档。创建任务会先要求产生新草稿。模型仍可能理解错用户意图。第三方客户端有自己的规划逻辑，服务端只能验证实际请求的目标与界面是否一致。只读查询请用只读配置。

### 按原文片段搜索

例如，在 Scribble 调用 `web_search_documents({"query":"青石桥"})`。服务用应用自己的搜索框筛选标题和正文，清空筛选后核对当前记录、编辑区、标题顺序和受支持的存储是否保持原样，再返回匹配的标题 `matches`。查询词不能为空，最长 120 个 UTF-16 代码单元，也受原输入框限制。搜索工具须通过标题、正文、多条命中和空结果四种[检索试验](../../src/live/document-search.ts)。

若只匹配“旧城手记”，用 `web_open_document({"row":"旧城手记"})` 读取完整正文。已选中时直接核对编辑区。自带的 `live-agent` 在启用存储、只有一个合适的搜索窗口且目标未指定标题时，可以从用户原话提取检索词。进入该流程后，零条或多条命中都会停止后续操作，`session.json` 的 `documentSearch` 记录词语和命中项。其他客户端应自行检查命中数量和正文，再决定是否编辑。

## 用两款笔记应用复验

先检查 [QuickNotes](persistence.md#quicknotes-重连验证) 和 [Scribble](#scribble-文档切换验证) 的固定版本、许可与存储方式。按 [QuickNotes 示例](persistence.md#用-quicknotes-试用笔记工具)获取页面，再用下方命令复核并获取 Scribble。已有 Scribble 时，在第二行末尾加 `--verify`。两组实验共用原件，服务和测试记录分别写入新目录。

```sh
node examples/persistence/fetch.mjs --out .any2mcp/persistence/pages --verify
node examples/documents/fetch.mjs --out .any2mcp/documents/scribble
```

准备好[本机模型](../desktop/live.md)后，按需运行任一组。

```sh
node examples/live/local.mjs --documents --out .any2mcp/multi-notes
node examples/live/local.mjs --notebooks --out .any2mcp/search-notes
```

已有支持 JSON Schema 输出的本机模型服务时，改用下面的入口，按实际情况替换端口和模型别名。两组实验都可加 `--visible` 显示操作窗口，或用 `--quick 目录` 和 `--scribble 目录` 指定已有原件。双应用任务会把两个应用的可见内容一起交给模型。

```sh
node examples/documents/demo.mjs --endpoint http://127.0.0.1:18747 --model local-operator --out .any2mcp/multi-notes
node examples/notebooks/demo.mjs --endpoint http://127.0.0.1:18747 --model local-operator --out .any2mcp/search-notes
```

**[搜索与滚动六项验收](../../examples/notebooks/demo.mjs)** 使用 QuickNotes 的 12 篇和 Scribble 的 18 篇[合成笔记](../../examples/notebooks/samples.mjs)。依次按正文查原文、检索后改时间、按标题打开屏外记录修改时间、跨应用复制修改后的笔记。最后验证查无结果和命中两篇时均不写入，后者即使有编辑权限也要保留原文。

**[文档切换九项验收](../../examples/documents/demo.mjs)** 从应用初始状态开始。

| 轮次 | 要验证的行为 |
| --- | --- |
| 1–3 | 分三次新建森林徒步、摄影展和读书会。每次保留之前的笔记 |
| 4 | 打开列表末尾的森林徒步，只修改时间，地点和其余记录不变 |
| 5 | 问“看照片作品的活动”时间地点，任务没有笔记标题。只读服务打开摄影展，模型回答包含原文，版本不变 |
| 6 | 将摄影展改名为城市摄影，正文不变 |
| 7 | 进入 Scribble，填写应用启动时已有的空白草稿 |
| 8 | 从 QuickNotes 取出森林徒步，将标题与修改后的正文复制到 Scribble 新笔记。源应用无写入 |
| 9 | Scribble 重开时显示森林徒步。找到菜谱，修改一个食材，保留另一条笔记 |

两组实验都为各轮启动独立模型客户端。每轮结束后换一个只读 MCP 进程，沿侧栏重新打开每条记录，核对每篇标题、正文、排列和数据版本。程序不会解析存储文件来获取答案。只有全部通过才生成 `checks.json` 和 `replay.html`。打开回放，在操作详情中查看参数与结果，`session.json` 包含模型实际调用，`reopened.json` 包含复验读数。

## 已知边界

支持单页中的一个文档列表、一个标题文本框和一个正文文本区，可另有一个初始为空的搜索框。最多 32 条记录，所有条目都须已在页面中渲染。允许沿列表或页面纵向滚动到目标。标题必须完整、非空、互不重复、最长 120 个 UTF-16 代码单元，不能是路径。重叠、截断、虚拟滚动、富文本和多标签窗口尚未覆盖。

允许应用为未命名草稿显示受识别的占位标题。若启动时已有空白草稿，先编辑并命名它，再要求新建。写入工具一次填写整个字段，最长 512 个 UTF-16 代码单元。

成功的切换证据只覆盖试验中的界面行为。观察窗口有上限，无法排除更晚的后台写入或应用自身改错其他记录。每次编辑独立保存，批量任务中断时请先重连核对。只读复验覆盖上述演示，其他任务的模型口头回答不能替代核对。

## Scribble 文档切换验证

[Scribble](https://github.com/khdxsohee/scribble/tree/02e283e91085338039735f2c9da73dc1dc17450b) 是一款双栏纯文本笔记应用。固定版本为 `02e283e91085338039735f2c9da73dc1dc17450b`，采用 [MIT 许可](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/LICENSE)，版权署名为 Khalid | Halcyonx。获取脚本会保留原版许可和版权声明。

### 获取和复核原件

[获取脚本](../../examples/documents/fetch.mjs) 调用本机 `curl` 下载该提交的 `LICENSE`、`index.html`、`style.css` 和 `script.js`。四个文件的 SHA-256 全部匹配后，才会原样写入新目录。`--verify` 离线复核这四个文件。两个步骤都不会执行网页代码。

对上方已下载的样本运行离线核验。

```sh
root=.any2mcp/documents
node examples/documents/fetch.mjs --out "$root/scribble" --verify
```

### 上游应用的行为

- [页面结构](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/index.html#L10-L23)将搜索框和新建按钮放在左侧，编辑区用 `title`、`write…` 两个占位文本标识标题和正文。首次打开时应用会自动创建一条空白笔记。
- [列表渲染和点击处理](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/script.js#L15-L32)把标题和一小段正文放在同一个可点击的列表项内。[样式表](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/style.css#L8-L13)用深底浅字标出当前项。要确认打开了哪一条，应读回编辑区的标题和完整正文。
- [保存逻辑](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/script.js#L33-L55)在输入时立即写入 `localStorage`，停止输入 600 毫秒后才刷新侧栏。新建的笔记排在首位。重开时应用选择第一条，即使上次编辑的是另一条。

### 在离线副本中验证

审阅原件后运行下面的命令。只授权入口和它引用的两个本地资源。`--confirm-store` 允许服务将应用数据保存在 `$root/tools/data.json` 中。文件内包含明文笔记，请只用合成数据并保持目录私有。

```sh
node dist/cli.js live-explore "$root/scribble/index.html" \
  --asset style.css --asset script.js \
  --confirm-open --confirm-edit --confirm-store --out "$root/tools"
```

查看 `report.json`，用同目录的 `mcp.json` 连接客户端，先调用 `web_read`。实际能执行的操作以本次生成报告、工具列表和界面回读为准。上游的删除动作需要浏览器确认框，本例不使用。

可以用以下任务检查是否真的切换了文档。

1. 将初始空白笔记改为“晨练”，正文写“北门集合”。新建“采购”，正文写“买两个水杯”。
2. 等侧栏更新，切回“晨练”，核对标题和原文。只将这一条的正文改为“南门集合”。
3. 关闭服务，用同一份配置重连。检查“采购”仍是“买两个水杯”，再打开“晨练”核对“南门集合”。若工具列表缺少切换操作，或无法核对两条记录，这项验证就没有通过。
