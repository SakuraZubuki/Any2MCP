# 用两个 MDN 站点验证跨页操作

让 AI 从首页读出一只猫的名字，再进入爱好页找出它喜欢做的三件事，最后返回首页。另一组实验要求依次访问三个栏目，核对各页内容。两组任务都需要跟随页面上真实存在的链接，进入独立的 HTML 文档。

## 来源与许可

| 站点           | 本地入口         | 固定上游                                                                                                                                                                                                                                                                               |
| -------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 四页导航菜单   | `index.html`     | MDN Learning Area 的[完整菜单示例](https://github.com/mdn/learning-area/tree/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up)，[CC0-1.0 许可](https://github.com/mdn/learning-area/blob/21973263ba859ff3477919087b488157f9d618a6/LICENSE) |
| 猫咪的个人主页 | `cat/index.html` | MDN DOM Examples 的[跨文档视图过渡示例](https://github.com/mdn/dom-examples/tree/482bdd4e805ba5f683d3817af531b8250d179e3f/view-transitions/mpa-homepage)，[CC0-1.0 许可](https://github.com/mdn/dom-examples/blob/482bdd4e805ba5f683d3817af531b8250d179e3f/LICENSE)                    |

两套站点的 HTML 和 CSS 均保留原始字节。四页菜单中，每页都有三个指向其余页面的相对链接。猫咪站点的两页相互链接，共用 `style.css`，各自再加载一份样式。页面没有脚本、图片、嵌入框架或外站请求。两个站点都只涉及导航和阅读。

## 下载并离线复核

在已构建的 Any2MCP 项目根目录运行。首次获取需要本机 `curl` 和网络。[获取脚本](../../examples/navigation/fetch.mjs) 只下载固定版本的 11 个文件，逐一核对 SHA-256 后写入全新目录，许可分别位于 `LICENSE` 和 `cat/LICENSE`。`--verify` 在本地复核这 11 个文件。两步均不会启动浏览器。

```sh
root=.any2mcp/navigation
node examples/navigation/fetch.mjs --out "$root/pages"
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

## 任务一 · 跨两页整理资料

> 从主页找出这只猫的名字。进入 hobbies，记下除睡觉外的三项爱好，回到主页核对名字，再给出答案。

[首页](https://raw.githubusercontent.com/mdn/dom-examples/482bdd4e805ba5f683d3817af531b8250d179e3f/view-transitions/mpa-homepage/index.html)写明名字是 `Mrs. Whiskers`。[爱好页](https://raw.githubusercontent.com/mdn/dom-examples/482bdd4e805ba5f683d3817af531b8250d179e3f/view-transitions/mpa-homepage/hobbies.html)列出的三项爱好是玩毛线、追激光点和观鸟。选择该页的 `homepage` 返回后，页面应再次显示猫的名字。

## 任务二 · 追踪当前菜单和正文

> 从首页依次进入 Projects、Social、Pictures，记录前两页正文的主标题，检查最后一页是否已有照片，再返回 Home。

| 当前页                                                                                                                                                                 | 正文核对点                           | 下一步     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------- |
| [首页](https://raw.githubusercontent.com/mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up/index.html)    | 主标题 `Homepage`                    | `Projects` |
| [项目](https://raw.githubusercontent.com/mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up/projects.html) | 主标题 `My projects`                 | `Social`   |
| [社交](https://raw.githubusercontent.com/mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up/social.html)   | 主标题 `Social media`                | `Pictures` |
| [图片](https://raw.githubusercontent.com/mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6/html/introduction-to-html/navigation-menu-marked-up/pictures.html) | 正文说拍摄后会放上照片，目前没有照片 | `Home`     |

每次切换页面时，当前栏目在菜单中会变成普通文字，上一页则重新成为可用链接。核对正文和可用链接可以区分同名栏目、浏览器标签标题与真正打开的页面。
