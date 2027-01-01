# 用系统 Vim 从纯文本样例学习动作

`learn-vim` 在无窗口的 Vim 进程中尝试固定的编辑操作，按输入和期望输出找出唯一匹配项，再用没有参与选择的最后一条样例验证。整个过程只操作内存缓冲区。

默认 `--max-steps 1` 只尝试单步。改为 [`--max-steps 2`](#两步编辑) 可以从同一批样例推断两个连续动作。

## 整理一批库存编号

在仓库根目录安装依赖后，运行 `npm run build && node examples/vim/demo.mjs`。[演示程序](../../examples/vim/demo.mjs)使用临时清单完成学习、授权、MCP 调用和自动核对。要保留生成的工具，请选择一个新目录执行以下命令。

```sh
npm run build
node dist/cli.js learn-vim --name sort_distinct_lines --examples examples/vim/lines.json --confirm-vim --tools .any2mcp/vim
node dist/cli.js inspect --tools .any2mcp/vim
node dist/cli.js call sort_distinct_lines '{"text":"B-12\nA-03\nB-12\nC-02\nA-03\n"}' --tools .any2mcp/vim --allow-vim --only sort_distinct_lines
```

本机 macOS 系统 Vim 9.1.1752 有 15 个候选动作通过预检。两组训练数据选出了 `sort_unique`。中文馆区名称的独立复验通过后，工具可以接收新的库存编号。输出保留原有的末尾换行。

```json
{ "text": "A-03\nB-12\nC-02\n" }
```

`--confirm-vim` 仅确认学习时试运行。启动 MCP 服务或调用时需要另行指定 `--allow-vim`，可用 `--only` 限定授权工具。

## 如何准备样例

[示范文件](../../examples/vim/lines.json)是由 3 至 8 对字符串组成的 JSON 数组。输入不能重复。除最后一条外，其他条目用于训练，训练输出至少有两种，至少有一条样例改变了输入。最后一条仅用于验证。

```json
[
  { "input": "pear\napple\npear\norange", "output": "apple\norange\npear" },
  { "input": "fjord\natlas\ncove\natlas", "output": "atlas\ncove\nfjord" },
  { "input": "西馆\n东馆\n南馆\n东馆", "output": "东馆\n南馆\n西馆" }
]
```

例如只提供无重复行的小写单词，普通排序、忽略大小写排序和排序去重可能得到相同结果。要学习排序去重，应在训练中加入重复行。留出样例不会用于打破平局。

输入和输出均为 `text` 字符串，最多 4,096 个 UTF-16 码元。输入非空，输出可为空。使用 LF 换行，允许水平制表符，拒绝 CR、NUL、ESC 等控制字符和未配对的代理码元。末尾的 LF 单独保留，内文的空行会参加变换。

## 候选动作

| 类别 | 清单中的动作标识 | 行为 |
| --- | --- | --- |
| 排序 | `sort_ascending`、`sort_descending`、`sort_ignore_case` | 逐行进行升序、降序或忽略大小写的升序排列 |
| 数值排序 | `sort_numeric` | 按每行识别出的首个十进制整数排序，数字前的减号可能被识别为负号 |
| 去重 | `sort_unique`、`sort_unique_descending`、`deduplicate_adjacent` | 排序后去重，或仅合并相邻重复行 |
| 行序 | `reverse_lines` | 反转行顺序 |
| 缩进 | `indent_two`、`unindent_two` | 按 Vim 的移位规则增加或减少两个缩进列。展开制表符，制表位宽度为 8 |
| 空白 | `trim_left`、`trim_right` | 移除每行开头或结尾的空格和水平制表符 |
| 大小写 | `uppercase`、`lowercase`、`swap_case` | 按 Vim 的内置规则转换大小写 |

完整的[固定操作与探针](../../src/vim/engine.ts)可逐项审阅。编辑语义见 [Vim 的文本修改、排序和去重手册](https://vimhelp.org/change.txt.html)。不同版本的可用动作可能不同，每项先在单独进程中运行合成样本，只有给出预期值的动作才会参与选择。

## 两步编辑

统一零件编号时，直接排序去重会保留 `Zulu` 和 `zulu` 两行。给出[混合大小写的示范](../../examples/vim-chain/lines.json)，让 Vim 找出能合并它们的操作顺序。运行 `node examples/vim-chain/demo.mjs` 可在临时目录完成[学习与 MCP 调用](../../examples/vim-chain/demo.mjs)。要保留工具，请在仓库根目录执行以下命令，输出到新目录。

```sh
npm run build
node dist/cli.js learn-vim --name canonical_parts --examples examples/vim-chain/lines.json --max-steps 2 --confirm-vim --tools .any2mcp/parts
node dist/cli.js inspect --tools .any2mcp/parts
node dist/cli.js call canonical_parts '{"text":"Kit-02\nSLOT-9\nkit-02\nA-01\nslot-9\n"}' --tools .any2mcp/parts --allow-vim --only canonical_parts
```

本机 Vim 9.1.1752 根据前两组示范选出 `lowercase` → `sort_unique`，第三组独立复验通过。上面的新输入返回 `{"text":"a-01\nkit-02\nslot-9\n"}`。

[搜索](../../src/vim/search.ts)先尝试单步。只有单步全部不符时才尝试两步，允许重复动作。最短解不唯一或独立复验失败都会停止。15 个动作都可用时，`candidates` 在单步匹配时为 15，进入两步搜索时再加 225。训练期间可复用相同动作对相同文本的结果，最多试算 384 次。程序预检、独立复验和固定样本检查另计。

两步在独立的 Vim 进程中运行，中间文本须非空且满足输入限制。清单以 `command` 和 `chain.second` 保存动作顺序，`chain.witnessDigest` 绑定动作、固定样本、中间结果和最终结果。调用前重新运行这组检查，结果改变时停止处理用户输入。检查范围限于固定样本。

## 执行边界

- 仅使用 `/usr/bin/vim`。检查实际程序文件的位置、所有者、写权限和摘要。学习与调用均检测运行版本、内置动作和隔离选项，调用前核对已记录的程序、固定代码与候选集合。程序摘要检查不能替代系统软件来源验证。
- 为每组操作创建空的临时工作目录和 HOME。采用 [Vim 的限制模式及静默 Ex 启动选项](https://vimhelp.org/starting.txt.html)，关闭文件写入、初始化文件、插件、viminfo、交换文件、持久撤销、剪贴板联动及 [modeline](https://vimhelp.org/options.txt.html#modeline)。每个新进程执行后核对实际选项，调用结束检查临时目录是否保持为空并清理。
- 标准输入不接收任何用户数据。输入编码成 JSON 行数组，经独立的匿名管道 `/dev/fd/3` 传入，用 [setline()](https://vimhelp.org/builtin.txt.html#setline%28%29) 填入无文件缓冲区。命令行只含固定操作和参数，不把文字作为 Ex、按键、文件名或 shell 代码。输出通过 Unicode 码点数组返回，防止终端显示格式改变文字。
- 清单只保存工具名、动作标识、版本、摘要、候选可用情况、样例数量和字段约束，不保存示范值、路径或命令脚本。样例文件仍由提供者保管。
- 本轮实测平台为 macOS。需要兼容上述数据管道、内置 JSON 函数和限制选项的 Vim。无法重新打开匿名描述符的环境可能无法使用，例如某些 Linux 安装。不会回退到从标准输入执行命令。

## 常见失败

| 错误 | 处理方式 |
| --- | --- |
| `VIM_UNAVAILABLE`、`VIM_PIPE`、`VIM_ISOLATION` | 检查系统 Vim、匿名管道支持及隔离条件 |
| `VIM_EXAMPLES`、`VIM_INPUT`、`VIM_OUTPUT` | 检查字段、文本长度、控制字符和 LF 换行 |
| `VIM_NO_MATCH`、`VIM_AMBIGUOUS` | 核对候选范围，训练集需唯一确定最短动作序列 |
| `VIM_HOLDOUT_FAILED` | 选中的动作在最后一组输入上产生不同结果 |
| `VIM_SEARCH_LIMIT` | 试算超出预算，将更有区分度的示范放到训练集前面 |
| `VIM_EMPTY_INTERMEDIATE` | 第一步产生了空文本，无法交给第二步 |
| `VIM_CHANGED`、`VIM_CONTRACT`、`VIM_WITNESS_CHANGED` | 复查安装或清单，更换目录重新学习并[审阅差异](../maintenance/maintenance.md) |

已有构建上执行 `node --test --test-concurrency=1 test/vim-chain.test.mjs test/vim.test.mjs`。测试覆盖 CLI 与 MCP、命令外观的普通文本、Unicode、末尾换行、长度边界、最短路径、歧义、留出失败、试算预算和版本变化。实机用例在非 macOS 或缺少系统 Vim 时跳过。
