# 从输入输出样例合成工作流

给出几组输入和期望输出，`synthesize` 会通过本机 MCP 服务逐步试验已授权的只读文本工具。它可以找到中间步骤和固定的枚举选项，生成一个可复用的 [工作流](workflows.md)。适合已有可对照结果、还不确定如何串联工具的任务。

## 提取分数并排序

[示例请求](../../examples/synthesis/scores.json) 只有三对字符串。第一组的输入是水果名称及分数，每行用 Tab 分列。第二组多了一列区域，可以帮助区分“取第二列”和“去掉第一列”。最后一组包含重复分数、负数和 CRLF 换行，用来独立验证结果。

```json
{
  "examples": [
    { "input": "梨\t12\n桃\t3\n梅\t6", "output": "3\n6\n12\n" },
    { "input": "A\t1.75\twest\nB\t-2\teast\nC\t1.5\tnorth", "output": "-2\n1.5\n1.75\n" },
    { "input": "K\t17\r\nL\t0\r\nM\t17\r\nN\t-9\r\n", "output": "-9\n0\n17\n17\n" }
  ]
}
```

在已安装依赖的仓库根目录运行下面的示例。需要本机 `cut` 和 `sort` 通过 [工具包探测](../tools/toolpacks.md)。首次运行请用新目录，工作流文件应放在清单目录之外。

```sh
npm run build
node dist/cli.js learn-packs --tools .any2mcp/synthesis-tools
node dist/cli.js synthesize examples/synthesis/scores.json \
  --out .any2mcp/scores.json --tools .any2mcp/synthesis-tools \
  --allow-pack cut --allow-pack sort
node dist/cli.js plan .any2mcp/scores.json --tools .any2mcp/synthesis-tools \
  --allow-pack cut --allow-pack sort
node dist/cli.js run .any2mcp/scores.json '{"text":"甲\t50\t北\n乙\t6\t南"}' \
  --tools .any2mcp/synthesis-tools --allow-pack cut --allow-pack sort
```

合成器发现 `cut_tsv_column` 需要固定 `column` 为 `"2"`，然后将其 `text` 输出交给 `sort_numeric`。上面最后一条命令对一组新数据运行，预期输出为 `{"text":"6\n50\n"}`。只有生成的工作流文件保存 `{"constant":"2"}`，计划摘要使用 `{"constant":true}`。其他输入来自工作流的 `input.text` 或上游结果。

可以只向 MCP 客户端公开整个流程。下面的调用同时将底层工具限制在已经选定的两项。

```sh
node dist/cli.js call scores '{"text":"A\t23\nB\t8"}' \
  --workflow .any2mcp/scores.json --tools .any2mcp/synthesis-tools \
  --allow-pack cut --allow-pack sort --only cut_tsv_column --only sort_numeric
```

另一个[去重计数示例](../../examples/synthesis/words.json) 需要 `sort_unique` 和 `wc_lines`。通过 `--only` 可以缩小搜索范围，参数顺序不指定执行顺序。

```sh
node dist/cli.js synthesize examples/synthesis/words.json \
  --out .any2mcp/synthesized-count.json --tools .any2mcp/synthesis-tools \
  --allow-pack wc --allow-pack sort --only wc_lines --only sort_unique
```

## 请求和预算

| 字段 | 要求 |
| --- | --- |
| `examples` | 2 至 8 组 `{input, output}`，输入互不相同。逐字比较输出，包括 Tab、空格及末尾换行 |
| `input`、`output` | 有效 UTF-8 字符串，无 NUL，最多 4096 个 UTF-16 代码单元。输入非空，输出可以为空 |
| `maxSteps` | 可选，默认 3，范围 1 至 4。仅搜索串行的 `text` 到 `text` 转换 |
| `maxCalls` | 可选，默认 1200，范围 1 至 5000。计算实际 `tools/call` 次数，含工具拒绝输入的调用和最后复验，目录查询不计入 |

合成器先试单步，再逐层增加步骤。工具按名称排序，固定参数按本机清单的枚举顺序展开。它复用同一次搜索中相同操作、参数和输入的结果，并保留不同路径以检查歧义。路径扩展次数另有 10000 次上限。搜索预算耗尽时，即使已经找到一个可行流程，若仍无法检查同长度的其他路径也会停止。

前面各组用于搜索最短的唯一流程。末组只在确定流程后交给真实工作流执行器复验一次，复验失败时不再尝试其他组合。几个样例符合预期并不能保证所有输入都适用。请覆盖边界值，并对新的真实数据另做验证。

## 权限和数据

- 范围是经授权的本机 `pack`、`help`、`pandoc` 工具。只接受必需的 `text` 字段和至多一个受限字符串枚举参数。候选必须与已验证清单中的来源、指纹、字段、枚举和只读标记一致。不会调用网页、桌面应用、写入动作或已有工作流。
- 样例会被交给候选本机程序，建议使用无敏感信息的代表性数据，并用 `--only` 限定候选。请求不能指定命令、选项、程序路径或脚本。结果文件、计划和错误摘要不包含样例及中间结果。原始请求文件仍由用户保管。
- 成功时命令写入新的工作流文件，并输出 `file`、`plan` 和 `search`。统计包括工具数、枚举展开数、搜索深度、实际调用数、拒绝数、缓存命中数及留出样例数。不会覆盖已有文件。以后运行该文件时仍需要授权底层工具，建议在更换机器或升级本机程序后重新验证。
- 编程接口为 [synthesize(client, request, authorized)](../../src/synthesis/index.ts)。使用本项目的 `withClient` 建立本地服务连接，第三个参数为同一批清单经 `authorizedTools` 和同一授权策略过滤后的结果。该接口依赖可信的本地服务连接，元数据本身不能证明任意远程服务的身份。

## 失败时如何处理

| 错误 | 含义和处理 |
| --- | --- |
| `SYNTHESIS_INVALID_REQUEST` | 检查样例数量、字段、文本编码及预算，重复输入也会被拒绝 |
| `SYNTHESIS_NO_CANDIDATES` | 当前范围内没有已授权的本地文本转换 |
| `SYNTHESIS_CATALOG_MISMATCH` | 目录与本机声明不一致或发生变化。检查清单、所用版本及授权 |
| `SYNTHESIS_AMBIGUOUS` | 至少两条同长度的最短流程通过训练样例。错误会列出两条路径。可在末组之前补充能区分它们的样例，或缩小候选范围 |
| `SYNTHESIS_NO_MATCH` | 在深度限制内没有匹配项。检查换行符、输入格式及是否授权了必要工具 |
| `SYNTHESIS_BUDGET_EXHAUSTED` | 调用或路径预算不足。先精简候选和枚举，再根据需要调整上限 |
| `SYNTHESIS_MCP_FAILED` | MCP 通信失败或响应格式不符合要求 |
| `SYNTHESIS_VALIDATION_FAILED` | 工作流编译或独立复验失败。检查留出样例并补充更有代表性的训练输入 |

执行 `npm run build` 和 `node --test test/synthesis.test.mjs` 可复现[专项测试](../../test/synthesis.test.mjs)。本机缺少对应程序时，依赖该程序的用例会标注跳过原因。
