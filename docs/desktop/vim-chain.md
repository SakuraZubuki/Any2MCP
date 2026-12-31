# 从样例推断两步 Vim 编辑操作

当单次编辑无法得到目标文本时，给 `learn-vim` 加上 `--max-steps 2`。学习器会先尝试单步，只有所有单步都无法匹配训练集时才尝试两步。调用方只需给出原文和期望结果，无需指明动作、先后顺序或中间文本。

## 统一零件编号

运行 `npm run vim-chain`，可以在临时目录中完成学习和真实 MCP 调用。若要保留工具，在仓库根目录选择一个新的输出目录。

```sh
npm run build
node dist/cli.js learn-vim --name canonical_parts --examples examples/vim-chain/lines.json --max-steps 2 --confirm-vim --tools .any2mcp/parts
node dist/cli.js inspect --tools .any2mcp/parts
node dist/cli.js call canonical_parts '{"text":"Kit-02\nSLOT-9\nkit-02\nA-01\nslot-9\n"}' --tools .any2mcp/parts --allow-vim --only canonical_parts
```

[示范文件](../../examples/vim-chain/lines.json)包含两条训练样例和一条独立复验样例。

```json
[
  { "input": "Zulu\nalpha\nzulu\nBRAVO\nbravo", "output": "alpha\nbravo\nzulu" },
  { "input": "Cloud\nLake\nCLOUD\nForest\nlake", "output": "cloud\nforest\nlake" },
  { "input": "Tech\nMap\nTECH\nAI", "output": "ai\nmap\ntech" }
]
```

第一条输入中的 `Zulu` 和 `zulu` 大小写不同，直接排序去重会保留两行。先转成小写就能合并这两行。实测系统 Vim 9.1.1752 唯一匹配的顺序为 `lowercase` → `sort_unique`。测试时仅提供最终期望输出，最后一条留出数据不参与选择。使用未出现在示范中的零件编号调用，返回如下结果。

```json
{ "text": "a-01\nkit-02\nslot-9\n" }
```

## 如何选择与复验

- 默认 `--max-steps 1` 只检查单步，原有单步清单仍然有效。即使设置为 2，只要找到了唯一的单步解，也会直接验证并保存单步工具。
- 固定候选全部来自[系统 Vim 的受限操作](vim.md)。两步允许重复同一动作，例如连续增加两列缩进两次。若 15 个动作都通过预检，最多有 15 条单步路径和 225 条有序的两步路径。
- `candidates` 统计进入搜索的候选路径数。相同动作处理相同文本时，学习器仅在本次训练内复用计算结果，仍分别判断每条路径。每次训练最多进行 384 次不同的动作试算，达到上限后需要更多试算时会停止，不接受只检查了部分候选的结论。版本预检、留出复验及固定样本检查单独计数。
- 在最短匹配长度下，若有多条路径满足全部训练样例，学习会以 `VIM_AMBIGUOUS` 结束。可加入能体现动作顺序的训练数据，例如同一个标识符的混合大小写形式。不要用最后一条留出数据打破平局。
- 选中路径后，用全新的 Vim 进程验证最后一条样例。失败时报告 `VIM_HOLDOUT_FAILED`，不会改选更长的路径。
- 两步清单使用 `command` 保存第一步，`chain.second` 保存第二步。学习时另用固定合成文本运行两步，把动作顺序、合成输入、中间结果和最终结果一起计算摘要，只把摘要写入 `chain.witnessDigest`。每次调用前都会重新运行这组检查。结果改变会触发 `VIM_WITNESS_CHANGED`，用户文本不会进入该编辑流程。此检查只能覆盖预设样本的行为。
- 两步分别在独立 Vim 进程中执行，中间文本经受控数据管道传给下一步。每一步都沿用无文件缓冲区和固定命令。输入和中间文本必须非空，各阶段最多 4,096 个 UTF-16 码元。输出可为空。清单不保存用户的示范文本或中间值。

## 诊断和测试

`VIM_NO_MATCH` 表示没有满足全部训练样例的路径。`VIM_SEARCH_LIMIT` 表示试算次数达到限制，可将区分度较高的示范放在训练集前面。`VIM_EMPTY_INTERMEDIATE` 或 `VIM_OUTPUT` 提示中间结果为空或文本超出限制。版本、工具或复验结果改变时，先检查安装，再在新目录学习并[审阅差异](../maintenance/maintenance.md)。

在已有构建上执行 `node --test --test-concurrency=1 test/vim-chain.test.mjs test/vim.test.mjs`，验证最短路径、同长歧义、独立留出、两步复验、预算限制和原有单步工具。实机测试使用 macOS 的 `/usr/bin/vim`。
