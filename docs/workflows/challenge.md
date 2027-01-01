# 用新输入区分同样符合样例的工作流

[生成器](generate.md)找到两个同样短且都能解释训练样例的流程时，会返回 `GENERATE_AMBIGUOUS`。这时可以提供几条允许试用的新输入，让 `challenge` 推荐最值得核实的一条。你掌握正确的业务答案，程序只计算哪些候选在什么字段上意见不同。

## 三种价格，应该再查哪件商品

在仓库根目录运行 `npm run build && node examples/challenge/demo.mjs`。[演示](../../examples/challenge/demo.mjs)使用一份合成的[商品表](../../examples/challenge/prices.csv)。前两件商品的标价、门店价和网价完全相同。拿任意一列当作 `price`，都能通过两条训练样例。第三件商品是独立留出，程序不会用它来选列。

[试探文件](../../examples/challenge/probes.json)列出另外三件商品。报告只返回输入编号、分歧字段及分组统计。下表中的业务解释来自公开演示数据。

| 输入编号 | 三种价格的关系 | `partitions` | 最坏剩余候选数 |
| -------- | -------------- | ------------ | -------------- |
| 1        | 三者相同       | `[3]`        | 3              |
| 2        | 两者相同       | `[2,1]`      | 2              |
| 3        | 三者各异       | `[1,1,1]`    | 1              |

程序推荐第 3 条，分歧字段是 `price`。演示另有一份[已核验的网价](../../examples/challenge/answer.json)。写入新项目后重新运行 `generate`，三条训练和一条留出全部通过。演示再启动生成的 stdio MCP 服务，查询一件前面从未使用的商品并检查结果。

## 分两步操作

先只获取建议。每次试验请使用新目录。

```sh
npm run build
work="$(mktemp -d)"
demo=examples/challenge
node dist/cli.js learn-dataset "$demo/prices.csv" --name prices --tools "$work/tools"
node dist/cli.js challenge "$demo/task.json" --probes "$demo/probes.json" \
  --tools "$work/tools" --allow-dataset "$demo/prices.csv" --confirm-samples
```

试探文件只包含输入，编号从 1 开始。每条输入都要与项目输入的字段完全一致，不能与已有训练、末条留出或其他试探输入重复。

```json
{
  "version": 1,
  "inputs": [{ "sku": "DV-04" }, { "sku": "ES-05" }, { "sku": "FP-06" }]
}
```

然后用独立可信的业务记录核实答案。例如，页面显示的网价对应第三条试探输入。答案必须重复给出该条完整输入，防止调整试探文件顺序后误用答案。还需包含所有输出字段，即使其中只有一个字段发生分歧。

```json
{
  "version": 1,
  "probe": 3,
  "input": { "sku": "FP-06" },
  "output": { "product": "Fountain pen", "price": "42" }
}
```

```sh
node dist/cli.js challenge "$demo/task.json" --probes "$demo/probes.json" \
  --tools "$work/tools" --allow-dataset "$demo/prices.csv" --confirm-samples \
  --answer "$demo/answer.json" --out "$work/updated.json"
node dist/cli.js generate "$work/updated.json" --tools "$work/tools" \
  --allow-dataset "$demo/prices.csv" --confirm-samples --out "$work/bundle"
```

`--answer` 和 `--out` 必须同时提供。第二次执行会重新读取当前工具，仍只用原训练样例搜索。允许提供任意一条确实能区分候选的输入对应的答案。程序核对输入编号、字段和完整输出，在至少一个且少于全部候选匹配时才保存副本。它不能证明用户给出的业务答案正确。若答案与所有候选冲突，返回 `CHALLENGE_ANSWER_CONFLICT`，请检查任务范围、数据版本与答案来源。

新样例插在原末条之前，原留出仍放在最后。新项目文件必须位于已存在的目录中、工具目录之外，且不得重名。文件以私有权限创建，包含项目原始样例和核验答案，请按业务数据保管。若 `refinement.remaining` 大于 1，仍需对新项目继续消歧，下一轮试探文件应去掉已经加入训练的输入。生成器会独立搜索并验证新项目。

## 如何阅读证据

- `candidates` 是当前最短层中完整符合训练的候选数。不同工具、不同参数连接和不同输出映射都能形成独立解释。独立分支只改变执行顺序时只计一次。只有一个候选时省去试探，`recommended` 为 `null`。找不到候选时返回 `GENERATE_NO_MATCH`。
- 每个 `probes` 条目给出编号和状态。`same` 表示结果一致。`split` 表示存在分歧，`fields` 给出对应的输出字段名。`unavailable` 表示至少一个候选无法处理该输入，例如超出约束、查无记录或工具报告失败。该条不会用于推荐或采纳答案。连接失败、非法输出或目录发生变化则终止整个分析。
- 按**完整输出**是否相同分组。`partitions` 列出各组大小，降序排列，不包含实际结果。`worstRemaining` 是最大组大小。`separatedPairs` 是落在不同组的无序候选对数量。推荐时优先最小化最大组，再最大化区分开的候选对数量，最后选编号最小的输入。没有可区分的输入时返回 `recommended: null`。
- `stats.trainingCalls` 和 `stats.probeCalls` 记录实际的 MCP `callTool` 次数。两阶段共用一次调用内的缓存，合计为 `stats.calls`。演示中三种投影复用同一次查询结果，共调用 5 次，另有 6 次缓存命中。目录读取、前置来源学习和后续独立生成的开销另外计算。

## 授权与限制

仅使用经审阅、结果稳定的只读工具。必须明确提供 `--confirm-samples` 和对应来源权限。使用 `"sources": "granted"` 还要指定 `--discover`。授权范围内的候选可能接收样例输入及中间值，项目可通过 `from` 限制字段流向。请只提供可共享的测试数据，使用 `--only` 缩小候选范围。报告没有样例值、预测值或原始服务错误。应用自身可能保留请求日志。

每轮允许 1 至 16 条试探输入，最多 64 个同样最短的候选，最多 4 步、4,096 次搜索提议。训练与试探共享项目的 `maxCalls`，默认 128，最多 512。任何搜索上限耗尽均报错，不在截断的候选集合上做推荐。项目总样例上限为 12，达到上限后仅能查询建议。试探和答案文件各不超过 2 MiB。

设计参考了 [Interactive Program Synthesis](https://arxiv.org/pdf/1703.03539) 中用反馈缩小候选范围的做法。这里仅比较用户主动提供的有限输入，采用上述确定性分组规则。得到唯一候选也只表明它符合当前样例和搜索范围，仍需独立验证。
