# 从已知答案推断多步页面操作

想把一个报价器接入 MCP 时，页面可能要逐屏填写，点击“下一步”之后才看得到另一个输入框。`learn-wizard` 读取页面地址和几笔已知的试算结果，在离线浏览器里找出一条能复现这些结果的操作序列。运行端只接受业务输入。用户无需提供 CSS 选择器、按钮名、页面顺序或计算公式。

适用范围是**已审阅、无副作用的本机单文档计算应用**。学习会尝试未入选的按钮。初始页面 GET 和所有候选操作都必须获准、只读且适合用非敏感数据试算。内联脚本会执行，页面保护无法证明陌生程序安全。网络应用、登录、持久化写操作及跨页面提交不在本功能范围内。

- [中文教学窗口](wizard-desk.md)展示定格动画时长的两种计算方法，允许选择另一个本机页面。
- [印刷估价实验](wizard-demo.md)演示按工单号查 CSV，将三列交给网页，再把总价返回另一个 MCP 客户端。
- [控件约定](wizard-dom.md)列出每屏约束、切换时序和标签约定。单次点击后停留在原屏时，参见[单屏学习](widget.md)或[手动示范](show.md)。

## 最小示范

在仓库根目录完成 `npm ci --ignore-scripts` 和 `npm run build`。需要 Chrome 或已安装的 Playwright Chromium。启动下面的本机示例，确保终端输出的地址为 `http://127.0.0.1:43124/print`，并让它保持运行。

```sh
node examples/wizard/app.mjs 43124
```

另开终端。在仓库根目录使用以下命令，指定新的输出目录。`config` 打印仅允许调用 `duplex_price` 的配置。

```sh
ORIGIN=http://127.0.0.1:43124
TOOLS=.any2mcp/estimate
node dist/cli.js learn-wizard "$ORIGIN/print" --name duplex_price \
  --examples examples/wizard/lesson.json --tools "$TOOLS" --confirm-wizard
node dist/cli.js call duplex_price '{"copies":"8","pages":"25","paper":"Plain"}' \
  --tools "$TOOLS" --allow-origin "$ORIGIN" --only duplex_price
node dist/cli.js config --tools "$TOOLS" --allow-origin "$ORIGIN" --only duplex_price
```

期望结果为 `{"result":"984"}`。每份 25 页双面印，向上取整为 13 张。每张 6 分，另加装订 45 分，每份 123 分，8 份共计 984 分。原始页面和端口需要继续可用。每次调用重新取回同一地址的文档，版本改变时旧工具拒绝运行。

## 换成自己的数据

[示范文件](../../examples/wizard/lesson.json)可以缩减为以下三行样例。所有输入和答案都是字符串。下拉框取选项的 `value`，答案使用目标结果区单独显示的文字。

```json
{
  "training": [
    {"input":{"paper":"Plain","pages":"3","copies":"3"},"expected":"171"},
    {"input":{"paper":"Satin","pages":"8","copies":"2"},"expected":"162"}
  ],
  "heldOut": [
    {"input":{"paper":"Satin","pages":"9","copies":"5"},"expected":"450"}
  ]
}
```

训练 2 至 6 行，独立验收 1 至 3 行。全部行的输入字段相同，输入组合互不重复。训练的每一列和预期答案都至少变化一次。使用 1 至 4 个英文标识符，字母开头，可带数字、下划线，最大 63 个字符。选择有区分度的示范，例如页数和份数不同、奇数和偶数各一行。保留独立数据验证最后的推断。

## 学出了什么

[搜索器](../../src/wizard/search.ts)从第一笔开始，按照当前屏的字段数与类型枚举可行的参数排列和按钮。点击才出现的新屏会继续扩展。只有消耗全部输入、执行 2 至 4 次点击、到达只有输出的终屏，才会把结果区加入候选。每屏可包含零至三个输入和一至三个按钮，每个业务输入只使用一次。所有输入都要走同一套控件布局和动作。每个示范用同一份 HTML，在新的离线上下文中重放相应步骤。答案只在页面之外比较。

印刷示例的学习报告节选如下。数组保留执行顺序，按钮和结果位置从 0 开始，按可见控件在文档中的顺序编号。

```json
{
  "steps": [
    {"fields":["paper"],"button":0},
    {"fields":["pages"],"button":0},
    {"fields":["copies"],"button":1}
  ],
  "output":1,
  "candidates":8,
  "probes":11,
  "survivors":[2,1,1],
  "training":3,
  "heldOut":1,
  "authorization":"none"
}
```

| 记录 | 解释 |
| --- | --- |
| `candidates` | 第一笔中实际抵达完整终屏的各条路线所提供的结果位置总数，包含错误答案。这里有两种字段排列、两种印法、两个输出位置。 |
| `probes` | 尝试重放的非空序列总数，包含中间步骤、被排除的尝试及复验。首次只读观察另计。学习和每次实际调用各只获取一次文档。 |
| `survivors` | 每轮训练后剩余的路线与结果位置数。只有最后恰好一项时才执行留出复验。 |
| 工具清单 | 来源为 `observed-wizard`。保存文档摘要、输入、每屏布局摘要、字段绑定、按钮和结果位置、统计和限制。页面脚本、原始答案和试算输入不进入清单。 |
| `authorization` | 学习本身不授予后续调用权限。每个运行实例仍须限定来源与工具名。 |

## 停止条件和维护

| 情况 | 行为 |
| --- | --- |
| `WIZARD_NO_MATCH` | 无路线匹配训练。先核对单位、留白、下拉选项值和终屏文字。 |
| `WIZARD_AMBIGUOUS` | 多条路线或多个输出仍然匹配。补充有区分度的训练行，不用验收行选答案。 |
| `WIZARD_HOLDOUT_FAILED` | 已选路线无法复现独立答案。检查页面边界条件，重新准备示范。 |
| `WIZARD_BUDGET` | 最多重放 64 条非空序列，在启动浏览器后每次重放前检查 90 秒预算。超出时不给出部分搜索结论。 |
| `WIZARD_DENIED` 或 `WIZARD_LAYOUT` | 检测到被禁止的页面动作或不支持的控件。停止并审查原页面。 |
| `WIZARD_CHANGED`、`WIZARD_STAGE` 或 `WIZARD_RESULT` | 页面版本、屏幕结构、输入初始状态、切换或结果不符合要求。停止交付结果。 |

要参与[组合学习](../workflows/generate.md)，可以引用已学习的 `catalog` 清单，也可以将 `{"kind":"wizard","name":"duplex_price","url":"http://127.0.0.1:43124/print","examples":...}` 放入来源列表，其中 `examples` 替换为上面完整的对象。后一种方式需同时提供 `--allow-origin`、`--confirm-samples` 和 `--confirm-wizard`，并单独给出整个任务的训练与验收数据。单屏学习授权不能触发多步尝试。

内嵌来源可通过[维护命令](../maintenance/refresh.md)另行批准复学。新文档必须在同一来源、路径和接口下保留逐屏布局、字段、按钮和输出位置，并通过来源与任务的独立复验，才会发布到新目录。仅引用旧清单时，需先提供新的来源证据。可以运行 `node --test test/wizard*.test.mjs` 复验。合成样例能排除一部分错误，无法证明所有未见输入的业务结果正确。
