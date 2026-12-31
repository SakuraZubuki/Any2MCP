# 从 CLI 帮助学习转换工具

`learn-help` 读取一份主动提供的本地帮助文本，提取命令语法和来源行号。对已支持的程序，学习器还会核对本机程序的帮助，执行内置样例，只为实际通过的转换生成 MCP 工具。整个过程无需联网或模型密钥。

如果手头有可信程序的输入输出示例，可以继续使用[草案与试运行](filter.md)，从有限的候选参数里找出能复现样例的组合。`learn-help` 本身仍只执行内置程序。

## 一份未知命令的帮助

```sh
npm run build
node dist/cli.js learn-help notebook examples/help/notebook.txt
```

[这份示例](../../examples/help/notebook.txt) 第 4、5 行列出两个子命令。第 8 行的 `-f` 对应 `--format`，有 `plain`、`markdown`、`html` 三种取值。报告给出这些候选项和行号。因为尚未定义该程序的标准输入输出契约和验证样例，`files` 为空。学习器不会查找或启动 notebook。

## 用本机 jq 和 Python 演示

以下示例需要已安装的可信 jq 与 Python 3。先在空目录中保留自己的帮助文件。命令使用仓库默认忽略的 `.any2mcp` 目录。

```sh
mkdir -p .any2mcp/help-sources
jq --help > .any2mcp/help-sources/jq.txt
python3 -I -S -B -X utf8 -m json.tool --help > .any2mcp/help-sources/python.txt

node dist/cli.js learn-help jq .any2mcp/help-sources/jq.txt --tools .any2mcp/help-tools
node dist/cli.js learn-help python_json .any2mcp/help-sources/python.txt --tools .any2mcp/help-tools
node dist/cli.js inspect --tools .any2mcp/help-tools
```

`python_json` 是固定模块的授权标识。程序名参数只接受简单名称。检查报告的 `verified` 和 `checks`，首次运行后重复学习请换一个输出目录，避免覆盖已审阅的清单。

只开放 jq 缩进操作。参数 `width` 是字符串枚举。

```sh
node dist/cli.js call help_jq_indent '{"text":"[1,true,null]","width":"2"}' \
  --tools .any2mcp/help-tools --allow-help jq --only help_jq_indent
```

将 jq 排序后的 JSON 交给 Python 压缩，结果的 `text` 应为 `{"a":2,"z":3}`。

```sh
node dist/cli.js pipe help_jq_sort_keys.text help_python_json_compact.text \
  '{"text":"{\"z\": 3, \"a\": 2}"}' \
  --tools .any2mcp/help-tools --allow-help jq --allow-help python_json \
  --only help_jq_sort_keys --only help_python_json_compact
```

只有同时授予对应程序和工具的服务才会暴露这些操作。省略 `--only` 时将开放该程序下全部已加载且获得授权的操作。用相同授权参数调用 `config` 可以生成客户端启动配置。

## 候选与证据

| 报告字段 | 作用 |
| --- | --- |
| `command`、`usages` | 主命令和语法摘要的来源位置 |
| `subcommands`、`positionals` | 候选子命令与位置参数。优先保留单独声明段的行号 |
| `options` | 标志、别名、参数名、可识别的枚举值。换行列举的可选值另附 `choicesLine` |
| `unknowns` | 缺少用法段、程序身份冲突、无法可靠解析的声明或缺少已审查的操作绑定 |
| `checks` | 逐项说明没有声明、程序不可用、安装版本帮助不匹配、试运行失败或已验证 |
| `verified` | 通过验证并生成的工具数 |

行号从 1 开始。生成物记录原始帮助摘要 `sourceDigest`、命令行号 `usageLine`、必要选项的 `optionLines` 和程序、操作定义的指纹。示例段中的标志不构成声明，冲突声明会阻止相应工具生成。若只提供文档中的个别操作，其他已安装的操作也不会自动进入工具集。

## 当前覆盖

所有操作通过标准输入接受 `text`，返回同名字符串字段。两个程序都提供 `compact`、`sort_keys`、`tab` 和 `indent` 操作，名称前缀分别为 `help_jq_` 和 `help_python_json_`。仅 `indent` 还需要 `width`，支持 `"2"`、`"4"` 两个已验证值。

| 程序 | 专用操作 | 语义 |
| --- | --- | --- |
| jq | `ascii` | 把非 ASCII 字符转为 JSON 转义 |
| jq | `quote_text`、`unquote_text` | 整段文本和 JSON 字符串之间转换。编码需要同时声明 `--raw-input` 和 `--slurp` |
| Python json.tool | `unicode`、`single_line` | 保留 Unicode 字符或生成带空格的单行 JSON |

## 边界与复现

- 支持常见的 Usage、Commands、Options、Flags、Positionals、argparse 段落及部分中文标题。处理 ANSI 颜色、CRLF、花括号、竖线和部分换行枚举。自由格式文档、嵌套子命令及描述中的条件关系可能遗漏或误判。帮助文本上限 256 KiB、4096 行，单行最长 4096 个 UTF-16 代码单元。
- 帮助报告只提取语法线索与摘要。请使用不含敏感信息的本地 CLI 帮助，不要提供个人配置、凭据或请求示例。可识别的账号与网络参数会被忽略。解析器不能保证辨别所有私人内容。
- 只执行内置程序和固定参数。jq 使用固定的恒等过滤器。Python 使用隔离模式运行标准库的 json.tool，不接受用户脚本、模块名或文件参数。程序从已知安装位置选取，可能与终端 PATH 中的版本不同。程序变化后需要重新学习。信任边界和运行限制与[本地 CLI 工具包](toolpacks.md)一致。
- 输入是一段文本或单个 JSON 值。输入输出上限各为 4096 个 UTF-16 代码单元。格式化后会再次解析并比较值。数字精度、重复键和对象次序服从各解析器的实际行为。超大数字请使用字符串。
- 运行 `npm run build` 和 `node --test --test-concurrency=1 test/cli-help*.test.mjs`。本次 macOS arm64 使用 jq 1.7.1-apple、Python 3.15.2 实测，7 项 jq 与 6 项 Python 操作通过。10 项测试覆盖真实 stdio MCP 服务、跨程序传值和拒绝未授权工具。没有安装相应程序时部分实机测试跳过。

[解析器](../../src/help/parse.ts) · [绑定与试运行](../../src/help/recipes.ts) · [MCP 集成测试](../../test/cli-help-mcp.test.mjs) · [jq 官方选项](https://jqlang.org/manual/) · [Python JSON 命令行文档](https://docs.python.org/3/library/json.html)
