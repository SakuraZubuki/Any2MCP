# 通过 MCP 教会系统一项任务

`any2mcp_studio` 是一个本机 stdio MCP 服务。用户先在本机审核一组可用操作与一个输出目录。随后客户端可以提交输入和期望结果，从这些操作中学习一项新任务。生成的每个任务都有独立配置，另一位使用者无需获得整个学习目录的权限。

`a2m_compare` 与 `a2m_learn` 都接受可选参数 `maxUsesPerTool`。默认 1，最大 4。先比较再学习时，两次都要提供相同上限和来源限制。参见[重复调用与参数连接](generate.md)。

## 先跑一遍

在源码仓库根目录用 Node.js 20.19+ 运行。输出目录需是新路径。

```sh
npm ci --ignore-scripts
npm run build
node examples/studio/demo.mjs --out .any2mcp/workshop
```

打开 `.any2mcp/workshop/index.html` 查看离线回放。生成页面前，[演示程序](../../examples/studio/demo.mjs)通过官方 TypeScript SDK 建立多个独立连接，分别执行教学、重启后的复用和单项任务调用。以下文件都位于该目录内。

| 文件 | 用途 |
| --- | --- |
| `studio.json` | 启动学习服务，授权读取两个合成数据表及一个计算插件，在 `tasks` 下创建新任务 |
| `lesson.json`、`compare.json` | 客户端实际发给 `a2m_learn` 与 `a2m_compare` 的参数。重跑学习时要改用新任务名 |
| `request.json` | 适用于 `a2m_run` 的完整输入，包含任务名和本次生成的摘要 |
| `tasks/available_parts/mcp.json` | 单独启动库存工具。只暴露 `available_parts`，没有价格表权限 |
| `tasks/web_quote/mcp.json` | 单独启动报价工具。只暴露 `web_quote` |
| `evidence.json` | 实验的目录、比较统计、所选步骤、校验结果和十次独立调用记录 |

例如，启动库存配置中的 `mcpServers.any2mcp` 后，调用 `available_parts`，传入 `{"reference":"REF-13","held":"44"}`。系统查到库存 253，调用插件扣除预留量，返回 `{"item":"Tile 13","available":"209"}`。直接请求 `calculator` 会被拒绝。

这些配置引用生成时的绝对路径和具体运行时。若移动目录、换机器或重新构建，需在新环境重新生成并审核。启动两个不同的单项服务时，注意配置键 `any2mcp` 相同，应在客户端给每个实例独立命名。示例不会写入客户端设置。

## 用自己的候选目录

