# 让路线发现使用本机网页表格

在 `discover` 的 `sources` 中给出 `{"kind":"table","url":"http://127.0.0.1:43123/catalog"}`。从几组最终输入和输出就可以寻找符合要求的表和列，也可以与其他获批的数据源共同学习一条路线。只需要单独学习一张表的多个输出时，可直接使用[表格示范学习](table-examples.md)。

## 试用两张报价表

在项目根目录运行 `npm run build`，再运行 `node examples/table-examples/app.mjs`。保持本机服务开启，在另一终端把 `origin` 换成服务打印的实际地址和端口，不含 `/catalog`。

```sh
origin=http://127.0.0.1:43123
work=$(mktemp -d)
cat > "$work/quote.json" <<JSON
{
  "version": 1,
  "name": "find_price",
  "sources": [{ "kind": "table", "url": "$origin/catalog" }],
  "maxSteps": 1,
  "examples": [
    { "input": { "item": "A10" }, "output": { "price": "42" } },
    { "input": { "item": "B20" }, "output": { "price": "63" } },
    { "input": { "item": "C30" }, "output": { "price": "35" } },
    { "input": { "item": "D40" }, "output": { "price": "80" } }
  ]
}
JSON
node dist/cli.js discover "$work/quote.json" --allow-origin "$origin" \
  --confirm-read --confirm-samples --confirm-handoffs --out "$work/bundle"
```

[合成报价页](../../examples/table-examples/catalog.html)上，两张表里的 `A10` 都是 `42`，而 `B20` 只有第二张表是 `63`。前两组示范定位到第二张表的第 3 列查第 4 列，后两组分别复验来源和任务。成功时报告 `published`。如果两列在训练数据上完全相同，两个候选都会保留，验收数据不会用来替用户选列。

## 读取、限制和隐私

- 路线发现先核准所有来源及授权，再调用[内存查询实现](../../src/table/relations.ts)。仅接受规范的 `http://127.0.0.1:端口` 及简单路径，端口至少 1024。每份视图只发一次匿名 GET，最多读取 512 KiB 的 UTF-8 HTML。浏览器在全新、离线、禁脚本的上下文中渲染，不跟随链接或重定向。页面必须自带所需样式，外部样式表会导致失败。
- 先核对可见的表标题和全部表头，按[已有投影规则](table-examples.md)排除敏感表。多表页面要求可见标题唯一。跳过整行隐藏的数据。单元格或其子元素隐藏、包含输入框、行列不齐、合并或嵌套的表均不参与。可见性和敏感词检查有局限，只批准可读取全部可见列的可信页面。
- 每个非空且全表唯一的合法键列，都对应其余每个合法输出列。文本按 NFC、折叠空白和去除首尾空白后精确匹配，区分大小写。空输出是 `""`，查无此键返回 `undefined`。键最多 256 个 UTF-16 码元，单元格最多 4096 个。
- 最多 12 张可见顶层表，每表最多 16 列、1000 个数据行，行数包含隐藏行。单页视图最多 16,000 个可见数据单元格、262,144 个 UTF-16 码元及 512 个关系。超出预算时整次失败并报告 `TABLE_LIMIT`，避免用截断后的集合推断唯一结果。
- 内存视图只保留本次观察到的值。`position` 中的 `table`、`key` 和 `column` 均从 1 开始。表序号按可见顶层表计数，可能包含未参与匹配的表。`schema` 与生成工具的 `projection.schemaDigest` 共用标题和全部有序表头的摘要。选定路线后，系统重新学习并核对目标、摘要和列位置。以后调用会重新加载页面，行值可能更新。
- 默认报告不包含行值或枚举得到的键。`--confirm-handoffs` 会允许获批工具接收候选中间值。若显式使用 `--suggest-keys`，歧义报告可能给出一个新的输入键。`--keep-examples` 会额外导出示例和中间值，使用前请确认允许保留这些数据。

真实浏览器专项测试可通过 `node --test test/table-relations.test.mjs` 复现。
