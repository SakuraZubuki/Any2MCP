# 从多个输入和答案推断工具之间的依赖

`discover` 接收获准的候选来源和端到端示范。假如业务人员知道订单号、库位、余量和装车口，可以直接给这四项。系统尝试找出该往哪里查、读取哪些字段、哪些结果需要一起计算。一个已学会的 MCP 操作也可以作为候选。

v0.20 增加了[字段传递规则和分支观察](flow-policy.md)。`preview-discovery` 可在试算前审阅来源，`--flow-policy` 可替代对所有候选传值的概括授权。遇到多个解释时，`observationQuestion` 可指出最值得补充的两条训练记录。[剧场改签](observe-graph.md)和[美术馆展牌](scoped-graph.md)分别演示这两种用法。

## 三种用法

| 任务 | 给出的例子 | 需要发现的关系 |
| --- | --- | --- |
| [备料核算](branches.md) | 批次、工单 → 库存、需求、余量 | CSV 与 ODS 通过哪个字段查找，谁是减数 |
| [调度](dispatch-graph.md) | 订单、库位 → 余量、装车口 | 订单读一次，需求量与网页库存汇合，线路单独交给 CSV |
| [图书标签](../../examples/branches/books.mjs) | 书号、样式 → 显示标题、馆名 | 已批准的三个 OpenRPC 工具中，哪个先执行，两个字段分别交给谁 |

仓库根目录先运行 `npm ci --ignore-scripts` 与 `npm run build`。接下来任选命令，输出目录必须是新目录。

```sh
node examples/branches/window.mjs --out .any2mcp/materials
node examples/dispatch-graph/demo.mjs --out .any2mcp/dispatch --live
node examples/branches/books.mjs --out .any2mcp/books
```

图书实验把本机合成服务的书号和馆号分别限定为 3 和 4 个字符。方法按名称授权，提供方有具名和按位置传参两种方式。指定 `book` 或 `plain` 时，格式化工具应用对应书名样式。同一次 `lookupBook` 返回标题和馆号，`formatTitle` 与 `lookupHall` 各自使用一个字段。脚本对四组新配对逐一核对实际 RPC 方法列表，确认错误样式在收到请求前被拒绝。脚本结束即关闭图书服务，临时服务的配置仅用于本次验收。需要可重启的示例时可用前两个任务。

## 最小例子

[两次查询请求](../../examples/branches/compare.json)只给出一个文件来源。对于左货号，用户要知道它的字段名。对于右货号，用户要知道它的显示名称。示范没有写列名或列号。

```sh
node dist/cli.js discover examples/branches/compare.json \
  --allow-dataset examples/labels/stock.csv \
  --confirm-samples --confirm-handoffs --out .any2mcp/pair
```

用 `.any2mcp/pair/mcp.json` 启动客户端时，只公开 `product_pair`。传入 `{"left":"G70","right":"J90"}`，应返回 `{"field":"unitsAvailable","label":"产品型号"}`。先查左边或右边对结果没有影响。同一文件使用了两个不同的键，调用仍相互独立。只装 CLI 时可用[安装说明](../installation.md)里的自包含小例子。

## 编写请求

