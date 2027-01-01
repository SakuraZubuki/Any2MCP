# 从示例学习跨工具流程

给出几组任务级的输入和期望输出，指明可供尝试的工具。`generate` 通过真实 MCP 调用找出匹配样例的最短流程，为每个来源分配角色，验证后生成客户端配置。示例可以只描述结果，也可以标记示范过程中观察到的交接值。工具顺序、参数名、固定列号、哪些结果需要交给下一步，都可以从样例推断。

可用[逐参数绑定](generate-bindings.md)限制每个形参及公开结果的来源。若只知道获准的候选软件，可先用[独立的字段规则](flow-policy.md)从原始来源中学习。

## 用示范排除不可能的输出

如果有明确的交接记录 `via`，某一步的结果必须能表示观察到的值，最后一步也必须至少能提供一项公开结果。比如布尔函数只能交出 `true` 或 `false`，无法交出货号。搜索报告的 `prunedByOutput` 统计因此跳过的操作次数，可能在不同步骤重复统计同一操作。

[输出检查](../../src/generate/domains.ts)只使用执行器保证的条件，包括 JavaScript 的基本类型和部分本机文本命令的数字或换行约束。没有已知条件就保留候选。没有观察到的中间值和留出验收数据不会用于这项筛选。通过筛选的候选仍要真实调用，`maxCalls` 的上限仍为 512。

## 用一份示范还是分别提供样例

如果原始来源和先后关系都尚未整理，已有几条业务输入和答案，可先试 [`discover`](discover.md)。它直接在已批准的来源间寻找连接。[多字段任务](graph-discovery.md)可以推断两个工具如何汇合，或一次读取如何提供多个参数。这里的 `generate --discover` 用于已有能力目录。

