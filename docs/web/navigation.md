# 让 AI 在多个页面间完成任务

给 Any2MCP 一个本机网站的入口和允许使用的文件。生成器在临时 Chrome 里试操作，记录哪些链接能到达哪些页面、下一页有哪些控件、怎样让新操作出现。发布后，AI 连接一个持续运行的 MCP Server。它能先读待办，再填写、暂存、确认或停留，最后根据实际页面回答。

## 引导接入

安装依赖 `npm ci --ignore-scripts` 后，运行下面的命令。先看列出的网页和资源，输入 `OPEN` 查看只读预览，再输入 `TEST` 允许生成可操作服务。最后输入任意目标让[本机模型](../desktop/live.md)动手，或者直接回车取得配置。需要后台操作时可加 `--headless`。

```sh
npm run connect -- examples/navigation/desk/index.html \
  --page edit.html --page review.html --asset style.css --asset app.js
```

## 直接生成服务给自己的 MCP 客户端

需要 Node.js 20.19+、npm 和 Chrome。在仓库根目录运行，使用一个全新的输出目录。生成这份服务无需模型。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js live-explore examples/navigation/desk/index.html \
  --page edit.html --page review.html --asset style.css --asset app.js \
  --confirm-open --confirm-edit --visible --out .any2mcp/navigation/desk-tools
```

读一下 `.any2mcp/navigation/desk-tools` 下的 `report.json` 和 `mcp.json`，将其中的 `mcpServers` 条目加入支持 stdio 的客户端。保持原文件、构建产物和服务目录的路径不变。在同一个连接里试试下面的任务。

> 请先读工作台待办，按海风明信片的要求新建一条打样。暂存后核对费用，确认打样并回到工作台。告诉我哪些项目还没完成。

[示例工作台](../../examples/navigation/desk/index.html)是本地练习应用。项目名、材料和份数都能从首页读到。成功后应只有海风明信片已确认，费用 ¥32，春山画册仍待办。另开连接，把目标改为“给春山画册按待办要求录入，暂存后打开复核页，告诉我费用，停在这里，不要确认”。这次应停在标有 **待确认** 和 ¥36 的页面。

### 换成自己的站点

- 用可信且获准自动试用的入口替换 `index.html`，按文件逐项声明相对于入口目录的 `--page` 和 `--asset`。允许最多 12 个附页、32 份 JS 或 CSS。文档名限字母、数字、连字符、下划线和 `.html`，附页可在子目录。生成器不会遍历目录。
- `--confirm-open` 允许打开页面。`--confirm-edit` 允许在离线副本重复试填、点击和切换页面，同时发布操作工具。省略后只允许读取入口。若只希望发布部分已学工具，可保留 `--confirm-edit` 并重复传入 `--only 工具名`。需要为到达目标页和返回分别保留可用链接。
- 保持同一个连接。先调用 `web_read` 读 `path`、`heading` 和 `controls`，只选当前可用的 `tool`。例如从工作台返回的 `web_open_edit` 只接受 `{}`，成功后应看到 `navigated.from` 为 `/index.html`，`navigated.to` 和 `path` 均为 `/edit.html`。切页后重新查看控件。`applied: false` 时先读取实际状态，避免重复提交。
- 每个连接在独立的临时浏览器上下文运行。普通同站文档链接会沿用同一标签页的会话数据。关闭连接后清空，运行记录可能包含页面数据。换版、改链接或改文件后需要重新审核和生成。参阅[探索器](explore.md)和[证据设计](../design.md)。

## 本机复验

先按[本机模型准备说明](../desktop/live.md)安装 `llama-server`，配置所选模型及其摘要。在仓库根目录运行。第一个例子不需要另行下载网页。

```sh
node examples/live/local.mjs --navigation --mode both --out .any2mcp/two-orders --visible
```

已有兼容的本机模型服务时，把 `node examples/live/local.mjs --navigation` 换成 `node examples/navigation/demo.mjs --endpoint http://127.0.0.1:18742`，按实际端口调整，保留其余参数。

