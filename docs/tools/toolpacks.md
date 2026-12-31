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

下面两条命令分别演示按列提取及繁体转简体。先检查相应操作是否通过探测。用 `--only` 可以将整包授权进一步缩小到指定工具。

```sh
node dist/cli.js call cut_tsv_column '{"text":"书名\t页数\r\n长河\t125\r\n春雨\t82","column":"2"}' --tools .any2mcp/cli --allow-pack cut --only cut_tsv_column
node dist/cli.js call uconv_chinese '{"text":"學習漢字","target":"simplified"}' --tools .any2mcp/cli --allow-pack uconv --only uconv_chinese
```

预期结果分别为 `{"text":"页数\n125\n82\n"}` 和 `{"text":"学习汉字"}`。

## 覆盖范围

所有工具都接受字符串 `text` 并返回 `{text: string}`。下表列出 20 个程序的 42 项候选操作。所有枚举参数都用字符串表示，包括数值。不同平台、版本和安装目录可能只提供其中一部分。

| 包 | 工具名 | 行为及限制 |
| --- | --- | --- |
| jq | `jq_pretty`、`jq_compact`、`jq_keys`、`jq_array_to_lines` | JSON 排序美化、压缩、列出对象键、数组转 JSON Lines。只收一个 JSON 值，固定过滤器。大整数和小数遵循本机 jq 的数字语义 |
| wc | `wc_words`、`wc_lines`、`wc_bytes`、`wc_codepoints` | 前三项为 C locale 下的词数、换行符数和 UTF-8 字节数。末尾无换行的最后一行不增加换行符数。最后一项按 Unicode 码点计数，组合标记单独计数 |
| sort | `sort_lines`、`sort_reverse`、`sort_unique`、`sort_numeric` | 前三项按 C locale 的字节次序升序、降序和排序去重。最后一项按数值升序，同值保序。每行一个十进制数，可有负号，整数 1 至 9 位，可选小数部分 1 至 6 位 |
| uniq | `uniq_adjacent`、`uniq_repeated`、`uniq_singletons` | 分别合并相邻相同行、列出相邻重复组和保留长度为一的组 |
| tr | `tr_ascii_case`、`tr_squeeze_blanks` | 前者另需字符串 `direction`，可选 `upper` 或 `lower`。后者把连续空格和 Tab 合成一个空格 |
| expand | `expand_tabs` | 另需字符串 `width`，可选 `"2"`、`"4"` 或 `"8"`，按列展开 Tab |
| unexpand | `unexpand_leading` | 按八列制表位压缩行首空格 |
| fmt | `fmt_paragraphs` | 按 72 列重排纯文本段落 |
| column | `column_align_tsv` | 对齐简单 Tab 表格用于显示。空单元格可能合并 |
| plutil | `plutil_json_to_xml` | 将符合属性列表类型约束的 JSON 对象或数组转为 XML plist。在 macOS 实测 |
| textutil | `textutil_plain_to_html`、`textutil_plain_to_rtf` | macOS 上将纯文本转换为 HTML、RTF 标记，保留原始输出供后续处理。生成的标记按普通文本传递 |
| head | `head_lines` | 取前几行。`limit` 可选 1、3、5、10、20 或 50 |
| tail | `tail_lines`、`tail_no_header`、`tail_reverse` | 取末尾几行（`limit` 同 head）、去掉首行、按行倒序。最后一项需要支持 `tail -r` 的实现，如 BSD tail |
| rev | `rev_lines` | 在每行内反转 Unicode 码点，可能拆开组合字符和由多个码点构成的表情 |
| nl | `nl_lines` | 对每一行从 1 开始编号，空行也编号。行号右对齐至四列，再接 Tab。拒绝保留分隔符 U+001F |
| cut | `cut_tsv_column`、`cut_tsv_drop_first` | 按 `column`（1 至 8）选列或删除首列。每行至少两列，各行列数一致，保留空单元格，所选列必须存在 |
| paste | `paste_tsv_row`、`paste_tsv_grid` | 一行一个单元格，输入不能有 Tab。合成一行 TSV 或按 `columns`（2、3、4）分组。最后一行不足时补空单元格 |
| fold | `fold_wrap` | 按 `width`（40、72、80）折行，尽量按单词边界切分。保留已有换行。宽字符和制表位显示取决于本机版本 |
| iconv | `iconv_mac` | 按 `direction`（`to_mac`、`from_mac`）在 UTF-8 与 UTF-8-MAC 之间转换。需要本机支持该编码，按规范分解检查等价性 |
| uconv | `uconv_normalize`、`uconv_case`、`uconv_chinese`、`uconv_kana`、`uconv_width`、`uconv_latin_ascii` | 使用 ICU 的预设文本变换。具体参数见下表 |

