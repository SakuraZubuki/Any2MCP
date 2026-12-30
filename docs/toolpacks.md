# 本地 CLI 工具包

一个包对应一个本机程序。Any2MCP 对目录中预先审查过的操作运行小样本，只把通过的操作交给 MCP。调用方提供业务输入，运行时选择已验证的参数组合。这个适配器适合处理从其他工具收到的一段文本，如 JSON、美化后的标题或制表符分隔的数据。

## 试用

在仓库根目录安装依赖后执行以下命令。需要 macOS 或 Linux 上受信任的本地程序。只在自己信任工具安装目录及其内容的机器上运行发现命令。首次学习会实际运行本机已安装且在目录中的程序，测试数据来自仓库。

```sh
npm run build
node dist/cli.js learn-packs --tools .any2mcp/cli
node dist/cli.js list --tools .any2mcp/cli --allow-pack wc
node dist/cli.js call wc_words '{"text":"Summer reading list"}' --tools .any2mcp/cli --allow-pack wc
```

最后一次调用应得到 `{"text":"3"}`。如果本机也通过了 `sort` 的验证，可以把排序去重结果直接交给计数工具。

```sh
node dist/cli.js pipe sort_unique.text wc_lines.text '{"text":"pear\napple\npear\n"}' --tools .any2mcp/cli --allow-pack sort --allow-pack wc
```

结果为 `{"text":"2"}`。只有被明确授权的包才应出现在当前服务的工具列表中。使用 `config` 和同样的授权参数可生成 MCP 客户端启动配置。

## 覆盖范围

所有工具都接受字符串 `text` 并返回 `{text: string}`。下表列出候选操作。不同平台、版本和安装目录可能只提供其中一部分。

| 包 | 工具名 | 行为及限制 |
| --- | --- | --- |
| jq | `jq_pretty`、`jq_compact`、`jq_keys`、`jq_array_to_lines` | JSON 排序美化、压缩、列出对象键、数组转 JSON Lines。只收一个 JSON 值，固定过滤器。大整数和小数遵循本机 jq 的数字语义 |
| wc | `wc_words`、`wc_lines`、`wc_bytes` | C locale 下的词数、换行符数和 UTF-8 字节数。末尾无换行的最后一行不增加换行符数 |
| sort | `sort_lines`、`sort_reverse`、`sort_unique` | 按 C locale 的字节次序升序、降序和排序去重。保留本机程序输出的换行 |
| uniq | `uniq_adjacent`、`uniq_repeated`、`uniq_singletons` | 分别合并相邻相同行、列出相邻重复组和保留长度为一的组 |
| tr | `tr_ascii_case`、`tr_squeeze_blanks` | 前者另需字符串 `direction`，可选 `upper` 或 `lower`。后者把连续空格和 Tab 合成一个空格 |
| expand | `expand_tabs` | 另需字符串 `width`，可选 `"2"`、`"4"` 或 `"8"`，按列展开 Tab |
| unexpand | `unexpand_leading` | 按八列制表位压缩行首空格 |
| fmt | `fmt_paragraphs` | 按 72 列重排纯文本段落 |
| column | `column_align_tsv` | 对齐简单 Tab 表格用于显示。空单元格可能合并 |
| plutil | `plutil_json_to_xml` | 将符合属性列表类型约束的 JSON 对象或数组转为 XML plist。在 macOS 实测 |
| textutil | `textutil_plain_to_html`、`textutil_plain_to_rtf` | macOS 上将纯文本转换为 HTML、RTF 标记，保留原始输出供后续处理。生成的标记按普通文本传递 |

## 执行证据

`discoverPacks()` 返回通过验证的工具列表和探测报告。报告中 `verified` 是通过的工具数，`packs` 按程序列出总体状态及操作检查。程序状态包括 `missing`、`unavailable`、`partial` 和 `verified`。单项状态区分成功、结果不符和执行失败。带枚举的操作要通过所有选项的样本才能注册。

- `programDigest` 记录发现时所选程序文件的指纹。执行前重新选取本机程序并计算指纹。程序升级或换机后出现差异，需要在新目录重新学习。
- `recipeDigest` 记录该操作在[目录](../src/toolpacks/catalog.ts)中的定义，覆盖内置参数、输入与结果类型、样本及期望值。加载时还会与当前参数约束逐项比对。指纹用于发现变化，不证明软件来源，也不覆盖所有运行依赖。
- 运行时只在 `/usr/bin`、`/bin`、`/opt/homebrew/bin`、`/usr/local/bin`、`/opt/local/bin` 依次查找已知程序，忽略调用者的 PATH。只读取标准输入并接收标准输出，进程不经 shell，环境只传入区域设置与基础命令路径。程序由当前系统用户执行，仍需信任本机程序和对应安装目录。
- 输入需为有效的 UTF-8 文本，不含 NUL。输入长度为 1 到 4096 个 UTF-16 代码单元，结果上限也为 4096。单次进程时间限制为 4 秒，stdout 与 stderr 缓冲上限各 128 KiB。超限报错，避免把截断数据交给下游。文档标记可能比原文长得多。
- 结果由程序退出状态、输出类型与大小共同检查。样本通过只说明特定示例符合预期。不同版本的排版可能略有差异，跨平台复用前应重新验证。

## 扩展与验证

1. 在 [catalog.ts](../src/toolpacks/catalog.ts) 增加一项静态配置，命名为程序名和操作 ID。定义目的、固定选项、输入类型、输出检查与示例。枚举参数映射到预定义的选项数组。避免文件、网络、额外进程、动态脚本及以用户输入构造参数。
2. 如果结果不符合现有类型，在 [engine.ts](../src/toolpacks/engine.ts) 增加检查。JSON、计数、排版与文档标记分别处理。对允许的输入类型和编码做回归验证。
3. 在 [test/toolpacks.test.mjs](../test/toolpacks.test.mjs) 加入不同于发现样本的输入和期望值。运行 `npm run build` 和 `node --test test/toolpacks.test.mjs`。检查跳过项及原因。运行 `npm test` 验证与其他模块的兼容性。

本机 macOS arm64 试验中 11 个程序的 22 项候选操作均通过探测，25 项独立测试全部通过。其他系统按实际安装和探测结果注册。

实现参考 [jq 官方手册](https://jqlang.org/manual/) 与 [Node.js 子进程文档](https://nodejs.org/api/child_process.html)。本机选项和期望值由实际运行样例核对。
