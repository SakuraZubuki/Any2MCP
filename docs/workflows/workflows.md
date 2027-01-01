# 多工具工作流

一个 JSON 文件可以描述多个已授权工具如何传递值。先用 `plan` 核对输入来源、依赖和写入位置，再用 `run` 执行。两条命令都启动本地 stdio MCP 客户端。计划阶段只查询工具目录，不调用业务工具。

## 先试一个只读分支

在安装了 sort 和 wc 的机器上执行。用空目录保存清单，重复运行时可沿用已经发现的工具。

```sh
npm run build
node dist/cli.js learn-packs --tools .any2mcp/review
node dist/cli.js plan examples/workflows/line-review.json --tools .any2mcp/review --allow-pack sort --allow-pack wc
node dist/cli.js run examples/workflows/line-review.json '{"text":"z\na\nz\n"}' --tools .any2mcp/review --allow-pack sort --allow-pack wc
```

[只读分支](../../examples/workflows/line-review.json)先去重并排序，再将同一份结果分别交给两个计数工具。预期输出 `{"uniqueLines":"2","utf8Bytes":"4"}`。这两项计数来自外部程序，类型均为字符串。最终输出不含原文。

## 用实验应用验证

在仓库根目录运行 `node examples/lab.mjs`，保持终端开启。在第二个终端按提示执行 `import` 和 `teach`，用实验数据提交一次。把打印的工具目录、标题服务地址、笔记服务地址分别设为 `TOOLS`、`TITLES`、`NOTES`，使用完整的本地地址和实际端口，末尾不带斜杠。

```sh
node dist/cli.js plan examples/workflows/note.json \
  --tools "$TOOLS" --allow-origin "$TITLES" --allow-origin "$NOTES" --allow-write save_note

node dist/cli.js run examples/workflows/note.json '{"topic":"协作"}' \
  --tools "$TOOLS" --allow-origin "$TITLES" --allow-origin "$NOTES" --allow-write save_note
```

执行后在笔记页刷新，应新增一条 `Reading · 协作`。只有 `run` 会新增记录。同一命令重复运行可能再次写入。

若已安装 Pandoc，可在同一目录学习其文本格式，然后串起本机程序、HTTP 服务与网页操作。已学习时跳过第一行。

```sh
node dist/cli.js learn-pandoc --tools "$TOOLS"
node dist/cli.js run examples/workflows/reading-list.json '{"markdown":"# **Systems**"}' \
  --tools "$TOOLS" --allow-pandoc --allow-origin "$TITLES" --allow-origin "$NOTES" --allow-write save_note
```

[三步示例](../../examples/workflows/reading-list.json)首先将 Markdown 转为纯文本，再调用标题服务，最后保存到网页。预期返回 `{"confirmed":"Reading · Systems"}`。若纯文本超过标题服务的 64 字符上限，程序会在调用标题服务前报错。

## 声明格式

[两步示例](../../examples/workflows/note.json)只需要两个不同应用的工具。

```json
{
  "version": 1,
  "inputs": { "topic": { "type": "string", "minLength": 1, "maxLength": 64 } },
  "steps": [
    { "id": "title", "tool": "make_title", "args": { "topic": "input.topic" } },
    { "id": "save", "tool": "save_note", "args": { "title": "title.title" }, "write": true }
  ],
  "outputs": { "confirmed": "save.confirmed" }
}
```

- `inputs` 中每个字段都必须在运行时提供。多余或未使用的字段会被拒绝。工具名、步骤、字段名沿用项目标识符规则。步骤名不能是 `input`。
- `args` 的键为目标工具参数名，引用值采用 `input.字段` 或 `步骤名.字段`。后者必须引用已声明的必返字段。禁止插值、执行脚本、隐式类型转换和嵌套路径。
- 只读步骤还可以将参数固定为工具输入 Schema 已声明的字符串枚举值，例如 `"column": {"constant": "2"}`。只允许长度不超过 64 的字母、数字、下划线与连字符组合。写入参数和非枚举参数不允许使用常量。`plan` 只显示该字段使用了常量，原值保留在工作流中。参见[从样例合成](synthesis.md)。
- 多个参数可引用不同步骤，多个步骤也可复用同一输出。执行器按依赖顺序逐个调用，共享上游只执行一次。读取步骤可以乱序声明，环、孤立步骤和未知字段都会在调用前遭拒。最多 64 步，每个对象最多 64 个字段。
- `outputs` 仅返回显式指定的工具结果字段。工作流不会输出完整的中间对象。避免把敏感值写进命令行、标识符或可见结果中。
- 目前支持平铺的 string、integer、number、boolean，检查枚举、字符串长度及数值范围。允许 integer 流入 number。工作流先检查同一来源与所有下游约束的交集，实际值产生后立即复查。两个范围有交集并不保证每个值都能通过。拒绝无法解释的 JSON Schema 关键字。

## 写入和失败

仅使用已审查的本地工具。每个工具都必须明确声明读写属性，这些属性的可信度依赖服务端。默认只读。允许最多一次写入，必须在声明末尾通过 `write: true` 明示，且实际服务已用 `--allow-write` 授权。写入结果必须选入最终输出，不能继续供其他步骤使用。每次运行重新规划，执行中复核将调用的工具是否变化。目录校验与后续调用之间没有事务锁。

| 现象 | 下一步 |
| --- | --- |
| TOOL_NOT_AUTHORIZED_OR_MISSING / INVALID_WRITE_POLICY | 对照服务列举的工具，核查来源、工具名和授权范围 |
| INCOMPATIBLE_FIELDS / INCOMPATIBLE_VALUE | 检查引用两端的数据类型和约束，缩短输入或更换兼容字段 |
| CATALOG_CHANGED | 核查发生变化的契约或授权，重新运行计划 |
| READ_FAILED | 已停止后续步骤，检查出错的读取工具或其输出 |
| OUTCOME_UNKNOWN | 写入调用未收到可核验的成功结果，先到目标应用确认状态，避免重复操作 |

执行器不会自动重试或回滚。每项工作流只使用一个 MCP 连接。分支以确定顺序运行，尚不并发。可查看[完整测试](../../test/workflow-graph.test.mjs)中的共享上游、分支合并、授权撤销、异常输出和跨应用读回场景。

## 把流程作为独立 MCP 工具交付

在调用 `serve`、`config`、`list` 或 `call` 时附带 `--workflow 文件`。进程会在内部连接基础工具，根据已授权目录校验工作流，并从输入与输出引用生成单独的 MCP 工具契约。对外只列出指定流程，隐藏组成它们的基础操作。文件名去掉 .json 后将连字符改为下划线。同名冲突或缺失授权会导致启动失败。

```sh
node dist/cli.js call line_review '{"text":"z\na\nz\n"}' --tools .any2mcp/review --allow-pack sort --allow-pack wc --workflow examples/workflows/line-review.json
node dist/cli.js config --tools .any2mcp/review --allow-pack sort --allow-pack wc --workflow examples/workflows/line-review.json
```

可多次指定 `--workflow`。工作流文件和授权的工具清单都必须是已审阅的本地文件。配置引用绝对路径，每次启动会重新读取并校验它们，不会把应用程序或环境一起复制。请将工作流放在工具清单目录之外。

[日程工作流](../../examples/workflows/schedule-session.json) 展示分支与汇合。Pandoc 产生标题，wc 返回词数，tr 整理主讲人名字，末步用这两个处理后的字段与用户提供的分类提交日程。执行 `node examples/showcase.mjs` 可以端到端复现。