先安装 CLI，按[命令行工具示例](../installation.md#只开放一个命令行工具)准备 `.any2mcp/kit` 并核对 `sort_unique`。已有这份清单时可直接复用。只为已确认可信、只读、可接收全部示例和中间值的操作授权。以下配置演示仅批准一个已验证的文本操作。

```sh
CLI=./node_modules/.bin/any2mcp
"$CLI" studio-config --tools .any2mcp/kit --workspace .any2mcp/tasks \
  --only sort_unique --allow-pack sort --confirm-samples
```

`studio-config` 只打印配置。工作区必须与清单目录分开，父目录须存在。学习服务启动时会按需建立工作区。请用自己控制的私有目录。不要把学习权限交给只需执行任务的客户端。

| 固定工具 | 参数与返回 |
| --- | --- |
| `a2m_catalog` | 可选 `query`，查名称、来源类型或字段。返回授权数、当前目录摘要及匹配项。不会直接提供底层操作的调用入口 |
| `a2m_learn` | `name` 与 `examples`。仅在找到唯一最短解释且通过独立复验后保存新任务，返回 `name`、`pin`、`config`、选择依据与验证计数。`config` 相对于工作区 |
| `a2m_compare` | 教学请求加 `probes`，传入 1 到 16 个新的输入对象。多解时按最坏情况下还剩多少候选排序。推荐编号从 1 开始，不返回候选预测值 |
| `a2m_run` | `name`、任务 `pin`、`input`。重新核对所选清单和工作流，返回实际 `output` |
| `a2m_check` | `name`、任务 `pin`、`examples`。用 1 到 32 组独立样例复验，报告状态和不符字段，省略业务值 |

`a2m_learn` 和 `a2m_compare` 接受 3 至 12 组 `{"input":{...},"output":{...}}`。字段值为字符串，每组输入和输出各有 1 至 8 个字段。训练期间每列至少出现两个不同值。最后一组独立留出，输入不得重复。可选 `candidates` 能缩小搜索范围。`maxSteps` 默认为 3、上限 4，`maxCalls` 默认为 128、上限 512。样例中不给出脚本、路径、网址、授权或工具顺序。

已审阅的单位换算在 `a2m_catalog` 和分组资源中带有 `conversion`。若 `a2m_compare` 返回 `unitQuestions`，可用业务说明或实物标签确认单位方向。把确认结果加入 `a2m_learn` 或 `a2m_compare` 的 `conversions` 数组，例如 `[{"step":1,"from":"kg","to":"gram"}]`。只支持直接换算或具有 `via` 观察的连续流程。成功时，`confirmedConversions` 记录步骤和工具指纹。[完整示例](../tools/library.md)比较了两种相同倍率的换算。

如果返回 `GENERATE_AMBIGUOUS`，用同一组样例加上新的候选输入调用 `a2m_compare`。独立核实其中一条的真实结果，插在最后一组之前再学习。不要把留出行当成区分候选的依据。[三种价格](challenge.md)演示了如何用一条新记录解决歧义。若推荐为空，可提供其他有区分度的输入。试验不足或预算耗尽时不应推断已经找到唯一正确方案。

## 让客户端按需读取分组

`resources/list` 只提供已批准的分组和 `any2mcp://catalog/index`。先读索引获得目录摘要与每组数量，再用其列出的精确 URI 读取操作名称、字段和证据指纹，例如 `any2mcp://catalog/icu`。未知地址、未授权分组或清单变更都会被拒绝。资源读取不会调用插件。只支持工具的客户端可以继续用 `a2m_catalog`。

`prompts/list` 提供三份固定的中文指引。`teach_from_examples` 引导教学，`compare_routes` 帮助比较可能的解释，`verify_after_change` 帮助复验升级后的结果。`prompts/get` 不接收自定义参数，不拼接插件提示词，也不会自动发起操作。

训练记录可携带 `via`，按顺序描述相邻步骤间看到的值。末行无此字段。具体规则和两条同价路线见[运费实验](../tools/library.md)。

## 较大的本机工具包

在仓库根目录执行。依赖兼容的 `sort`，额外的办公过滤器需安装 LibreOffice，可省略 `--with-office`。[脚本](../../examples/studio/catalog.mjs)只使用[固定的测试授权](../../examples/studio/permissions.mjs)。目录里没有通过检查的操作不会进入选择过程。

```sh
node examples/studio/catalog.mjs --with-office --out .any2mcp/commands
```

本机实测有 42 项固定命令操作、13 项从帮助学习的操作、4 项文档转换和 4 项办公过滤器。`a2m_learn` 只收到三组去重样例及单步限制，试了 98 个方案、调用 162 次，选定 `sort_unique`。生成的 `tasks/distinct_records/mcp.json` 仅持有 `--only sort_unique --allow-pack sort`。独立客户端对 20 组新文本逐项比对。`catalog.json`、`decision.json`、`results.json` 分别记录可用操作、选择结果和调用输出。数量随环境改变，详见[工具包](../tools/kit.md)。

## 授权与失败处理

- 目录上限为 256 项。服务按启动时审核的清单固定版本，每次调用重新检查目录和工作区。写入、已组合的团队及工作流不能作为搜索来源。学习会创建新的本机目录，工具注解将其标明为写操作。
- 生成的任务保留所选声明、参数引用、验证报告及独立配置。任务样例本身不写入生成包。来源文件、契约、绝对路径和受审枚举仍可能包含业务信息。演示程序会单独保存自己的合成请求和结果。
- 同一进程只处理一个进行中的请求，繁忙时返回 `STUDIO_BUSY`。每进程最多成功创建 16 项。输出目录已存在时停止。大目录会多次真实调用工具，SDK 客户端需要按实际耗时设置超时。超时后先检查输出目录。
- 调用时区分目录版本和任务版本。只使用学习结果返回的任务 `pin`。运行与复验从已核对的清单重建服务，不执行工作区 `mcp.json` 或报告里的任意命令。版本变化时请重新审核，不要仅替换摘要。
- [MCP 工具协议](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)提供枚举和调用。这里保持学习工具列表固定，新增任务通过独立配置或 `a2m_run` 访问。项目验证使用锁文件指定的 SDK。只读提示不能证明外部程序或服务没有副作用。本功能适用于可信本机软件和非敏感输入。

实现见[服务](../../src/studio/index.ts)、[工作区](../../src/studio/workspace.ts)与[回归测试](../../test/studio.test.mjs)。