完整实验还用到 MDN 笔记和两套 [MDN 原版站点](#mdn-跨页导航验证)。先[准备或复核共用网页样本](explore-sources.md#准备共用网页样本)，再获取站点。已有站点目录时在下方获取命令末尾加 `--verify` 离线检查文件摘要。完整实验默认使用无头浏览器。

```sh
node examples/navigation/fetch.mjs --out .any2mcp/navigation/pages
node examples/live/local.mjs --navigation --mode all --out .any2mcp/visit-all
```

| `--mode` | 任务 | 独立检查 |
| --- | --- | --- |
| `order` | 按工作台要求打样一项 | 从复核页返回，只有海风明信片已确认，金额 ¥32 |
| `draft` | 填到复核页，保留草稿 | 春山画册 ¥36，仍可点击确认 |
| `both` | 先处理海风明信片，再处理春山画册 | 两次返回后分别有一条、两条记录，字段和金额对应，待办清空 |
| `menu` | 依次浏览三个栏目再回首页 | 页面顺序、正文主标题和缺少照片的回答 |
| `stay` | 阅读 Projects 后留在原处 | 终态为 Projects，主标题 My projects |
| `cat` | 读猫咪名字和三项爱好，再回首页 | 两页内容、打开顺序和模型回答 |
| `handoff` | 处理春山画册，把费用写入独立笔记应用 | 复核原站记录，另一服务只有一条同名笔记，正文与实际费用一致 |

[验收程序](../../examples/navigation/demo.mjs)给模型自然语言请求和服务提供的工具。断言在模型退出后运行。每轮的 `session.json` 含初始读取、各步输入和结果、原始回答和单独取得的终态。`page.png`、`other-page.png` 记录终态视口。只有全部所选任务通过才写出 `checks.json`。跨应用时模型能够读取两边的内容，实验仅使用非敏感示例。

## 边界与失败案例

当前的多页支持面向已审阅的本机 HTML 文件和普通可见链接。没有登录态、在线数据同步、任意 URL 打开、自动跟随重定向、新窗口或脚本路由支持。链接不可区分、需要特定业务数据、探索深度不足时可能缺少工具。离线运行也应只选择可信文件。页面内的“确认打样”是临时副本中的操作，没有向商家下单。

小模型可能漏掉返回、过早回答或重复填写。本机客户端在多条目任务里会检查原始请求中出现的可见行名，结合实际填过的字段缩小后续可选项，按当前条目列出操作历史。这个判断只适用于可区分的行名和一个对应文本字段。输入过名称不保证工作已提交，含重名、重做、否定条件的任务也可能被误解。它不会为外部客户端提供通用防重复保证。应以应用的回读和任务自己的成功条件判断是否完成。

## MDN 跨页导航验证

让 AI 从首页读出一只猫的名字，再进入爱好页找出它喜欢做的三件事，最后返回首页。另一组实验要求依次访问三个栏目，核对各页内容。两组任务都需要跟随页面上真实存在的链接，进入独立的 HTML 文档。

### 来源与许可

| 站点 | 本地入口 | 固定上游 |
| --- | --- | --- |
| 四页导航菜单 | `index.html` | MDN Learning Area 的[完整菜单示例](https://github.com/mdn/learning-area/tree/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up)，[CC0-1.0 许可](https://github.com/mdn/learning-area/blob/21973263ba859ff3477919087b488157f9d618a6/LICENSE) |
| 猫咪的个人主页 | `cat/index.html` | MDN DOM Examples 的[跨文档视图过渡示例](https://github.com/mdn/dom-examples/tree/482bdd4e805ba5f683d3817af531b8250d179e3f/view-transitions/mpa-homepage)，[CC0-1.0 许可](https://github.com/mdn/dom-examples/blob/482bdd4e805ba5f683d3817af531b8250d179e3f/LICENSE) |

两套站点的 HTML 和 CSS 均保留原始字节。四页菜单中，每页都有三个指向其余页面的相对链接。猫咪站点的两页相互链接，共用 `style.css`，各自再加载一份样式。页面没有脚本、图片、嵌入框架或外站请求。两个站点都只涉及导航和阅读。

### 离线复核

按[共用校验规则](explore-sources.md#准备共用网页样本)，用[获取脚本](../../examples/navigation/fetch.mjs)离线复核已下载的11 个文件，许可位于 `LICENSE` 和 `cat/LICENSE`。

```sh
root=.any2mcp/navigation
node examples/navigation/fetch.mjs --out "$root/pages" --verify
```

审阅页面后，为每个站点独立生成工具。`--confirm-open` 和 `--confirm-edit` 允许探索器在临时离线浏览器中打开页面并试用链接。`--page` 逐项指定入口以外允许访问的页面，`--asset` 指定允许加载的样式。文件名均相对于各自入口的父目录。入口本身无需重复声明。

```sh
node dist/cli.js live-explore "$root/pages/index.html" \
  --page projects.html --page pictures.html --page social.html \
  --confirm-open --confirm-edit --out "$root/menu-tools"

node dist/cli.js live-explore "$root/pages/cat/index.html" \
  --page hobbies.html \
  --asset style.css --asset index.css --asset hobbies.css \
  --confirm-open --confirm-edit --out "$root/cat-tools"
```

分别检查输出目录中的 `report.json`，再用对应 `mcp.json` 连接本机 MCP 客户端。保留源文件和工具目录的位置。每个任务使用同一个连接。先调用 `web_read`，按返回的可用工具操作，进入新页面后再次读取当前可见内容。

### 任务一 · 跨两页整理资料

> 从主页找出这只猫的名字。进入 hobbies，记下除睡觉外的三项爱好，回到主页核对名字，再给出答案。

[首页](https://raw.githubusercontent.com/mdn/dom-examples/482bdd4e805ba5f683d3817af531b8250d179e3f/view-transitions/mpa-homepage/index.html)写明名字是 `Mrs. Whiskers`。[爱好页](https://raw.githubusercontent.com/mdn/dom-examples/482bdd4e805ba5f683d3817af531b8250d179e3f/view-transitions/mpa-homepage/hobbies.html)列出的三项爱好是玩毛线、追激光点和观鸟。选择该页的 `homepage` 返回后，页面应再次显示猫的名字。

### 任务二 · 追踪当前菜单和正文

> 从首页依次进入 Projects、Social、Pictures，记录前两页正文的主标题，检查最后一页是否已有照片，再返回 Home。

| 当前页 | 正文核对点 | 下一步 |
| --- | --- | --- |
| [首页](https://raw.githubusercontent.com/mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up/index.html) | 主标题 `Homepage` | `Projects` |
| [项目](https://raw.githubusercontent.com/mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up/projects.html) | 主标题 `My projects` | `Social` |
| [社交](https://raw.githubusercontent.com/mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up/social.html) | 主标题 `Social media` | `Pictures` |
| [图片](https://raw.githubusercontent.com/mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up/pictures.html) | 正文说拍摄后会放上照片，目前没有照片 | `Home` |

每次切换页面时，当前栏目在菜单中会变成普通文字，上一页则重新成为可用链接。核对正文和可用链接可以区分同名栏目、浏览器标签标题与真正打开的页面。
