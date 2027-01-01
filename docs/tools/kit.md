# 批量发现与选择工具

`learn-kit` 用固定候选清单检查本机工具，读取已支持程序的帮助与格式列表，执行内置样例，将通过验证的能力写入一个新目录。运行前请确认本机工具来源可信，尤其是 PATH 中的 Pandoc。这个命令会运行本机程序，无需登录、浏览器或模型服务。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js learn-kit --out .any2mcp/catalog-kit
node dist/cli.js catalog --tools .any2mcp/catalog-kit
node dist/cli.js catalog 'sort read' --tools .any2mcp/catalog-kit
```

输出目录必须是新路径。若部分程序缺失或校验未通过，只保留通过的工具。所有候选都不可用时命令失败。报告中的 `authorization` 为 `none`，生成阶段不会写入任何 MCP 客户端配置。

## 发现选项与运行授权

| 来源 | `learn-kit` 选项 | macOS 实测 | 运行授权 |
| --- | --- | --- | --- |
| [固定工具包](toolpacks.md) | 默认 | 20 个程序，42 项 | `--allow-pack sort` 等 |
| [帮助文本与样例](help.md) | 默认 | jq 7 项，Python json.tool 6 项 | `--allow-help jq` 或 `--allow-help python_json` |
| [Pandoc](../../src/pandoc.ts) | 默认 | 4 项文档转纯文本 | `--allow-pandoc` |
| [LibreOffice](../files/office.md) | `--with-office` | Writer 与 Calc 共 4 项 | `--allow-office` |
| [ICU 转换](icu.md) | `--with-icu` | 列出 758 个标识符，验证 45 项 | `--allow-icu` |
| [VS Code 1.151.0 语言服务](../desktop/lsp.md) | `--with-lsp` | 格式化、文档符号、折叠范围共 9 项 | 按语言重复传 `--allow-lsp json`、`--allow-lsp css`、`--allow-lsp html` |
| [Calc 固定运算](../files/calc.md) | `--with-calc` | 16 项 | `--allow-calc` |
| [Darwin units 换算](units.md) | `--with-units` | 32 项 | `--allow-units` |

本机默认得到 59 份清单（22 个程序），加 `--with-office` 得 63 份（23 个程序），再加 `--with-icu --with-lsp` 得 117 份。数量随安装和版本变化。按清单计数会包含相似操作，例如 jq 的压缩和排序。带 `help_` 前缀的清单另有帮助文本行号和摘要。见[同进程换输入测试](../../test/kit.test.mjs)和[加入 CSV 与插件的 120 项目录](library.md#120-项操作从何而来)。

## 为每个工具导出独立配置

已有授权清单时，可用安装包的 [`export-profiles`](library.md#只导出已有清单) 按项导出。要从头发现并导出，用仓库的[示例程序](../../examples/profiles/export.mjs)。它在临时目录运行 `learn-kit`，为每项固定 `--only`、来源授权和 `--pin`，逐份用独立 stdio 客户端验证只列出该工具。全部通过后一起发布。

```sh
node examples/profiles/export.mjs --out .any2mcp/profiles
```

若已准备好 LibreOffice 环境，可以另试 `node examples/profiles/export.mjs --with-office --out .any2mcp/profiles-office`。本机共得到 63 份独立配置。程序安装情况不同会影响数量。目录已存在时停止。

- `index.html` 为可离线检索的中文目录，例子包括“简繁”、“字节”和“TSV”。展开条目查看输入输出及固定摘要。
- `index.json` 供程序读取，每项的 `file` 指向独立的 MCP 客户端配置。`profiles/` 内每个 JSON 都有一个 `mcpServers` 条目。
- `tools/` 为本次学习到的完整清单。启动配置使用绝对路径和已固定的单项授权，运行期间需要保留目录和对应的 CLI 程序。不要公开本机配置，也不要把所有配置自动加入客户端。

## 只开放一个工具

`catalog` 离线读取工具清单。多个搜索词以空白分隔，忽略大小写，每个词都要出现在工具名、来源、类型、读写属性或字段名中。每条结果的 `args` 列出单独授权该操作所需的命令行参数。应自行核实目标和读写标记，不应直接运行未经检查的第三方清单。

如果 `sort_unique` 可用，可以按下列方式枚举、调用和生成配置。

```sh
node dist/cli.js list --tools .any2mcp/catalog-kit --allow-pack sort --only sort_unique
node dist/cli.js call sort_unique '{"text":"z\na\nz\n"}' --tools .any2mcp/catalog-kit --allow-pack sort --only sort_unique
node dist/cli.js config --tools .any2mcp/catalog-kit --allow-pack sort --only sort_unique
```

`--only` 可以重复传入。每个名字必须对应已授权的清单。单独指定名字不会授予任何权限。使用 `--workflow` 时，限制作用于流程依赖的底层工具，外部客户端只会看见指定流程。详见[工作流建议](../workflows/suggest.md)。

## 用样例验证实际行为

在本机有 sort 和 wc 时可执行以下命令。它通过独立 MCP 进程检查去重、行数和字节数。失败时命令将以非零状态退出。[回归检查](../maintenance/verification.md)会先检查整批工具权限和参数，再实际读取数据。

```sh
node dist/cli.js verify examples/verification/local-tools.json --tools .any2mcp/catalog-kit --allow-pack sort --allow-pack wc
```

## 扩展目录

在同一目录添加明确选择的网页示范、OpenAPI 文档或桌面能力时，可使用各命令的 `--tools .any2mcp/catalog-kit`。目录中的文件名必须与工具名一致。帮助文本、工作流、版本报告和客户端配置应另存，避免被当作工具读取。

更新时请生成完整候选目录，按[维护流程](../maintenance/maintenance.md)检查新增、删除、参数与来源变化。发布新的清单目录后，还需独立复测软件行为。
