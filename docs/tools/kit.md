# 批量发现与选择工具

`learn-kit` 用固定候选清单检查本机工具，读取已支持程序的帮助与格式列表，执行内置样例，将通过验证的能力写入一个新目录。运行前请确认本机工具来源可信，尤其是 PATH 中的 Pandoc。这个命令会运行本机程序，无需登录、浏览器或模型服务。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js learn-kit --out .any2mcp/kit
node dist/cli.js catalog --tools .any2mcp/kit
node dist/cli.js catalog 'sort read' --tools .any2mcp/kit
```

输出目录必须是新路径。若部分程序缺失或校验未通过，只保留通过的工具。所有候选都不可用时命令失败。报告中的 `authorization` 为 `none`，生成阶段不会写入任何 MCP 客户端配置。

| 发现路径 | 本机实测 | 运行授权 |
| --- | --- | --- |
| [固定工具包](toolpacks.md) | 20 个程序，42 项 | `--allow-pack sort` 等 |
| [帮助文本与样例](help.md) | jq 7 项，Python json.tool 6 项 | `--allow-help jq` 或 `--allow-help python_json` |
| [Pandoc](../../src/pandoc.ts) | 4 项文档转纯文本 | `--allow-pandoc` |
| [可选 LibreOffice](../files/office.md) | Writer 与 Calc 共 4 项 | `--allow-office` |

在 macOS 上默认得到 59 份清单，涉及 22 个不同程序。添加 `--with-office` 后验证了 23 个程序的 63 个操作条目。jq 同时参加两条发现路径，压缩和排序等功能有重叠。前缀 `help_` 代表有帮助文本行号和摘要的路径，便于比较学习结果。用同一个 MCP 进程换输入调用全部工具的测试见 [kit.test.mjs](../../test/kit.test.mjs)。

另外可用 `--with-icu` 和 `--with-lsp` 接入 [ICU 转换](icu.md)和[编辑器语言服务](../desktop/lsp.md)。本机与 `--with-office` 一起运行共 117 项，含语义重叠的操作。若要加入审核后的插件和数据表，并根据整份目录生成业务任务，参见[120 项目录](library.md)。

安装包中的 `export-profiles` 命令支持从已经授权的清单直接导出单项配置，覆盖下方基础示例以外的提供方。每项都以单独客户端核对清单后再发布。

## 为每个工具导出独立配置

[本地导出器](../../examples/profiles/export.mjs)会在临时目录运行 `learn-kit`，用非敏感的合成样本核验已安装的程序。它按操作建立独立的 `--only`、来源授权和 `--pin`。每份配置的临时版本都通过独立 stdio 客户端核对，只允许列出该项工具。完成全部检查后，将最终路径、工具清单和索引一起发布至新目录。依赖 Node、npm 和通过探针的受信任程序。

```sh
npm run profiles -- --out .any2mcp/profiles
```

若已准备好 LibreOffice 环境，可以另试 `npm run profiles -- --with-office --out .any2mcp/profiles-office`。本机共得到 63 份独立配置。程序安装情况不同会影响数量。目录已存在时停止。

- `index.html` 为可离线检索的中文目录，例子包括“简繁”、“字节”和“TSV”。展开条目查看输入输出及固定摘要。
- `index.json` 供程序读取，每项的 `file` 指向独立的 MCP 客户端配置。`profiles/` 内每个 JSON 都有一个 `mcpServers` 条目。
- `tools/` 为本次学习到的完整清单。启动配置使用绝对路径和已固定的单项授权，运行期间需要保留目录和对应的 CLI 程序。不要公开本机配置，也不要把所有配置自动加入客户端。

本功能由仓库的示例程序提供。独立 npm 安装包具备同样的基础运行时，可用 `learn-kit` 和 `config` 单独选择启动范围。

## 只开放一个工具

`catalog` 离线读取工具清单。多个搜索词以空白分隔，忽略大小写，每个词都要出现在工具名、来源、类型、读写属性或字段名中。每条结果的 `args` 列出单独授权该操作所需的命令行参数。应自行核实目标和读写标记，不应直接运行未经检查的第三方清单。

如果 `sort_unique` 可用，可以按下列方式枚举、调用和生成配置。

```sh
node dist/cli.js list --tools .any2mcp/kit --allow-pack sort --only sort_unique
node dist/cli.js call sort_unique '{"text":"z\na\nz\n"}' --tools .any2mcp/kit --allow-pack sort --only sort_unique
node dist/cli.js config --tools .any2mcp/kit --allow-pack sort --only sort_unique
```

`--only` 可以重复传入。每个名字必须对应已授权的清单。单独指定名字不会授予任何权限。使用 `--workflow` 时，限制作用于流程依赖的底层工具，外部客户端只会看见指定流程。详见[工作流建议](../workflows/suggest.md)。

## 用样例验证实际行为

在本机有 sort 和 wc 时可执行以下命令。它通过独立 MCP 进程检查去重、行数和字节数。失败时命令将以非零状态退出。[回归检查](../maintenance/verification.md)会先检查整批工具权限和参数，再实际读取数据。

```sh
node dist/cli.js verify examples/verification/local-tools.json --tools .any2mcp/kit --allow-pack sort --allow-pack wc
```

## 扩展目录

在同一目录添加明确选择的网页示范、OpenAPI 文档或桌面能力时，可使用各命令的 `--tools .any2mcp/kit`。目录中的文件名必须与工具名一致。帮助文本、工作流、版本报告和客户端配置应另存，避免被当作工具读取。

更新时请生成完整候选目录，按[维护流程](../maintenance/maintenance.md)检查新增、删除、参数与来源变化。发布新的清单目录后，还需独立复测软件行为。