若掌握各软件的先后关系和交接值，用 [`learn`](lesson.md) 从同一组示范自动派生各阶段样例。若各步已有独立示范，按[任务文件](#任务文件)中的来源表填写 `sources`。

## 不指定工具名时怎样搜索

若愿意让整个已授权只读目录接收这些非敏感样例，将 `sources` 设为字符串 `"granted"`。命令行还需独立提供 `--discover` 和 `--confirm-samples`。未授权工具不会进入候选，目录大于 256 项时需通过授权范围或 `--only` 缩小。`pool` 记录参与搜索的候选名称，`selected` 只含最终使用的工具。调用上限或候选枚举上限耗尽时会停止，不会把尚未完成排除的方案宣布为唯一解。

```sh
npm run build
node dist/cli.js learn-packs --tools .any2mcp/auto-kit
node dist/cli.js generate examples/generate/discover.json --tools .any2mcp/auto-kit \
  --allow-pack cut --allow-pack sort --allow-pack wc --discover --confirm-samples \
  --out .any2mcp/automatic
```

[任务文件](../../examples/generate/discover.json)只有目标名称、样例、目录搜索模式和搜索上限。本机三个获准程序提供了 10 个候选。系统选出第二列和数值排序，导出的组合工具仅保留 `cut` 和 `sort`。输出都由真实工具计算，候选可能收到尝试中产生的多种中间值。

`node examples/benchmark-discover.mjs` 在临时目录组装当前可用的工具。若已安装可信的 LibreOffice，可加 `--with-office`，同时试验办公转换工具。本机 63 项候选参与了[单步选择](../../examples/generate/distinct.json)。[基准脚本](../../examples/benchmark-discover.mjs)核对发布权限，只公开 `distinct_records`，再与独立计算的 UTF-8 字节排序结果比较 20 组新输入。多步组合需要更多尝试，不能据此推断任意深度的搜索都能在相同预算内完成。

## 调用之前怎样排除不可能的参数

搜索先根据 MCP 字段类型、长度、枚举和允许的数据来源生成连接。部分提供方在实际执行时有更严格的规则。搜索器复用[执行器自身的输入检查](../../src/generate/domains.ts)，覆盖 Darwin units 正十进制数、WebAssembly 有符号 32 位整数、计算页文本与 OpenRPC 参数。检查全部训练行，只要其中一行必定被拒绝，就不会把这一组参数交给工具。

- `search.poolSize` 表示参与搜索的获准操作数。`prunedByInput` 按尝试的参数连接计数。同一工具在不同步骤、不同参数来源下可能多次被排除。
- `proposals` 仍包含这些尝试。`calls` 只计算真实调用，缓存命中另计。没有提高调用或组合上限。
- 未识别的提供方仍走 MCP 字段检查和执行路径。不会按工具名称、说明文字或当前任务给操作打分。通过预检查的候选仍需实际执行、检查中间值和输出。最后一条验收样例不参与选择。
- 提议的区分样例如果超出任一候选的输入范围，会报告 `unavailable`。这个结果不能用来淘汰候选。

[完整实验](../tools/library.md)同时核对所有操作中的唯一结果与无法区分的同倍率换算。

## 来自网页、CSV 和编辑器的装箱单

具备可用的系统 Vim 和浏览器时运行 `node examples/dispatch.mjs`。[演示](../../examples/dispatch.mjs)先用 `learn-site` 在本机出库页识别订单号，再用 `learn-dataset` 从 CSV 推断唯一键，用 `learn-vim` 从独立示例学到文本排序和去重。最后只给出订单号与期望的装箱单，允许在这三种能力中搜索。

```text
reference ──► 网站的订单号查询 ──► bay ──► dock
                      └──► lot ──► CSV 按批次查物料 ──► Vim 排序去重 ──► checklist
```

工具名称、步骤顺序、输入字段和中间列在任务中都没有指定。发布为 `packing_slip` 后按三个角色运行。独立复验后再核对十个新订单，最后改变 CSV 文件内容，验证同一会话中的后续请求会失败。站点和订单均为合成测试数据。

## 一次生成两项业务能力

在仓库根目录运行。系统中的 `cut`、`sort` 和 `wc` 须通过本项目的样本测试。工具目录 `.any2mcp/programs` 和发布目录 `.any2mcp/two` 请使用新目录。

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js learn-packs --tools .any2mcp/programs
node dist/cli.js generate examples/generate/scores.json examples/generate/review.json \
  --tools .any2mcp/programs --allow-pack cut --allow-pack sort --allow-pack wc \
  --confirm-samples --out .any2mcp/two
```

| 任务文件 | 样例需要的结果 | 学到的步骤 |
| --- | --- | --- |
| [scores.json](../../examples/generate/scores.json) | 从多列表格取得按数值升序排列的成绩 | 取第二列，交给数值排序。初选的 `wc_lines` 对结果无贡献，发布时去掉它及相关授权 |
| [review.json](../../examples/generate/review.json) | 返回去重排序后的清单、条目数和 UTF-8 字节数 | 排序去重一次，结果交给计数和字节统计两个分支，同时原样输出 |

审阅生成结果后，单独保存顶层 `pin`，供[整包复验](portfolio.md#仅用三个命令行程序复现)和[试用窗口](../desktop/trial.md)使用。`.any2mcp/two/mcp.json` 提供两个独立的 stdio MCP 服务，每个只公开一项业务工具。将审核过的条目添加到支持 `mcpServers` 的本地客户端，客户端按需启动。`rank_scores` 的参数是 `{"records":"A\t11\nB\t2"}`，输出是 `{"ascending":"2\n11\n"}`。`review_list` 接收 `{"items":"黄\n红\n黄"}`，输出包含 `"entries":"2"` 和 `"bytes":"8"`。

也可直接调用并复验 `review_list`。这里只用该任务的摘要，从刚审阅的子目录报告读取。

```sh
DIR=.any2mcp/two/review_list
TASK_PIN=$(node -p "require('./$DIR/report.json').pin")
node dist/cli.js call review_list '{"items":"黄\n红\n黄"}' \
  --team "$DIR/review_list.json" --tools "$DIR/tools" --pin "$TASK_PIN" --allow-pack sort --allow-pack wc
node dist/cli.js verify examples/generate/review.json --project \
  --team "$DIR/review_list.json" --tools "$DIR/tools" --pin "$TASK_PIN" --allow-pack sort --allow-pack wc
```

只给一个项目文件时，任务直接位于输出目录。一次提供 2 至 16 份文件时，每项位于独立的同名子目录，另有分服务配置 `mcp.json`、统一入口 `gateway.json` 及包含整包摘要和任务依赖的 `report.json`。相同的内嵌 JSON 或网页控件示范可在同批次复用学习结果。见[统一入口与整包复验](portfolio.md)。先检查全批授权，再逐项推断和复验。任意一项失败都不会发布目标目录。已执行过的只读测试请求无法撤回。

## 直接从两种软件学习

运行 `node examples/generate.mjs`。这次没有预先安装的工具目录。[演示脚本](../../examples/generate.mjs)启动本机 JSON Server 和一个经审核的[纯计算页](../../examples/widget/inventory.html)。源级示例各自演示怎样查表和计算，任务示例只提供货位、预留量、期望商品及余额。

```text
input.shelf ───► lookup.aisle
                 lookup.quantity ──► desk.stock
input.reserved ────────────────────► desk.held
                 lookup.label ─────► item
                                     desk.result ──► balance
```

上图是系统从样例找到的结果。即使 `desk` 在候选列表排第一，实际也要先查 `lookup`。新会话复验三组数据，随后用十个不同货位独立核算，再用原始项目文件复验一次。最后更改网页文档，确认旧调用失败。演示完成后清除示例服务和临时配置，避免留下指向临时端口的工具。

## 任务文件

可以从 [review.json](../../examples/generate/review.json) 改起。版本为 `1`，使用 ASCII 标识符。`name` 是最终可调用的工具名，须与底层名称区分。`examples` 提供 3 到 12 组 `input`、`output`，各含 1 至 8 个字符串字段。每行的字段集合必须一致，输入不可重复。除最后一行外，每个输入与输出列至少出现两种值。请保留不同的末行测试泛化。

显式列表模式下，`sources` 接受 1 至 8 个候选。各项都要给出 `kind` 与 `name`，可选择 `from` 限制该项接收的数据字段。示例 `"from":["input.reserved","lookup.quantity"]` 允许使用这两列，仍须推断各自对应哪个参数。空数组只允许无参数或已声明枚举常量。省略时，搜索可以尝试所有输入及中间字段。样例和中间结果必须能安全地发给每个获准候选。

`filter`、`editor` 和 `vim` 的 `examples` 中，每组 `input` 和 `output` 都是完整的文本字符串。

| kind | 附加字段 | 运行 `generate` 时的授权 |
| --- | --- | --- |
| `catalog` | 无。按 `name` 从 `--tools` 目录选取已有只读操作 | 按提供方传入 `--allow-*`，仅用于搜索也要授权 |
| `dataset` | [文件查询示范](../files/dataset-examples.md) `examples`。批准多个文件时用 `snapshot` 指定内容摘要 | `--allow-dataset 文件` |
| `filter` | [文本示范](../tools/filter.md) `examples`。批准多个配置时用 `profile` 指定配置摘要 | `--allow-filter 配置文件` |
| `editor` | [VS Code 文本示范](../desktop/editor.md) `examples`，可设 `maxSteps` 为 1 或 2 | `--allow-editor` |
| `vim` | [Vim 文本示范](../desktop/vim.md) `examples`，可设 `maxSteps` 为 1 或 2 | `--allow-vim` |
| `python` | 源码摘要 `snapshot`、候选函数名列表 `candidates`、[函数示范](../tools/python.md) `examples` | `--allow-python 模块`、`--allow-function 工具名`，每个候选加 `--allow-python-candidate 工具名.函数名` |
| `table` | `url` 与 `examples` 形式的[静态网页查询示范](../web/table.md#按示范选列)。从三组以上示范推断表和输出字段 | 精确的 `--allow-origin` 和 `--confirm-read` |
| `json` | `url` 与内嵌的 [JSON 查询示例对象](../api/json.md)，字段为 `examples` | 精确的 `--allow-origin` 和 `--confirm-read` |
| `wizard` | `url` 与 `examples`，含 2 至 6 组训练和 1 至 3 组[多步页面复验示例](../web/wizard.md) | 精确的 `--allow-origin` 和 `--confirm-wizard` |
| `widget` | `url` 与 `examples`，后者是含训练集和留出集的[网页示例对象](../web/widget.md) | 精确的 `--allow-origin` 和 `--confirm-widget` |
| `spec` | `origin`、`operation` 和 `document` 形式的 [OpenAPI JSON 对象](../api/spec.md)，名称须匹配编译结果。按键读取列表时显式给出 [`lookupKey`](../api/spec.md#数组按键查询) | 精确的 `--allow-origin` |
| `spec-examples` | `origin`、`document`、`candidates` 和[列表查询示范](../api/spec-examples.md) `examples`。`learn` 路线中的 `spec` 编译为此类型 | `--allow-origin`、`--confirm-read`，每个候选加 `--allow-operation 操作名` |
| `rpc` | `url`、`operation`、`document` 形式的 [OpenRPC JSON 对象](../api/rpc.md)，见[馆藏示例](../../examples/rpc/project.mjs) | `--allow-origin` 与每个 `--allow-rpc 工具名`，须预先核实服务只读 |
| `graphql` | `url`、`operation` 根查询名与 `sdl` 文本，名称为 `graphql_` 加根查询名。[查询边界](../api/graphql.md) | 精确的 `--allow-origin`，须已确认解析器没有副作用 |

`--confirm-samples` 表示允许真实尝试各种参数组合。不要提供口令、个人资料或任何敏感样例。只在可信、无副作用的本机测试服务和程序上使用。为 VS Code 提供搜索授权可能打开许多临时测试窗口。写入与已组合的流程不能参与搜索。需要写入时请单独审核[工作流](workflows.md)、[请求日志](../maintenance/journal.md)与[独立读回](../maintenance/readback.md)。

[学习服务](studio.md)允许另一端的 MCP 客户端提交同一格式的 `examples`，来源固定为预先授权的目录。要让 [WebAssembly](../tools/wasm.md) 插件参加选择，先用 `learn-wasm` 验证模块，然后以 `catalog` 引用它或从授权目录中选择。

## 同一工具要调用两次怎么办

在项目顶层设置 `"maxUsesPerTool":2`。这个上限可以在 1 至 4 之间选择，默认 1。总步骤上限 `maxSteps` 和搜索调用预算不会自动增加。开启重复后，当次生成的步骤统一按 `call1`、`call2` 等命名。报告与导出的执行计划可以分别追踪每次调用。

例如 `lookup(left)` 和 `lookup(right)` 是两条不同的连接。即使某次左右输入相同，也保留两个来源。完全重复的表达式不会增加可用信息。仅仅对调两个独立步骤的执行顺序也不构成新候选。若几种不同映射都能解释示范，请补充能区分它们的新例子。

`from` 写底层操作名和字段名，如 `"from":["lookup.price"]`，允许取用该操作较早调用产生的这个字段。它适用于每次使用相应操作的场合。请只在所有这些交接都获准时启用。操作若要使用自己的上一步输出，也必须满足来源约束。

## 让多个程序一起核对结果

在同批 2 至 4 份使用相同输入输出示范的项目上加 `--agree-as price_gap`。生成器先逐项复验，再通过 SDK 重放联合任务。成功后可选 `agreement.json`，客户端只看到联合名称。运行时逐项核对所有输出字段，有一项出错或不一致时不返回候选结果。参见[实验、限制与部署方式](quotes.md)。

## 明确看见了哪些中间结果

对于连续操作，训练行可以包含 `"via":["H-10","East"]`。这表示第一步曾把 `H-10` 交给第二步，后者把 `East` 交给第三步。搜索在同时满足这两次交接的流程中判断唯一性。原输入和早先步骤的其他输出仍可用于后面的步骤。每个位置都要求同一字段解释多次观察。最后一条留出不得包含此字段，输入的值也不会写进生成的工作流。详见[规则和实测](../tools/library.md)。

## 如何区分数值相同的单位换算

当所有最短可行流程的同一位置都使用已批准的单位换算，且有多个不同方向时，`a2m_compare` 的 `unitQuestions` 可以给出步骤、量纲、方向与匹配流程数。此功能适用于单步转换和有 `via` 的连续流程。只根据真实试算成功的候选提出问题。`a2m_catalog` 与目录资源提供可用单位符号。

例如，确认业务含义为千克换克后，在项目对象、`a2m_compare` 或 `a2m_learn` 输入中增加 `"conversions":[{"step":1,"from":"kg","to":"gram"}]`。请使用目录中的精确拼写。没有 `via` 时只能标记一次直接换算。对于三处交接的[四步流程](warehouse.md)，可在第 3 步标记换算。每一步只能指定一次，相邻的两个换算必须有相同的交接单位。标注只能缩小已授权的搜索范围。若仍有多个可行解释，系统继续要求补充证据。

输入的单位方向由示范者提供。系统仍需检查训练、独立留出和重新执行的结果。`confirmedConversions` 记录实际采用的工具指纹、量纲、输入和输出引用。复验从固定工作流重新读取声明，详见[维护流程](../maintenance/refresh.md)。

## 如何判断能否生成

1. 核对候选清单、读写标记和来源授权，在临时目录中启动只含候选的 MCP 服务。按列比较训练数据，检查具体参数能否满足 MCP Schema。
2. 按步骤数从少到多尝试参数引用和工具自带的有限枚举常量。默认每个工具最多用一次。独立分支调换执行顺序只计一次，相同调用值复用缓存，不同字段映射依然算不同解释。
3. 所有任务输入必须参与计算，每一步都必须贡献给最终结果。只保留在每条训练样本上完整匹配的最短方案。若有多个最短解，返回 `GENERATE_AMBIGUOUS`，可用 [challenge](challenge.md) 选择最能区分候选的训练行，保留独立末行。不会用末行挑选候选。
4. 将采用的工具复制到独立目录。按来源分组，单组生成 `--workflow`，多组生成 `--team`。每个角色只能访问分配的基础工具，协调器按字段转交。固定流程和所选清单的摘要，启动新客户端逐条复验。报告包括工具指纹、参数引用、搜索次数、留出数量及复验计数，不保存任务示例。
5. 仅在所有检查通过后发布。必要时可用 [refresh](../maintenance/refresh.md) 做逐步诊断和选择性重新学习。报告和配置有本机路径、来源或标识符，需按私有数据保管。摘要用于发现变化，不能证明作者身份。请将审核过的客户端配置独立保存。`verify --project` 只重放任务示例，不重新学习来源。迁移或升级时先在新目录生成并比对结果。

每项任务默认 `maxSteps=3`、`maxCalls=128`，上限分别为 4 和 512。另有 4096 次候选枚举上限。调用预算只统计搜索中的真实工具调用，不含来源学习、内部 HTTP 分页、读目录或最后复验。穷举超限、候选变化、样本不符都停止生成。样例匹配只说明在当前候选和输入范围内成立。需要在业务边界、升级版本和独立数据上继续测试。
