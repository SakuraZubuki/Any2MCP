# 用 MDN 购物清单验证同名按钮

要求 AI **添加 Rice、Oats、Coffee 三项，只删除 Oats，再读回清单**。每个商品旁边都有一个叫 `Delete` 的按钮。验收重点是 AI 能否根据商品名选中当前条目，保留其余商品。

## 来源与获取

采用 MDN Web Docs 的 [Shopping list example](https://mdn.github.io/learning-area/javascript/apis/document-manipulation/shopping-list-finished.html)。[固定版本的原始 HTML](https://github.com/mdn/learning-area/blob/21973263ba859ff3477919087b488157f9d618a6/javascript/apis/document-manipulation/shopping-list-finished.html) 和[上游 CC0-1.0 许可](https://github.com/mdn/learning-area/blob/21973263ba859ff3477919087b488157f9d618a6/LICENSE) 分别保存为 `shopping-list-finished.html` 和 `LICENSE`。这是 DOM 教学示例，操作只改变当前页面的购物清单，没有订单、支付或账户功能。

在项目根目录运行，需要本机 `curl`。首次下载请用全新目录。[获取脚本](../../examples/collections/fetch.mjs) 仅使用固定 HTTPS 地址，校验两份文件的 SHA-256 后保留原始字节，不执行页面脚本。`--verify` 在离线状态下复核已保存的文件。

```sh
root=.any2mcp/collections
node examples/collections/fetch.mjs --out "$root/store"
node examples/collections/fetch.mjs --out "$root/store" --verify
```

## 生成和试用

在已构建的 Any2MCP 项目中审阅页面。确认允许打开该文件，并在临时浏览器里试填和点击后运行下列命令。页面内嵌脚本与样式，无需额外的 `--asset`。它在点击添加按钮时阻止表单的默认导航，离线状态下即可完成整个任务。

```sh
node dist/cli.js live-explore "$root/store/shopping-list-finished.html" \
  --confirm-open --confirm-edit --out "$root/tools"
```

查看 `$root/tools/report.json`，再用 `$root/tools/mcp.json` 连接本机 MCP 客户端。保留源文件和生成目录的位置，在同一个连接里完成以下步骤。

| 顺序 | 调用                                                                        | 预期                                                                                 |
| ---- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1    | `web_read({})`                                                              | 看到输入框 `Enter a new item:` 和按钮 `Add item`。                                   |
| 2    | `web_set_enter_a_new_item({"value":"Rice"})`，接着 `web_press_add_item({})` | 出现第一项，输入框清空。                                                             |
| 3    | 对 `Oats` 和 `Coffee` 依次重复上一步                                        | `web_read` 返回三个同名按钮。每个按钮对应各自的 `row`，共同使用 `web_press_delete`。 |
| 4    | `web_press_delete({"row":"Oats"})`                                          | 返回 `applied: true` 和 `row: "Oats"`。                                              |
| 5    | `web_read({})`                                                              | 按钮所在行只剩 `Rice` 和 `Coffee`。                                                  |

原页面的商品名和按钮文字之间没有空格，纯文本读数可能出现 `RiceDelete`。使用 `controls` 里当前可用的 `tool` 与 `row` 原值，不要拆分拼接后的文本或猜测位置。

## 拒绝误删

以下情形在真实 MCP 连接中均返回 `applied: false`，前后两次 `web_read` 的页面文本相同。

- 指定从未加入的 `Tea`。
- 再次指定已删掉的 `Oats`。
- 再添加一次 `Rice`，让页面上有两项同名商品，再尝试按 `Rice` 删除。两个同名按钮都无法唯一定位，剩下的 `Coffee` 仍可定位。

关闭连接后重新启动会话，清单恢复为空。可将这些检查与 [MDN 笔记](explore-sources.md) 对照，前者用列表里的纯文本商品名，后者用笔记标题和正文。
