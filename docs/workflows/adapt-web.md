# 用一份示范学习本机网页

[统一示范](adapt.md)可以根据页面初始结构选择查表、单屏计算或多步向导。示范只描述业务输入输出。请只使用你已审核的、无需登录的本机只读页面和合成数据。页面 GET 和试按每个候选按钮都应无副作用。

## 在库存页上试一次

在已配置项目浏览器的环境中运行 `npm run build` 和 `node examples/widget/app.mjs`。让本机服务保持运行，在仓库根目录另开一个终端，按提示粘贴服务打印的完整地址，包含末尾的 `/inventory`。

```sh
work=$(mktemp -d)
printf '库存页完整地址 > '
read -r page
cat > "$work/lesson.json" <<'JSON'
{
  "version": 1,
  "name": "available_units",
  "examples": [
    { "input": { "held": "5", "stock": "23" }, "output": { "available": "18 units" } },
    { "input": { "held": "12", "stock": "8" }, "output": { "available": "-4 units" } },
    { "input": { "held": "3", "stock": "11" }, "output": { "available": "8 units" } }
  ]
}
JSON
node dist/cli.js preview-adapt "$work/lesson.json" \
  --source "calculator=$page" --confirm-read
```

核对 `sources` 中的来源类型 `widget` 和内容摘要，确认 `ready` 为真。第二条命令允许运行网页内联脚本并试按不同按钮，请先检查[库存页代码](../../examples/widget/inventory.html)。在同一终端输入已审核的预览 `pin` 并生成工具。

```sh
printf '已核对的预览指纹 > '
read -r pin
node dist/cli.js adapt "$work/lesson.json" \
  --source "calculator=$page" --confirm-read --confirm-samples --confirm-run \
  --pin "$pin" --out "$work/bundle"
```

用客户端加载 `$work/bundle/mcp.json`，调用 `available_units`。新输入 `{"stock":"19","held":"3"}` 应得到 `{"available":"16 units"}`。后续调用仍需原页面服务在相同地址运行。

## 页面结构和示范规则

| 来源                      | 静态页面必须提供的证据                               | 来源示范                                            |
| ------------------------- | ---------------------------------------------------- | --------------------------------------------------- |
| [查表](../web/table-examples.md) | 可见的普通表格，至少两列和一行数据，无交互表单       | 3 至 8 组。一个业务输入映射为内部 `key`，可返回多列 |
| [单屏计算](../web/widget.md)     | 控件、按钮、结果区同屏，带内联脚本或事件处理器       | 3 至 7 组。单个业务输出映射为内部 `result`          |
| [多步向导](../web/wizard.md)     | 首屏有按钮和内联逻辑，尚无可见结果区，可以从菜单开始 | 3 至 7 组。单个业务输出映射为内部 `result`          |

每行字段名要一致，值都写成字符串。最后一行仅用于独立验收。若训练数据不能唯一确定列、参数或按钮路径，学习会停止。页面类型的判断只使用静态结构。表格混用表单、同屏结果混用隐藏控件会报 `ADAPT_WEB_AMBIGUOUS`。纯脚本生成首屏、引用外部脚本、嵌入其他页面或带图片等情况超出支持范围。

## 审核和变更

- 预览和生成都需要 `--confirm-read`。每次预检对每个指定页面只发一次匿名 GET，限定 `http://127.0.0.1:高端口/简单路径`，不接受查询串、片段、重定向、压缩响应或 Cookie。只读取最多 512 KiB 的 UTF-8 HTML。离线浏览器禁用页面脚本并阻断子请求。网页预检只返回类型与内容摘要。
- 生成会重新预检并核对预览指纹。生成、独立验收和实际调用还会重新读取页面。计算页需额外批准 `--confirm-run`，先比对 HTML 摘要，再在独立离线上下文中运行已核验的副本。读取预览时没有执行这些脚本。
- 预览指纹不符会报 `ADAPT_PIN`。来源学习期间 HTML 内容变化会报 `ADAPT_WEB_CHANGED`。这时应先审核变化，再从预览开始。发布后计算页仍需精确匹配摘要。表格允许数据行更新，调用时重新核对表头、列位置与匹配键。
- 换用新页面时，在预览和生成两步都加 `--previous 旧目录/adapt.json`，并生成到新目录。运行 `node --test test/adapt-web.test.mjs` 可复现同一份示范从单屏计算迁移到多步向导，以及用独立 MCP 客户端验证两版工具的过程。
