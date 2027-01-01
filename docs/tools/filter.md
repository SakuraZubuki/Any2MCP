# 从样例学习一个受信任的本机程序

如果目标程序接受标准输入并把转换后的文本写到标准输出，可以让 Any2MCP 读取帮助、生成候选参数配置并对照样例试运行。程序不需要已经注册在[内置工具包](toolpacks.md)中。

本页使用项目开发依赖 Prettier，将 JSON 转为每层缩进四个空格的文本。同一套学习器还用 jq 和测试时新建的文本转换程序验证过。

## 先看整个过程

完整演示会操作网页，需安装 Chrome 或按[验证说明](../validation.md#网页示范和协作)选用 Chromium。只学习本机 Prettier 时可跳到下一节，无需浏览器。

```sh
npm ci --ignore-scripts
npm run build
node examples/discover.mjs
```

[演示](../../examples/discover.mjs)先从两组检索示范学习一个[跨页网页搜索](../web/search.md)，再从本机 Prettier 的帮助生成候选配置。它会逐项对照仓库中已经审阅过的参数范围，只有完全符合时才运行学习。随后生成 `find_exhibitions.rows → format_collection.text` 的工作流。对外仅公开 `museum_export(keyword)`。三个新查询分别返回一条、三条和零条记录。

## 给程序准备示例

输入文件是 2 到 8 个对象组成的 JSON 数组，每组使用不同输入。`input` 是送入程序的完整文本，`output` 是期望的完整标准输出，保留尾部换行。最后一组只用于复验，不参与候选选择。

[练习数据](../../examples/filter/indent.json)包含嵌套对象、数组和中文。仅用简单数字、空数组等示范可能让多个格式选项得到完全相同的输出。此时需要提供更有区分度的样例。请用非敏感、可公开的测试数据。

## 第一步，离线生成参数草案

以下命令从仓库根目录执行。只有导出帮助的那一步会运行 Prettier。`draft-filter` 本身不查找或运行目标程序。

```sh
npm run build
mkdir -p .any2mcp/filters
node_modules/.bin/prettier --help > .any2mcp/filters/help.txt
node dist/cli.js draft-filter .any2mcp/filters/help.txt \
  --executable node_modules/.bin/prettier \
  --examples examples/filter/indent.json \
  --out .any2mcp/filters/prettier.json
cat .any2mcp/filters/prettier.json
```

草案根据选项语法、训练数据能否解析成 JSON 和期望输出是否分行，提出有限的格式选项。报告含帮助摘要、行号和选择依据。不会直接执行帮助中的示例。建议仅覆盖常见格式参数，可能遗漏合法选项。也可对照[Prettier 配置](../../examples/filter/prettier.json)或[jq 配置](../../examples/filter/jq.json)手写范围。

每个配置都指向一个具体程序。相对路径以配置文件所在位置为准。自动生成的配置保存本机绝对路径，适合放在 `.any2mcp` 中。配置文件不应放入 MCP 工具清单目录。

| 字段 | 含义 |
| --- | --- |
| `program` | 命令名，需要与可执行文件名及其用法声明一致 |
| `executable` | 你已检查过的可执行文件路径 |
| `options[].flag` | 帮助中有唯一声明的长选项 |
| `options[].values` | `true` 表示带上该开关，`false` 表示省略，字符串仅限帮助中列出的选项或受限的正整数 |

最多 10 个选项，每项最多 8 个取值，组合总数不超过 32。参数通过固定数组传递。程序不会把 MCP 传入的正文解释为命令行选项。

## 第二步，检查配置并试运行

**只批准自己信任的本机纯文本转换程序。** 检查程序、依赖、所有选项组合和输入会触发的行为。一个程序即使从标准输入读数据也可能访问文件或网络。不要使用解释器、命令运行器、插件宿主、可写入文件的命令或接受任意代码的模式。这里没有操作系统级沙箱。

```sh
node dist/cli.js learn-filter .any2mcp/filters/prettier.json \
  --name format_collection --examples examples/filter/indent.json \
  --confirm-filter --tools .any2mcp/learned
```

学习器读取实时帮助，为每个参数核对声明，枚举批准范围内的组合，用训练样例逐个淘汰。只有一个组合完全匹配才会执行最后一组复验。示例中可区分 JSON 与 JSON Stringify 两种格式，以及两空格和四空格两种缩进。最终结果是 `--parser json-stringify --tab-width 4`，同时关闭本地配置加载。

工具清单保留被选中的参数、来源行号、程序入口、帮助和配置的摘要，以及样例数量。清单不保存可执行文件路径、帮助全文或样例正文。脚本入口的摘要不覆盖它导入的整个依赖树，升级后还应使用[只读回归检查](../maintenance/verification.md)。

## 第三步，授予特定配置并用新输入调用

```sh
node dist/cli.js call format_collection '{"text":"[true,42]"}' \
  --tools .any2mcp/learned --only format_collection \
  --allow-filter .any2mcp/filters/prettier.json
```

运行时按原配置授权，检查程序入口文件的摘要。每次执行还会核对帮助和所选参数。只接收 `text`，返回 `text`。单个输入和结果上限各 4096 个 UTF-16 码元。程序在单独的临时工作目录执行，每个进程限时 4.5 秒，标准错误有内容、退出失败或输出格式异常都会停止。

`--allow-filter` 可以重复传入，只适用于这条学习路径。`catalog` 中的 `REVIEWED_PROFILE_FILE` 需要替换成已经核准的本机配置。工具清单本身无法授权程序。`synthesize` 的自动搜索仍只尝试内置的 pack、help 与 Pandoc 工具。要组合已经审阅的自定义转换，请使用 `suggest` 或显式工作流。

## 常见失败

- `FILTER_AMBIGUOUS` 表示至少两个候选通过训练。请在最后一组之前增加能区分它们的例子。
- `FILTER_NO_MATCH` 或 `FILTER_HOLDOUT_FAILED` 表示给定范围不符合示例。请检查末尾换行、选项及版本。
- `FILTER_FLAG_UNSUPPORTED` 或 `FILTER_VALUE_UNSUPPORTED` 表示无法从实际帮助确认参数。不要通过编辑工具清单绕过校验。
- `FILTER_FAILED` 表示调用时程序、帮助、参数或输入输出检查失败。请检查当前版本，必要时重新学习并[比较变更](../maintenance/maintenance.md)。
