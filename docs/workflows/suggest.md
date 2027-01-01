# 从任务目标生成工作流

`suggest` 根据已授权的 MCP 工具目录反向寻找依赖。你提供末端工具和输入字段，程序负责确定中间步骤、传参关系、可接受的输入范围和最终返回字段。生成阶段只读取工具目录。如果没有唯一的最佳候选，命令会报错并给出线索。

## 从主题到笔记

[笔记请求](../../examples/suggestions/note.json) 只有三个字段，没有步骤列表或参数映射。

```json
{
  "target": "save_note",
  "allowWrite": true,
  "inputs": { "topic": "string" }
}
```

按[工作流实验说明](workflows.md)启动笔记实验、导入标题服务并示范保存操作。在仓库根目录使用那次实验对应的 `TOOLS`、`TITLES` 和 `NOTES`。工作流文件保存在工具清单目录之外。

```sh
node dist/cli.js suggest examples/suggestions/note.json --out .any2mcp/note.json \
  --tools "$TOOLS" --allow-origin "$TITLES" --allow-origin "$NOTES" --allow-write save_note
```

`save_note` 需要 `title`。输入只有 `topic`，而 `make_title` 可以接收 `topic` 并返回 `title`。这两条同名字段连接构成候选。程序从工具契约推断 `topic` 的长度为 1 到 64，并用 `planWorkflow` 复核生成物。核对文件后可将它作为普通[工作流](workflows.md)执行或封装为单个 MCP 工具。下面的 `run` 会实际新增一条笔记。

```sh
node dist/cli.js run .any2mcp/note.json '{"topic":"知识检索"}' \
  --tools "$TOOLS" --allow-origin "$TITLES" --allow-origin "$NOTES" --allow-write save_note
```

`allowWrite` 只表达允许候选包含一次末尾写入的意图，无法向服务申请权限。生成和执行时都必须已授权对应的写入工具。始终在可信的本地服务上复核目标，避免把写入动作交给不可信的工具描述。

## 从多个输出字段中选择一列

在仓库根目录运行 `npm run build && node examples/library.mjs` 复现[馆藏查询与笔记保存](../web/table.md#试用中文馆藏目录)。[图书保存请求](../../examples/suggestions/book.json)用 `code` 查书，只把书名所在的 `find_book.column_2` 传给 `save_note.title`。

```json
{
  "target": "save_note",
  "allowWrite": true,
  "inputs": { "code": "string", "requestId": "string" },
  "via": [{ "tool": "find_book", "from": "code", "output": "column_2", "as": "title" }]
}
```

`output` 必须配合 `as`，并且只能选择工具确实声明为必返的字段。`requestId` 来自[请求日志](../maintenance/journal.md)选项，由调用方生成并原样传递给最后一步。选择列时请根据 `learn-table` 输出的映射确认列名。若表头改变，应重新学习并审核映射。

## 描述必要的中间动作

原文行数与去重行数可以由同一个 `wc_lines` 工具给出，关键在于输入文本如何准备。在[去重行数请求](../../examples/suggestions/unique-lines.json)中，`via` 指定了必经的排序去重操作。命令会在工具名中匹配 `sort` 和 `unique` 两个词，自动连接 `sort_unique.text` 到 `wc_lines.text`。在有 sort 和 wc 的机器上可直接运行下列命令。目录里已有清单时跳过学习步骤。

```sh
npm run build
node dist/cli.js learn-packs --tools .any2mcp/review
node dist/cli.js suggest examples/suggestions/unique-lines.json --out .any2mcp/count.json \
  --tools .any2mcp/review --allow-pack sort --allow-pack wc
node dist/cli.js run .any2mcp/count.json '{"text":"z\na\nz\n"}' \
  --tools .any2mcp/review --allow-pack sort --allow-pack wc
```

结果是 `{"text":"2"}`。原始输入有三行，去重后只剩两行。

核对生成文件后，可以只公开这个组合动作。下面的命令会启动一个仅列出 `count` 的本地 MCP 进程，直接请求底层工具会被拒绝。

```sh
node dist/cli.js call count '{"text":"z\na\nz\n"}' --workflow .any2mcp/count.json \
  --tools .any2mcp/review --allow-pack sort --allow-pack wc
```

## 合并来自不同应用的字段

[日程请求](../../examples/suggestions/schedule.json)指定两个处理意图，输入名和目标名不同时可以用 `from` 和 `as` 消除歧义。

| 需求 | 生成的连接 |
| --- | --- |
| 把 Markdown 变成日程标题 | `markdown → pandoc_gfm_to_plain → title` |
| 压缩讲者姓名中的多余空格 | `speaker → tr_squeeze_blanks → owner` |
| 使用原始分组 | `track → track`，自动继承网页下拉框的枚举值 |

启动 `node examples/planner.mjs`，执行它打印的示范命令。将该次工具目录设为 `TOOLS`，将网页地址设为 `PLANNER`。本机需有 Pandoc 和 tr。

```sh
node dist/cli.js learn-pandoc --tools "$TOOLS"
node dist/cli.js learn-packs --tools "$TOOLS"
node dist/cli.js suggest examples/suggestions/schedule.json --out .any2mcp/schedule.json \
  --tools "$TOOLS" --allow-pandoc --allow-pack tr --allow-origin "$PLANNER" --allow-write schedule
```

在这个例子里，生成文件只暴露 `schedule` 的必返字段。要额外返回中间计数等派生结果，可以继续编辑生成文件并使用 `plan` 复核。

## 匹配与边界

- `inputs` 是字段类型清单，不传真实业务数据。支持 `string`、`boolean`、`integer`、`number` 简写和工作流支持的标量 schema。每个输入都要被用到。宽泛声明会收窄到直接使用它的工具契约的交集。中间结果的实际值在执行时复查。
- `via` 是必经工具集合，顺序由依赖决定。每项可以是工具名、`{"tool":"工具名"}` 或 `{"intent":"英文关键词"}`。关键词只匹配标识符里的完整词，支持下划线和驼峰切分。不会向外部服务发送内容，也不依赖模型理解自然语言。可选 `from` 指定单个必填参数工具的工作流输入名，`as` 指定下游参数名，多个必返字段时同时通过 `output` 选定上游字段。
- 非必经工具通常需要输出字段和下游参数同名。程序不会因为大量无关工具都返回 `text` 就自动串联它们。对 `text` 等通用输出，生产者名称中的专用词可供匹配，例如 `lookup_title` 对应 `title`。
- 每引入一个上游应用动作，代价增加 1。同名或显式连接代价为 0，工具名词匹配代价为 2。用户已要求某个工具但缺少更强证据时，允许基于兼容类型连接，代价为 20。总代价越低越优，多个最佳方案同分时返回 `AMBIGUOUS_WORKFLOW` 和部分差异。操作词命中多个工具时返回 `AMBIGUOUS_INTENT`。可以用精确工具名或 `from`、`as` 细化请求。
- `maxSteps` 含末端工具，默认 5，范围 1 至 8。每个工具最多使用一次，不同分支可以复用同一个结果。只自动连接必填参数和必返字段，每个工具两端各限 16 个此类字段。最多处理 512 个工具、4096 个搜索状态和 150000 次连接尝试。达到搜索上限时拒绝给出可能有歧义的局部最优解。可缩小授权目录、明确必经工具或手写工作流。
- 测试见 [workflow-suggest.test.mjs](../../test/workflow-suggest.test.mjs)，包括真实 MCP 读写隔离、约束不匹配、共享上游、分支汇合、候选同分和独立读回。
