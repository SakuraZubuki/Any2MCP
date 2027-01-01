# 让 AI 下次打开应用时接着工作

先让 AI 在笔记应用里记一条集合通知。关闭客户端，再让它把集合时间改晚一小时。第二次请求无需带上原文，AI 要自己打开同一个服务，从编辑框读出现有内容并修改。第三次可以换一个只读客户端，查看真的留下了什么。

## 用自己的应用

需要 Node.js 20.19+、npm、Chrome，以及可信、可离线使用的本机 HTML。这个功能只适合应用本身用本地存储保留业务数据的场景。如果应用关掉页面就丢掉草稿，MCP 也不会替它提交。

```sh
npm ci --ignore-scripts
npm run connect -- /path/to/notebook.html
```

有额外样式或脚本时传入 `--asset style.css --asset app.js`。有多个文档时重复使用 `--page`，详见[跨页生成](navigation.md)。

1. 核对文件，输入 `OPEN` 允许打开、运行页面并生成只读预览。
2. 选择 `STORE` 允许在临时副本中试用、生成操作工具，并在服务目录保留应用数据。`TEST` 仍只进行临时操作。直接回车只生成预览。
3. 保留输出的服务目录和摘要。可输入任务让[本机模型](../desktop/live.md)动手，也可按回车只取得服务配置。下次直接连接同一个服务，重新生成会得到另一份独立数据。

## 用 QuickNotes 试用笔记工具

