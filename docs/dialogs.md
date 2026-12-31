# 让 AI 自己打开、填写和核对对话框

输入一个网页，生成它自己的 MCP Server。AI 先看当前有哪些操作，再按你的目标编辑。页面上四个“编辑”按钮会共用一个带行名参数的工具。弹窗打开后才会出现填写、选择、保存和取消的权限。

## 用自己的 AI 客户端

需要 Node.js 20.19+、npm 和 Chrome。在仓库根目录运行，使用新的输出目录。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js live-explore examples/dialogs/schedule.html \
  --confirm-open --confirm-edit --visible --out .any2mcp/schedule
```

将 `.any2mcp/schedule/mcp.json` 中的服务条目加入支持 stdio 的客户端。请只授权你允许 AI 操作的页面。生成器会在新的离线副本里多次试填和点击。省去 `--confirm-edit` 只会发布读取工具。只读服务无法点击“编辑”来查看弹窗。`--only` 可以缩小实际发布的动作范围，生成时仍会进行试验。每个客户端连接使用独立临时页面。

试着向已连接的 AI 提出下列目标。

> 先把落日民谣的负责人改为顾言，场地改为小剧场并保存。然后编辑春日序曲的负责人，填入乔远，再点取消。核对两条排期。

验收时应看到“落日民谣”由顾言负责，场地为小剧场。“春日序曲”仍是林青和主舞台。接着可以让 AI 再打开另一条记录查看。重新连接会从初始排期开始。

## 运行可复验的本机任务

按[模型说明](live.md)准备 llama-server 和本机 Qwen3-4B。首个命令只使用仓库里的自有网页，第二组命令还会获取固定版本的 [MDN 弹窗](dialog-sources.md)与[网页样例集](explore-sources.md)。获取阶段校验文件，不运行网页。审阅来源后再允许探索。去掉 `--visible` 可使用无头浏览器。

```sh
npm run dialogs:local -- --mode multi --visible --out .any2mcp/schedule-demo

node examples/dialogs/fetch.mjs --out .any2mcp/dialogs/pages
node examples/explore/fetch.mjs --out .any2mcp/explore/pages
npm run dialogs:local -- --mode all --out .any2mcp/dialog-tests
```

已有源文件时省略对应的获取命令。改过存放位置时给实验加上 `--dialogs 目录`、`--pages 目录`。若已有本机兼容服务可使用 `npm run dialogs:live -- --endpoint http://127.0.0.1:18742 --model local-operator --mode multi --out .any2mcp/session`。选择不同模型可能改变操作顺序或结果。

| 模式 | 真实应用 | 独立验收 |
| --- | --- | --- |
| `multi` | [演出排期](../examples/dialogs/schedule.html) | 七次有效操作，先保存再取消，两次均核对另外三行，最终四行与预期一致 |
| `draft` | 同一排期的全新会话 | 星光合唱的负责人填入安然，停留在编辑框，未提交 |
| `again` | MDN 对话框 | 选择 Red panda 并确认，重新打开，核对选中值及答复 |
| `reset` | 同一 MDN 页的全新会话 | 确认 Spider monkey 后重开，再选择 Brine shrimp 并取消，重开读到空值，答复也应说明空值 |
| `handoff` | 排期与 MDN IndexedDB 笔记 | 只打开一次弦乐四重奏，修改场地并保存。把读到的负责人姓名作为另一页新笔记的完整正文，核对两边的终态 |

[实验程序](../examples/dialogs/demo.mjs)给模型自然语言目标和生成的工具。终态断言只在模型回答后运行。每个任务生成 `session.json`、`page.png`，双应用任务另有 `other-page.png`。全部所选任务通过后写入 `checks.json`。模型可选择停留在对话框内，这时 `pendingDialogs` 标明窗口。命令退出后只保留记录与截图，网页内的未提交草稿不会持久保存。

## 工具如何确定当前目标

1. [观察器](../src/live/surface.ts)查找通过 `showModal()` 打开的原生弹窗或 `role="dialog"`、`role="alertdialog"` 且声明 `aria-modal="true"` 的可见弹窗。控件标识包含所在弹窗的类别、位置和标题。来自其他窗口的同名按钮不能代替当前按钮。
2. [探索器](../src/live/explore-learn.ts)对同一路径在两份新页面上分别试用。行操作要推广到其他记录，需有不同记录的第二份证据 `secondRow`。在可复用的行编辑器里，还会改动样本并对另一条记录复验关闭动作，记录为 `secondDialog`。如果第二条也写到了第一条，就不会把这个按钮发布为可跨行使用的保存工具。
3. [会话](../src/live/explore.ts)返回当前 `controls`，有 `tool` 才可调用。下拉框的 `value` 表示当前选中项，工具参数枚举表示允许选择的值。`web_read` 在弹窗期间额外返回 `dialog`。行编辑时 `dialog.row` 必须来自弹窗里独占一行的唯一可见行标题。重名、缺失、打开错行或无法确认目标时停止操作。
4. [结果核验](../src/live/explore-action.ts)在会话中保留打开前的行状态。`dialogEffect` 为 `opened` 时表示转入弹窗。关闭回到原列表后，`updated` 表示目标行可见状态改变，`unchanged` 表示该行未变。两者都需要同组其余可辨认的记录未变。普通弹窗的 `closed` 只说明窗口已经关闭。遇到意外变化，连接停止执行，不能据此推断任何自动回滚。
5. [客户端](../src/live/agent.ts)每次用当前观察替换可用动作。模型准备结束时还开着弹窗，会得到一次复核机会。保存、取消和保留均由模型选择。工具描述只是可复查的观察，仍需读取应用结果。

## 边界

当前范围是获准自动试用的本机离线网页。仅支持一层可识别模态框。没有同时支持多个叠加弹窗、跨文档跳转、已登录站点、远程写入或原生软件的多窗口编辑。网页脚本的 `alert`、`confirm`、`prompt` 和新浏览器窗口仍受阻。原生模态框内部允许非导航的 `method="dialog"` 表单及受限重置按钮。改变目标、改成导航提交或跨弹窗关联的表单不在授权范围内。适用范围详见[网页探索](explore.md)。