- `version` 固定为 `1`。`name` 决定公开工具名。`input`、`link_1` 到 `link_4` 等内部名称不可用。
- `examples` 共 4 至 12 行。每行由 `input` 和 `output` 两个对象构成。字段名保持一致，每行 1 至 4 个输入和 1 至 8 个输出，值都是字符串。输入元组按 NFC 去重，各字段在训练区都需有变化。输入元组不同允许某个分支重复查同一个键。
- 示例中有多个输入或多个输出时自动选用图搜索。单输入单输出默认使用[线性发现](discover.md)，设置 `"topology":"graph"` 可切换。图搜索不接受 `via` 顺序标记。
- `sources` 列出 1 至 16 个来源声明，具体类型和权限见[来源说明](discover.md)。`dataset` 未指定 `snapshot` 时覆盖所有逐一批准的快照。静态表和 OpenAPI 列表只接受获准的本机 HTTP 来源。目录工具使用 `{"kind":"catalog","name":"difference"}` 这样的声明，并逐项授权 `--only`，同时批准所需的程序、操作或文件。详见[多参数目录](discover-pool.md)。
- 必须使用 `--confirm-samples` 确认用示范做真实试算。`--flow-policy 文件` 只允许列出的传递，`--confirm-handoffs` 单独使用时允许所有获批来源之间传递候选值。数据可能交给最终未入选的操作。只使用非敏感样本和可信的只读程序。自动发现不接受写操作。
- `maxSteps` 默认 4，取值 1 至 4。`maxUsesPerTool` 控制一张图内同一目录工具最多可以调用几次，默认 1，最大 4。重复使用时报告用 `call1`、`call2` 等标识调用。查询同一数据表时可以有不同的键和列组合。`maxCalls` 仅约束发现过程中的目录调用，含消歧和来源检查，默认 128，最大 512。重新学习、工作流推断和部署验收另行计数。

## 哪些情况会拒绝

[搜索](../../src/discover/graph/search.ts)按操作数从少到多尝试。从现有字段向每个输入槽连线，对相同的读取和参数复用结果。每个原始输入都要被使用，每个没有下游的操作都要贡献答案。不把原始输入直接复制到输出，不会凭空猜一个常数或生成代码。只保留训练期有变化的中间字段。最短解是候选范围内的偏好，不能证明用户的实际业务意图。

如果两个候选都符合，CLI 返回 `status: "ambiguous"`，退出码 2，不创建目录。可以加 `"probes":[{"lot":"LA","job":"JB"}]` 这样的完整输入对象。候选都能正常执行且能区分它们时，返回 `recommendation.probe`，从 1 开始编号。预测答案不会显示。加 `--suggest-keys` 时还可重组训练参数并显示推荐输入。最多尝试 32 组，排除已用输入。请另外核对该组合是否适合业务，独立取得答案再插到训练区末尾，保留最后两条验收行。建议为 `null` 时需要人工补充信息。

来源不可用、执行报错或超预算时停止。来源展开最多 32 项，关系映射最多 32768 个。表达式缓存最多 32768 项，每层最多 4096 个待扩展状态，最多检查 200000 个提案，同一最短层最多 64 个解释。超过限制可缩小候选目录、减少允许步数，或在知道来源顺序时改用 [learn](lesson.md)。

## 验证与追溯

1. 训练只使用最后两行之前的输入和答案。底层获准的文件或列表可能包含验收记录。选择流程时不以保留答案排序或打破平局。
2. 倒数第二行检查唯一解释。每个新学习的查询需要至少两个不同的训练键，还要有一个新键做本次复验。重复键的答案需相同。
3. 用选定字段重建项目，按获批来源重新学习。启动新的 MCP 会话，从头推断依赖。核对查询列、接口身份、来源摘要或目录指纹，按表达式对应参数与输出。再逐项核验使用过的中间值，避免两个差异相互抵消。此时仍未使用最后一行的答案。
4. 最后一行留给部署验收。失败时不会另选方案。通过后才发布 `mcp.json`、业务清单与 `report.json`，运行时权限限于被选中的来源。

报告中的 `discovery.graph.steps` 记录来源声明序号（从 1 起计）、参数连接、需要的字段及适用的身份信息。`graph.outputs` 指向答案。`edges` 是候选读取或运算的数量，`selectionCalls` 为选解时实际调用目录工具的次数，`calls` 含后续来源复验或消歧，`mergedOrders` 记录合并的等价顺序。报告不附带示范向量。`--keep-examples` 会另存含原始值及派生查询示范的 `evidence/project.json`，可供 [refresh](../maintenance/refresh.md) 使用，须留在受控本机目录。
