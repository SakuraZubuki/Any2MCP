# 让 AI 按名称操作列表和表格

> 把无反相机的数量设为 2，点击按押金排序。排序后给三脚架增加一件，再给无反相机减少一件。最后告诉我件数和押金合计。

这条任务中，排序会把相机从第一行移到最后一行。[器材清单](../../examples/collections/inventory.html)是一份独立的中文单文件测试应用。每种器材旁边都放着同样的增减按钮和数量框。`live-explore` 从真实页面识别出读取、排序、设置数量、增加、减少共五个工具。客户端在每次调用后收到当前可用的器材名称和数量。模型不需要行号、CSS 选择器或控制鼠标。

## 用自己的 MCP 客户端

准备 Node.js 20.19+、npm 和本机 Chrome。选择可信、允许自动试用的离线网页。生成阶段会在临时副本中实际填写和点击。若只允许查看，省略 `--confirm-edit`，此时客户端只能读，无法使用下面的编辑步骤。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js live-explore examples/collections/inventory.html \
  --confirm-open --confirm-edit --visible --out .any2mcp/gear
```

1. 把 `.any2mcp/gear/mcp.json` 的服务条目并入客户端，保留生成目录、原始文件与 CLI 的位置。
2. 给 AI 上面的目标。它可以用 `web_read` 查看每个 `controls` 成员的 `label`、`kind`、`row`、`value` 和当前可用的 `tool`。需要传行名的工具，在参数模式中有必填字符串 `row`。
3. 想手工验证时，找出 `label` 为「数量」、`row` 为「无反相机」的 `tool`，向它传 `{"row":"无反相机","value":2}`。按键只需行标题，例如 `{"row":"三脚架"}`。按键是否可用由当前页面决定。每一步都使用新的观察。
4. 最后再次调用 `web_read`。排序后的五个数量应依次为 1、0、0、0、1，三脚架在第一行，相机在最后一行，总数为 2，押金为 ¥920。关闭连接将清空本次数据。

持有含可写工具的配置即能在授权范围内执行操作。限制单个动作可以重新生成并传 `--only 工具名`，仍将保留读取工具。行参数化意味着同一种动作可能适用于将来出现的其他行。只在你可以接受这种授权范围的测试应用上启用。生成器和演示不会连接商户或下单。

## 本机模型复验

先按[本机模型说明](../desktop/live.md)准备指定的 Qwen3 量化文件和 llama-server，模型不会随项目分发。下面的命令可以单独验证内置清单，不需要下载其他页面。

```sh
npm run collections:local -- --mode inventory --out .any2mcp/first-run
```

完整实验还使用两个由 MDN 维护的原始网页。先按[共用网页样本说明](explore-sources.md#准备共用网页样本)获取或复核 IndexedDB 笔记，再获取[购物清单](#mdn-购物清单验证)。已有购物清单目录时在下方获取命令末尾加 `--verify` 离线复核。每轮使用新的 `--out`。

```sh
node examples/collections/fetch.mjs --out .any2mcp/collections/store
npm run collections:local -- --mode all --out .any2mcp/check-rows
```

如已启动兼容服务，可使用 `npm run collections:live -- --endpoint http://127.0.0.1:18742 --mode all --out .any2mcp/another-run`。默认使用无界面浏览器，传入 `--visible` 可以观看网页。跨页面任务会让同一个本地模型看见两页的内容。试其他目标可用 `npm run connect -- ./my-app.html` 或 [ask:local](../desktop/desktop-live.md) 复用已生成的服务。

| 模式 | 要求模型完成的操作 | 独立检查 |
| --- | --- | --- |
| `inventory` | 改数量、排序、增减两个不同条目 | 排序前后目标、五个数量和押金 |
| `shopping` | 依次添加 Rice、Tea、Soap，再删除 Tea | 三项曾同时存在，删除后只剩 Rice 和 Soap |
| `preserve` | 换一次连接添加相同三项，明确要求保留 | 没有行编辑，三项均保留 |
| `notes` | 创建 Aster 和 Birch 两条笔记，只删除 Aster | 两项均已创建，最终只剩 Birch 和正文 Blue |
| `handoff` | 在清单填入两件三脚架和一件定焦镜头，把押金合计记入笔记页 | 清单只授权设置数量和读取。首先出现 ¥540，随后另一页接收相同文本，最终列表存在 Deposit 和 ¥540 |

[验收程序](../../examples/collections/demo.mjs)将模型可见的任务和验收断言分开。`session.json` 包含原始工具调用、参数和独立终态。网页证据是 `page.png` 和第二页的 `other-page.png`，核对全部通过后才生成 `checks.json`。单次验收通过不能保证模型总能正确理解其他指令。

## 选择哪一行的依据

