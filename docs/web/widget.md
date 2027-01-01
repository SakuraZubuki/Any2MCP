# 从样例学习本机网页计算器

`learn-widget` 适用于经过审核、无登录、无副作用且单个 HTML 文档就能运行的本机测试页面。只提供页面地址、业务字段和样例答案即可。学习器从可见控件的行为推断字段填写顺序、应点击的按钮及结果所在区域。调用时只接受学习到的字段，没有执行自定义 JavaScript 的 MCP 接口。

**请只在获授权的纯计算测试页上使用。** 学习阶段会试按多个候选按钮。页面自身的内联脚本需要运行，不能据此认定未知页面安全。初始页面服务的 GET 也必须确实无副作用。

## 两种布局

在具备项目浏览器环境的机器上运行 `npm run build && node examples/widget/demo.mjs`。演示临时启动[库存计算器](../../examples/widget/inventory.html)和[标签预览器](../../examples/widget/labels.html)，学出两个只读工具，再通过正式 MCP 客户端输入未参与学习的新值。

| 页面 | 学习到的动作                                                     | 新输入                              | 实际结果     |
| ---- | ---------------------------------------------------------------- | ----------------------------------- | ------------ |
| 库存 | 两个无名称数字框、第二个按钮、第二个结果区，页面没有表单         | `stock=63`、`held=14`               | `49 units`   |
| 标签 | 选择尺寸，输入材质和批次，点击表单内的预览按钮，从状态区读取结果 | `prefix=blue`、`batch=12`、`size=M` | `BLUE-012/M` |

演示检查两次学习和两次调用总共只有四次独立的 HTML GET。试验不同控件组合时复用同一份内存中的页面副本，每次都开新的离线浏览器上下文。

## 手动运行

先在仓库根目录运行 `npm run build` 和 `node examples/widget/app.mjs`，保持临时服务运行。另开终端执行以下命令。按提示填写服务输出中的源，如 `http://127.0.0.1:端口`，不要包含路径。

```sh
printf 'Origin > '
read -r origin
tools="$(mktemp -d)"
node dist/cli.js learn-widget "$origin/inventory" --name balance \
  --examples examples/widget/inventory.json --tools "$tools" --confirm-widget

node dist/cli.js call balance '{"stock":"42","held":"13"}' \
  --tools "$tools" --allow-origin "$origin" --only balance
```

预期得到 `{"result":"29 units"}`。教学需要 `--confirm-widget` 表明允许用样例试按控件。运行授权由 `--allow-origin` 控制，可用 `--only` 缩小工具范围。教学不会自动授权，也不需要 `--allow-write`。

## 挑选训练样例及独立检验样例

[库存样例](../../examples/widget/inventory.json)使用以下输入。字段名由调用者选择，无需与页面的 ID 或控件名相同。下拉框填写选项的实际 `value`。

```json
{
  "training": [
    { "input": { "held": "5", "stock": "23" }, "expected": "18 units" },
    { "input": { "held": "12", "stock": "8" }, "expected": "-4 units" }
  ],
  "heldOut": [{ "input": { "held": "3", "stock": "11" }, "expected": "8 units" }]
}
```

- 训练集使用 2 至 6 行，留出集使用 1 至 3 行。所有输入行必须互不重复、字段集合相同。每个输入与答案都必须在训练集中至少变化一次。
- 每个输入是 1 至 256 个 UTF-16 码元的字符串，无首尾空白或控制字符。期望结果为最多 4,096 个码元的非空字符串。数值也按字符串传递。结果区可见文本去掉首尾空白后精确比较。
- 库存工具有两种字段排列、两个按钮和两个结果区，共八条候选路径。每条路径必须通过全部训练行。候选为零时报 `WIDGET_NO_MATCH`。仍有多个候选时报 `WIDGET_AMBIGUOUS`，需提供有区分度的训练数据。
- 只有唯一候选可以进入留出检验，不能用留出集打破平局。若失败则报 `WIDGET_HOLDOUT_FAILED`。期望值不发送给页面。
- 工具清单只保存业务字段、控件序号、计数和文档及初始布局的摘要。页面 HTML、脚本、选项和样例内容不会写入清单。回放重新读取同一个地址，摘要变化时报 `WIDGET_CHANGED`，应重新审核页面并学习。

## 支持范围与隔离

- 输入页面必须是 `http://127.0.0.1:PORT` 下的简单路径，端口至少为 1024。只读取精确的初始 URL，拒绝凭据、查询串、片段、重定向、设置 Cookie 的响应和下载。要求 UTF-8 静态 HTML，最多 512 KiB，不带压缩或外部依赖。
- 支持 1 至 3 个可见的单行文本框、数字框或单选下拉列表，1 至 4 个普通按钮，以及 1 至 4 个可见的 `output`、`[role=status]`、`[aria-live=polite]`、`[aria-live=assertive]` 或 `[data-result]` 区域。表单内使用 `type="button"`。支持同步更新并保持控件布局稳定的页面。结果区需显示新文本，建议初始显示占位文字。
- 每次试验使用全新的浏览器上下文，页面在离线模式和限制性内容安全策略下运行。除初始文档的本地副本外，没有任何浏览器请求可放行。禁用 Service Worker，阻止额外导航、WebSocket、弹窗、下载、表单提交和剪贴板调用，不复用用户会话。
- 学习成功只表明样例通过。不能证明所有输入下公式都正确，或任意脚本都无害。适用范围限于已审核的可信本机计算页面。可在发布前通过[只读回归校验](../maintenance/verification.md)补充边界值测试。
