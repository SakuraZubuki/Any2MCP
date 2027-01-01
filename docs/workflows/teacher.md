# 从真实工具调用学习一个任务

在中文工作台里演示两遍任务，Any2MCP 会实际调用获准的只读工具，比较每轮的参数和结果，推断各字段的来源。再用一组新输入和独立答案验证。发布后，MCP 客户端只看到组合后的业务操作。

[用展馆目录试一次](#用展馆目录试一次) · [从网页学一个计算按钮](../web/show.md) · [阅读录制协议实现](../../src/trace/index.ts)

## 用展馆目录试一次

准备好 Chrome 或 Playwright Chromium，在仓库根目录运行以下命令。`teacher-ui` 会打开独立窗口，只授权查询[合成展馆目录](../../examples/dataset/halls.tsv)。如需保留明文示范供[日后复验](../maintenance/recorded.md)，请在最后一条命令末尾加 `--keep-examples`。

```sh
npm ci --ignore-scripts
npm run build
work=$(mktemp -d)
node dist/cli.js learn-dataset examples/dataset/halls.tsv --name lookup_hall \
  --column 馆名 --tools "$work/tools"
node dist/cli.js teacher-ui --tools "$work/tools" --workspace "$work/tasks" \
  --allow-dataset examples/dataset/halls.tsv --only lookup_hall --confirm-samples
```

1. 输入字段名 `code` 和示例值 `H-10`，点击“开始本轮”。
2. 核对工具 `lookup_hall` 和参数 `key`。只有一个合适的来源时，工作台会预选 `code`。点击“执行这一步”，确认结果为“东馆”。把最终输出字段改名为 `hall`，点击“完成本轮”。
3. 进入下一轮时，工作台会清空示例值，保留字段名、工具顺序和连接关系。输入 `H-20`，按相同顺序执行，确认结果为“西馆”。
4. 点击“预览流程”，核对 `input.code` 传给第一步的 `key`，`step1.value` 作为 `hall` 返回。新工具名填 `find_hall`，独立验证输入填 `H-30`，预期答案填“北馆”。
5. 点击“验证并发布”。成功后可试运行 `H-10`，也可将 `$work/tasks/find_hall/mcp.json` 交给可信客户端。关闭工作台会丢失未发布的记录，已发布的工具保留在工作区。

要连接多个工具，在首轮通过“使用工具”追加步骤。选中参数，再点“可用字段”或用下拉框选择本轮输入、前面步骤的结果或工具允许的固定枚举。每步执行前都可调整参数来源。“添加输入”和“添加输出”可扩充字段，最终输出可组合多步的实际结果。要重做当前轮，选“丢弃本轮”。要改首轮工具顺序，确认“清空记录”后重新开始。

## 三条复现路径

安装依赖后，在仓库根目录运行库存和运费示例。运费示例使用仓库中的[合成配送服务](../../examples/peer/service.mjs)。

```sh
node examples/teacher/inventory.mjs
node examples/teacher/demo.mjs --out .any2mcp/shipping
```

1. **库存**。`inventory` 在临时本机网页上演示三次计算可用数量，并在独立上下文中复验。将新能力与合成 CSV 加入工作台，用两件商品演示“查库存、取两列、算可用数量”。页面用第三件商品核对答案，生成 `free_stock(sku)`。在工作台查询第四件商品得到 52 件。新的 SDK 客户端查询第五件商品得到 53 件。改变原网页文档后，旧工具须拒绝执行。演示使用真实的无头浏览器和 stdio 通信，退出时清理临时文件。
2. **运费**。`teacher` 建立持久示例，在两轮中各调用三个工具，额外验证一笔新订单。生成的 `tasks/shipping_fee/mcp.json` 仅允许查询运费，再由另一个客户端验证十二笔未见订单。工作目录里同时有合成源文件，保留这些文件和目录位置才可以继续运行。重新演示时请指定新目录。
3. **扩大目录**。对可信程序可选运行 `node examples/teacher/demo.mjs --out .any2mcp/large --full`。它还会探测本机工具包、ICU、VS Code 语言服务、LibreOffice 过滤器、[Calc 固定运算](../files/calc.md)和 Darwin units，具体数量依安装环境而变。`teacher.json` 是教学权限，能将样例交给该目录中所有已批准的程序。普通使用者只需单任务配置。需要每项工具的独立客户端和预览时，可运行[工具库实验](../tools/library.md)。

## 如何录制自己的运费任务

运行上面的基础运费示例后，执行以下命令。它只授权三个底层操作。可将 `teacher-ui` 换成 `teacher-config` 打印 stdio 教学配置，自行交给可信客户端。

```sh
cd .any2mcp/shipping
node ../../dist/cli.js teacher-ui --workspace tasks --tools tools --confirm-samples \
  --allow-dataset packages.csv --only parcels \
  --allow-peer delivery.mjs --allow-peer-tool delivery_zone --allow-peer-tool freight_cost \
  --only delivery_zone --only freight_cost
```

第一轮新建输入字段 `parcel`，示例值 `BOX-101`。按表操作。不要填写字段引用字符串，直接选中对应来源，窗口会传递真实值。

| 操作 | 在参数下拉框中选择 | 首轮观察 |
| --- | --- | --- |
| `parcels` | `key` 选输入 `parcel` | `value_1` 为出库仓区 H-10，`value_2` 为重量 820，另两列用于退货 |
| `delivery_zone` | `hall` 选步骤 1 的 `value_1` | `zone` 为 East |
| `freight_cost` | `zone` 选步骤 2 的 `zone`，`grams` 选步骤 1 的 `value_2` | `cents` 为 240 |
| 本轮最终输出 | 字段名填 `fee`，结果来源选步骤 3 的 `cents` | 完成本轮 |

第二轮输入 `BOX-102`，逐步核对执行，返回 900。点击预览，核对计费时两个字段分别来自步骤 1 和步骤 2。使用新任务名 `my_shipping_fee`，留出 `BOX-103` 与独立答案 `1200`。验证后在试运行页查询 `BOX-104`，应为 `120`。创建成功后，可使用 `tasks/my_shipping_fee/mcp.json`。同名目录不会被覆盖。

## 选哪种教学方式

| 你能提供的证据 | 适用入口 | 系统需要推断的内容 |
| --- | --- | --- |
| 只知道几组业务输入和答案 | [studio](studio.md) 的 `a2m_learn` | 搜索工具、顺序和字段映射，可用 `a2m_compare` 选择新样例 |
| 另有某些相邻步骤间传递的实际值 | [via](../tools/library.md) | 用中间值缩小未知工具的搜索范围 |
| 可以亲自演示每个工具的用法 | `teacher-ui` 或 `teacher-config` | 记录工具顺序，对多轮实参和结果的各列求共同来源，支持分支合并与重复调用同一操作 |

运费对照中，旧的搜索法在该机 120 项候选中调用 470 次，另需末尾验证。按步骤演示一次只需执行三个操作。两轮合计六次，发布前再做六次逐步核对，生成结果后回放三笔，每笔三步，最后还有十二笔新查询。两种方式获得的信息不同，不能把观察次数的比值当作速度提升。

## 教学服务协议

一个 stdio 连接对应一个内存会话。通过 `teacher-config` 固定来源清单的摘要和授权。用 SDK 的 `tools/list` 获取 Schema，按顺序用 `tools/call` 调用。成功数据在 `structuredContent`，出错检查 `isError` 和短错误码。

| 方法 | 参数 | 行为 |
| --- | --- | --- |
| `a2m_catalog` | 可选 `query` | 返回批准的操作名称、来源、字段与摘要 |
| `a2m_begin` | `input` | 开始一轮，任务输入不得与先前训练行完全相同 |
| `a2m_step` | `tool, input` | 调用真实操作，返回步骤号与 `output`。不接受调用方提供的步骤结果 |
| `a2m_finish` | `output` | 为观测到的结果取名并完成本轮 |
| `a2m_discard` | 可选 `all` | 默认放弃未完成的一轮，传 `true` 清除全部内存示例 |
| `a2m_preview` | 空对象 | 仅从已录制示范推断并返回工作流和证据。继续录制后需要再次预览 |
| `a2m_publish` | `name, holdout` | `holdout` 含一组独立的 `input, output`。逐步回放、生成、用新客户端复验，成功后才发布到指定工作区并清空示范 |
| `a2m_run` | `name, pin, input` | 重建并核对受限任务，返回实际结果。重启后仍可用经审核的名称与摘要 |
| `a2m_check` | `name, pin, examples` | 接受 1 至 32 对 `input, output`，报告通过数和不符字段，省略样例值 |

若两列恰好相同，`TRACE_AMBIGUOUS` 的 `_meta["any2mcp.dev/ambiguity"]` 给出目标和候选字段。保留现有轮次，增加一轮能区分这些列的输入。每次只允许一项在途请求。并发请求收到 `TRACE_BUSY`。若授权源发生变化，重新审核来源后再开启新会话。

## 约束与证据

- 任务的输入和输出各为 1 至 8 个有名称的字符串，每个最多 4096 个字符。示范 2 至 11 轮，各 1 至 8 步，每轮的工具顺序和字段名一致。每个对外字段和被动态转交的值都要在示范中发生过变化。只有工具契约允许的简单枚举值可以固定。不会补猜常量、自由文本转换、条件或循环。
- 工作台按选中的引用取实际值，服务端只根据各轮观察推断。即使人在下拉菜单选了某列，若另有字段始终同值也需要补充示范。遇到无候选、多个候选、未被使用的步骤或参数，均暂停生成。末条独立样例不参与推断，提供方仍需自行确认答案的业务正确性。
- 最多 256 项批准的操作，每会话最多尝试执行 256 次录制步骤与 16 次发布复验。复验、日常运行另计。教师可以读取调用结果。请在可信本机环境中只授予必要的来源，使用非敏感值。示范暂存在进程内存，配置含本机路径，生成的工作流含字段名和固定枚举，教学报告记录来源摘要、字段连接和验证数量。原始数据文件、客户端或被调用程序可能另存数据。
- `teacher-ui` 使用新的离线浏览器上下文，通过当前页面的本地桥接连接 stdio，不开放网页监听端口。授权程序仍按各自的执行规则访问本机软件、文件或测试地址。只读教学不接受网页写入授权。需要真实写入时应单独审阅[写入与读回](../maintenance/readback.md)。
- 默认不保存示范。启用 `--keep-examples` 后，发布页会显示复验文件路径。该文件在任务目录外，含明文输入和答案，请在本机单独保管。也可另行编写复验样例，见[已录制任务的维护与回退](../maintenance/recorded.md)。

相关实现可见[推断](../../src/trace/infer.ts)、[会话](../../src/trace/session.ts)、[跨软件演示](../../examples/teacher/inventory.mjs)、[运费教学](../../examples/teacher/demo.mjs)和[故障测试](../../test/teacher.test.mjs)。

运行 `npm run build && node --test test/trace-page.test.mjs test/trace-live.test.mjs`。第一项用合成响应检查桌面和小屏交互，第二项在无头浏览器中通过真实 SDK 会话验证库存示例。