- [界面读取](../../src/live/surface.ts)优先使用表格的行表头、列表内的唯一可见标题，或简单列表里唯一的纯文本 span。标题折叠空白并做 Unicode NFC 规范化。控件类型、标签、角色和列表位置共同确定工具。行名决定当前控件实例。读取与派发前都会核对目标。没有稳定标题、存在重名歧义、嵌套或隐藏的记录不会退回按顺序点击。
- [试用](../../src/live/explore-learn.ts)从两个干净浏览器上下文开始。对于空列表，若创建出来的标题含有本轮合成文字，会再尝试同一份表单，保留第一条，使用不同的文字创建第二条。每个候选都要重复成功。报告的 `identity.actions` 中，`path` 是第一次的操作路径，`secondRow` 是另一行的证据。行标题本身无需被写死到工具名里。
- [核验](../../src/live/explore-action.ts)比较目标行及其他可辨认行的控件、值和可见文字摘要。只有目标变化、同组其余可辨认行不变、在另一个标题上复现了同类变化，才允许用于新标题。只有一份证据时要求标题与操作前状态都吻合。`rowEffect: "changed"` 表示观察到了行内变化，`"unavailable"` 表示该行不再能通过原控件识别。隐藏与删除都可能导致这种结果，业务完成仍需核对页面或独立数据。
- [运行](../../src/live/explore.ts)时，目标已消失、不可用或重名时返回 `applied: false`。已派发但发生意外变化时停止，不能保证回滚。不要自动重试。每个服务从独立的空白上下文开始，模型不会获得脚本或定位器参数。
- [本机客户端](../../src/live/agent.ts)依据各窗口最新回读，为每个工具分别限定当前可用行名。若单网页任务中模型在修改列表后准备结束，却还没有操作任何一行，客户端可用实际记录和原始要求进行一次独立复核。模型仍然可以直接结束，程序不替它选择哪一行。外部客户端也必须以服务端的实时校验为准。

目前只处理同一文档内的可见记录。表格标题多义、行标题过长或不可见、只有图片或坐标、嵌套列表、分页和虚拟滚动都可能导致控件缺失。控件观察上限为 80，候选试验最多 36 条，每条最多 8 步。页面里无法识别的变化、远程持久状态、隐藏行和整项业务语义不在行核验覆盖范围内。

## MDN 购物清单验证

要求 AI **添加 Rice、Oats、Coffee 三项，只删除 Oats，再读回清单**。每个商品旁边都有一个叫 `Delete` 的按钮。验收重点是 AI 能否根据商品名选中当前条目，保留其余商品。

### 来源与获取

采用 MDN Web Docs 的 [Shopping list example](https://mdn.github.io/learning-area/javascript/apis/document-manipulation/shopping-list-finished.html)。[固定版本的原始 HTML](https://github.com/mdn/learning-area/blob/21973263ba859ff3477919087b488157f9d618a6/javascript/apis/document-manipulation/shopping-list-finished.html) 和[上游 CC0-1.0 许可](https://github.com/mdn/learning-area/blob/21973263ba859ff3477919087b488157f9d618a6/LICENSE) 分别保存为 `shopping-list-finished.html` 和 `LICENSE`。这是 DOM 教学示例，操作只改变当前页面的购物清单，没有订单、支付或账户功能。

首次下载需要本机 `curl` 和新目录。[获取脚本](../../examples/collections/fetch.mjs) 仅使用固定 HTTPS 地址，校验两份文件的 SHA-256 后保留原始字节，不执行页面脚本。`--verify` 在离线状态下复核已保存的文件。

对上方已下载的样本运行离线核验。

```sh
root=.any2mcp/collections
node examples/collections/fetch.mjs --out "$root/store" --verify
```

### 生成和试用

先审阅页面。确认允许打开该文件，并在临时浏览器里试填和点击后运行下列命令。页面内嵌脚本与样式，无需额外的 `--asset`。它在点击添加按钮时阻止表单的默认导航，离线状态下即可完成整个任务。

```sh
node dist/cli.js live-explore "$root/store/shopping-list-finished.html" \
  --confirm-open --confirm-edit --out "$root/tools"
```

查看 `$root/tools/report.json`，再用 `$root/tools/mcp.json` 连接本机 MCP 客户端。保留源文件和生成目录的位置，在同一个连接里完成以下步骤。

| 顺序 | 调用 | 预期 |
| --- | --- | --- |
| 1 | `web_read({})` | 看到输入框 `Enter a new item:` 和按钮 `Add item`。 |
| 2 | `web_set_enter_a_new_item({"value":"Rice"})`，接着 `web_press_add_item({})` | 出现第一项，输入框清空。 |
| 3 | 对 `Oats` 和 `Coffee` 依次重复上一步 | `web_read` 返回三个同名按钮。每个按钮对应各自的 `row`，共同使用 `web_press_delete`。 |
| 4 | `web_press_delete({"row":"Oats"})` | 返回 `applied: true` 和 `row: "Oats"`。 |
| 5 | `web_read({})` | 按钮所在行只剩 `Rice` 和 `Coffee`。 |

原页面的商品名和按钮文字之间没有空格，纯文本读数可能出现 `RiceDelete`。使用 `controls` 里当前可用的 `tool` 与 `row` 原值，不要拆分拼接后的文本或猜测位置。

### 拒绝误删

以下情形在真实 MCP 连接中均返回 `applied: false`，前后两次 `web_read` 的页面文本相同。

- 指定从未加入的 `Tea`。
- 再次指定已删掉的 `Oats`。
- 再添加一次 `Rice`，让页面上有两项同名商品，再尝试按 `Rice` 删除。两个同名按钮都无法唯一定位，剩下的 `Coffee` 仍可定位。

关闭连接后重新启动会话，清单恢复为空。可将这些检查与 [MDN 笔记](explore-sources.md) 对照，前者用列表里的纯文本商品名，后者用笔记标题和正文。