先看 [QuickNotes 的来源、许可和校验](#quicknotes-重连验证)。以下命令在仓库根目录运行，入口来自固定上游版本。生成器接收文件和授权，自行试出怎样新建、填写标题和编辑正文。

```sh
npm ci --ignore-scripts
npm run build
node examples/persistence/fetch.mjs --out .any2mcp/persistence/pages
node dist/cli.js live-explore .any2mcp/persistence/pages/index.html \
  --confirm-open --confirm-edit --confirm-store --out .any2mcp/notebook
```

将 `.any2mcp/notebook/mcp.json` 中的服务条目加入支持 stdio 的客户端。先调用 `web_read`，让 AI 根据当前控件选择操作。分别在三个新连接里试以下任务。

> 新建一条笔记，标题填写春日远足，正文只写周六九点在北门集合。

> 继续编辑上次打开的那条笔记。把集合时间从九点改成十点，保留标题和其余文字。不要新建笔记。

> 上次保存的集合通知是什么？

最后一轮可以只用 `.any2mcp/notebook/read-only.mcp.json`。该配置发布 `web_read` 和视口截图，通过相应验证后还可能发布 `web_open_document` 和 [`web_search_documents`](documents.md#按原文片段搜索)。读到的数据也可能敏感。要限定助手只能读取，请只提供这一份配置。直接给第三方客户端完整配置会开放已发布的所有编辑工具。

### 用本机模型继续

核对 `report.json`，将下方 `PIN` 换成首次生成时保存的摘要。每次换新的输出目录，服务目录始终不变。需要提前[配置本地模型和摘要](../desktop/live.md)并准备 `llama-server`。

```sh
node examples/live/local.mjs --agent .any2mcp/notebook --pin PIN \
  --confirm-open --confirm-edit --confirm-store \
  --goal '把原笔记里的集合地点改为南门，保留其余内容。' --out .any2mcp/revise

node examples/live/local.mjs --agent .any2mcp/notebook --pin PIN \
  --confirm-open --confirm-store --read-only \
  --goal '告诉我当前的集合地点。' --out .any2mcp/inspect
```

[本机客户端](../../src/live/agent-data.ts)先从原始请求中逐字提取每个应用的相关片段，再将任务分为查看、更新、新建或删除。此步骤看不到页面文字。它会收窄可选工具和派发前的检查。原文中未提到的行标题不能作为删除操作的行名。该功能依赖模型判断、按行操作后记录是否消失、部分中英文控件名称等线索，可能判断不准。它不能替代服务的权限限制。新建和删除混在同一应用任务中时，请分开操作。只做查阅时优先使用服务端只读配置。

## 用三个独立应用复验

[演示程序](../../examples/persistence/demo.mjs)用同一份服务连续运行多次。每个任务都让模型从头观察，结束后再通过单独的只读 MCP 进程读取页面。复验程序不会打开 `data.json` 查答案。

已完成 QuickNotes 下载和本机模型准备时，运行前两项只需一条命令。

```sh
node examples/live/local.mjs --persistence --out .any2mcp/continue-notes
```

已有兼容的本机模型服务时，把 `node examples/live/local.mjs --persistence` 换成 `node examples/persistence/demo.mjs --endpoint http://127.0.0.1:18742`，按实际端口调整，保留其余参数。

完整实验还使用 MDN 原版 IndexedDB 笔记和 [TodoMVC](live-web.md)。先[准备或复核共用网页样本](explore-sources.md#准备共用网页样本)，再运行以下命令。示例仅使用合成数据，跨应用模式允许同一个本机模型看到两个应用的内容。

```sh
npm run benchmark:web
node examples/live/local.mjs --persistence --mode all --out .any2mcp/continue-all
```

| 任务 | 关闭原客户端后应再次看到 |
| --- | --- |
| start | QuickNotes 有一条“春日远足”，正文是“周六九点在北门集合” |
| amend | 仍只有一条，时间变成十点，标题保留 |
| transfer | 从 QuickNotes 读出的标题和正文出现在 MDN 笔记中，来源保持原样 |
| read | 根据上次保存的内容回答，数据版本不变 |
| todo | TodoMVC 有两条未完成任务“打印地图”和“准备雨衣” |
| todo2 | 只有“打印地图”完成 |
| handoff | 将仍未完成的任务写进 MDN 新笔记“出门提醒”，保留原有笔记 |
| remove | 只删除 MDN 中指定的“春日远足”，保留“出门提醒” |

每步的 `session.json` 包括自然语言目标、初始读取、操作和终态。`reopened.json` 是另开只读进程的复验结果。`page.png` 和 `other-page.png` 记录结束前的界面。只有所有选中任务核对成功才会有 `checks.json` 和 `replay.html`。在浏览器打开回放，可查看起始读数、每次调用、重开后的读数和退出前截图。回放仅使用本地文件。

## 数据和失败处理

- `--confirm-store` 只对 `live-explore` 和 `live-web` 的本地 HTML 来源开放，同时要求允许打开和操作。服务初始状态为空。每个生成物有自己的标识，数据与该服务的授权摘要绑定。试验和发布前的校验不会把样本写入应用数据。
- 每次打开重新核对原应用和已学控件。使用全新的离线浏览器环境，只恢复本服务保存的 `localStorage` 和支持的 IndexedDB 数据。不会导入日常浏览器、登录态或 Cookie。临时 DOM、`sessionStorage`、远程内容、文件与二进制对象不在持久化范围内。IndexedDB 只支持部分 JSON 记录和简单索引，不承诺保留删除后的自增键计数器。
- 运行时两次观察到相同的存储变化才写入。`appData.revision` 是本服务数据版本，`changed` 指应用存储是否改变。仅有输入框变化或 `applied: true` 不保证重新打开后还能看到。延迟写入、后台计时器和依赖远程保存的应用可能不适用。此示例只用一条 QuickNotes 笔记。另有[多条记录的验收](documents.md)，会切换到此前未打开的笔记。
- 文件 `data.json` 和回读记录在本机以明文保存。存储上限 2 MiB。请用非敏感内容并保管目录。多步任务逐次保存，后续失败时先重新查看，不能假定前面的步骤已经撤销。
- 两个连接并发写入时，旧版本会收到 `LIVE_WEB_DATA_CONFLICT`，正在写入时可能收到 `LIVE_WEB_DATA_BUSY`。重新打开查看后再决定下一步。若进程异常中断并遗留 `.data-writing` 目录，请先停止所有该服务的进程，备份整个目录并核对 `data.json`，再将遗留目录移出服务目录。数据缺失、内容损坏、服务摘要或源文件变化会导致拒绝打开，不能把其他服务的数据直接移来。

## QuickNotes 重连验证

[QuickNotes](https://github.com/shaheldev-arch/Markdown-Note-Taking-Live-Previewer/tree/155813b8691977e5451120f6858cba56dbda6a28) 是 Shahel-Dev 的单文件笔记应用，采用 [MIT 许可](https://github.com/shaheldev-arch/Markdown-Note-Taking-Live-Previewer/blob/155813b8691977e5451120f6858cba56dbda6a28/LICENSE)。[上游原始页面](https://github.com/shaheldev-arch/Markdown-Note-Taking-Live-Previewer/blob/155813b8691977e5451120f6858cba56dbda6a28/index.html) 内嵌脚本和样式，编辑时自动将笔记写入 `localStorage` 的 `quicknotes_data`，无须点击保存。关闭再打开时，页面选中列表中的第一条笔记。

[获取脚本](../../examples/persistence/fetch.mjs) 通过本机 `curl` 下载固定版本的 HTML 和许可，校验 SHA-256 后原样写入新目录。已有页面时在获取命令末尾追加 `--verify` 即可离线核对。两步均不执行网页代码。

使用[上方试用命令](#用-quicknotes-试用笔记工具)，把生成服务的输出目录换为新的 `.any2mcp/reconnect`。只用合成数据，`data.json` 包含明文笔记。

检查 `report.json`，通过 `.any2mcp/reconnect/mcp.json` 连接本机 MCP 客户端。每行结束时关闭服务进程，再用同一份配置重新启动。按以下顺序实测，`web_read` 的 `controls` 中可以按工具名核对标题和正文的 `value`。

| 连接 | 操作 | 读数 |
| --- | --- | --- |
| 1 | 调用 `web_press_new_note({})`，再用 `web_set_note_title` 和 `web_set_start_typing_your_note` 分别传入 `{"value":"Field trip"}` 和 `{"value":"Bring spare batteries"}` | 三次编辑后 `appData.revision` 从 0 增至 3。 |
| 2 | 先 `web_read({})` 核对标题和正文，再用正文工具传入 `{"value":"Bring spare batteries\nMeet at 07:30"}` | 读回版本 3，更新后为 4。 |
| 3 | 读回两行正文，确认当前是刚创建的测试笔记，再调用 `web_press_delete({})` | 删除后为版本 5。 |
| 4 | `web_read({})` | 仍为版本 5，页面只剩新建按钮。 |

本次覆盖新建、修改和删除当前笔记。这个实验只用一条笔记。侧栏条目由另一组[多文档实验](documents.md)覆盖。
