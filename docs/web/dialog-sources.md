# 用 MDN 原生对话框验证确认和取消

试着让 AI 完成一项需要重新打开窗口才能核对的任务。

> 把喜欢的动物设为 Red panda，确认后重新打开对话框，读出当前值。再改为 Brine shrimp 并取消，重新打开，看最终选中什么。

## 原始页面和许可

使用 MDN 的 [HTMLDialogElement 示例](https://mdn.github.io/dom-examples/htmldialogelement-basic/)。[原始 HTML](https://github.com/mdn/dom-examples/blob/482bdd4e805ba5f683d3817af531b8250d179e3f/htmldialogelement-basic/index.html) 和 [CC0-1.0 许可](https://github.com/mdn/dom-examples/blob/482bdd4e805ba5f683d3817af531b8250d179e3f/LICENSE) 固定在同一提交。原网页内嵌脚本，没有外部资源。页面通过 `showModal()` 打开[原生对话框](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog)，内部有一个 `method="dialog"` 的表单。

## 获取与生成

在已构建的 Any2MCP 项目根目录运行。首次获取需要 `curl` 并访问固定 HTTPS 地址。[获取脚本](../../examples/dialogs/fetch.mjs) 核对两个文件的 SHA-256，保留上游原始字节，不执行页面脚本。`--verify` 在本地复核现有文件。首次获取和生成工具时分别使用新目录。

```sh
root=.any2mcp/dialogs
node examples/dialogs/fetch.mjs --out "$root/pages"
node examples/dialogs/fetch.mjs --out "$root/pages" --verify
```

审阅并信任 `$root/pages/index.html` 后，允许探索器在临时离线浏览器里打开页面、选择选项并点击按钮。

```sh
node dist/cli.js live-explore "$root/pages/index.html" \
  --confirm-open --confirm-edit --out "$root/tools"
```

核对 `$root/tools/report.json`，通过 `$root/tools/mcp.json` 连接本机 MCP 客户端。保留源文件和生成目录的位置。以下步骤需要同一连接。

## 按当前可见控件操作

| 步骤 | 调用                                                                           | 可见结果                                                                     |
| ---- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 1    | `web_read({})`                                                                 | 只有 `Update details` 可用。                                                 |
| 2    | `web_press_update_details({})`                                                 | 对话框内出现 `Favorite animal:`、`Cancel` 和 `Confirm`。背景按钮不再可操作。 |
| 3    | `web_set_favorite_animal({"value":"Red panda"})`，再 `web_press_confirm({})`   | 下拉框先显示 `Red panda`。确认关闭对话框，页面回到 `Update details`。        |
| 4    | 再次打开对话框，调用 `web_read({})`                                            | 在 `controls` 中找到 `Favorite animal:`，其 `value` 是 `Red panda`。         |
| 5    | `web_set_favorite_animal({"value":"Brine shrimp"})`，再 `web_press_cancel({})` | 取消关闭对话框。                                                             |
| 6    | 再次打开对话框，调用 `web_read({})`                                            | 同一下拉框的 `value` 是空字符串。                                            |

**为什么取消后是空值？** 原页的 `Cancel` 是重置按钮，点击处理器关闭对话框，表单同时恢复最初的空白选项。`Confirm` 保留当前选择。空白选项是初始状态，实际可选值为 `Brine shrimp`、`Red panda` 和 `Spider monkey`。

无头浏览器断网复验时，确认、取消和重新打开均未产生网络请求。页面在对话框外没有结果栏，只有重新打开后的控件值能验证这次选择。该值只保留在当前页面，重新连接会从空白选项开始。