新增的 `sort_numeric` 以及 head、tail、rev、nl、cut、paste、fold 操作将 CRLF 转成 LF，拒绝单独的 CR，并为未结束的最后一行补 LF。仅有标题行时 `tail_no_header` 返回空字符串。TSV 按字面制表符分列，不解释引号或转义。

| ICU 操作 | 额外参数 | 注意事项 |
| --- | --- | --- |
| `uconv_normalize` | `form` 为 NFC、NFD、NFKC、NFKD | 兼容形式 NFKC 和 NFKD 会合并部分视觉差异，例如 ① 和 1 |
| `uconv_case` | `direction` 为 upper、lower | 采用 Unicode 默认规则，可能改变字符数 |
| `uconv_chinese` | `target` 为 simplified、traditional | 简繁转换可能存在一对多映射，专名及歧义词应人工复查 |
| `uconv_kana` | `target` 为 hiragana、katakana | 转换平假名和片假名 |
| `uconv_width` | `target` 为 full、half | 在存在对应形式时转换全角和半角 |
| `uconv_latin_ascii` | 无 | 折叠拉丁字母重音和部分标点。其他文字可能保留，结果未必全是 ASCII |

## 执行证据

`discoverPacks()` 返回通过验证的工具列表和探测报告。报告中 `verified` 是通过的工具数，`packs` 按程序列出总体状态及操作检查。程序状态包括 `missing`、`unavailable`、`partial` 和 `verified`。单项状态区分成功、结果不符和执行失败。带枚举的操作要通过所有选项的样本才能注册。

- `programDigest` 记录发现时所选程序文件的指纹。执行前重新选取本机程序并计算指纹。程序升级或换机后出现差异，需要在新目录重新学习。
- `recipeDigest` 记录该操作在[目录](../../src/toolpacks/catalog.ts)中的定义，覆盖内置参数、输入与结果类型、样本及期望值。加载时还会与当前参数约束逐项比对。指纹用于发现变化，不证明软件来源，也不覆盖所有运行依赖。
- 运行时只在 `/usr/bin`、`/bin`、`/opt/homebrew/bin`、`/usr/local/bin`、`/opt/local/bin` 依次查找已知程序，忽略调用者的 PATH。只有 `uconv` 额外尝试 `/opt/homebrew/opt/icu4c/bin` 和 `/usr/local/opt/icu4c/bin`。只读取标准输入并接收标准输出，进程不经 shell，环境只传入区域设置与基础命令路径。程序由当前系统用户执行，仍需信任本机程序和对应安装目录。
- 输入需为有效的 UTF-8 文本，不含 NUL。输入长度为 1 到 4096 个 UTF-16 代码单元，结果上限也为 4096。单次进程时间限制为 4 秒，stdout 与 stderr 缓冲上限各 128 KiB。超限报错，避免把截断数据交给下游。文档标记可能比原文长得多。
- 结果由程序退出状态、输出类型与大小共同检查。样本通过只说明特定示例符合预期。不同版本的排版可能略有差异，跨平台复用前应重新验证。

## 扩展与验证

1. 在 [catalog.ts](../../src/toolpacks/catalog.ts) 或 [text.ts](../../src/toolpacks/text.ts) 增加一项静态配置，命名为程序名和操作 ID。定义目的、固定选项、输入类型、输出检查与示例。枚举参数映射到预定义的选项数组。避免文件、网络、额外进程、动态脚本及以用户输入构造参数。
2. 如果结果不符合现有类型，在 [engine.ts](../../src/toolpacks/engine.ts) 或 [text-checks.ts](../../src/toolpacks/text-checks.ts) 增加检查。JSON、计数、排版与文档标记分别处理。对允许的输入类型和编码做回归验证。
3. 在 [pack-examples.mjs](../../test/fixtures/pack-examples.mjs) 加入不同于发现样本的输入和期望值，供直接运行及整包 MCP 调用复用。边界情况可写入 [toolpacks.test.mjs](../../test/toolpacks.test.mjs)。运行 `npm run build` 和 `node --test test/toolpacks.test.mjs`。检查跳过项及原因。运行 `npm test` 验证与其他模块的兼容性。

本机 macOS arm64 试验中 20 个程序的 42 项候选操作均通过探测，53 项工具包测试全部通过。[整包测试](../../test/kit.test.mjs) 在同一 MCP 进程调用了这 42 项操作和另 17 个工具。v0.3 的 22 项工具包配方指纹保持不变，同机程序未变时旧清单仍可直接使用。其他系统按实际安装和探测结果注册。

实现参考 [jq 官方手册](https://jqlang.org/manual/)、[ICU 文本转换指南](https://unicode-org.github.io/icu/userguide/transforms/general/)、[Unicode 规范化形式](https://www.unicode.org/reports/tr15/) 与 [Node.js 子进程文档](https://nodejs.org/api/child_process.html)。本机选项和期望值由实际运行样例核对。
