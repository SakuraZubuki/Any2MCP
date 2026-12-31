# 从真实工具调用学习一个任务

如果你会用现有工具完成任务，就可以直接演示两遍。Any2MCP 在独立的本机教学会话中接收每一步的参数，真实调用获准工具，记录其结构化结果，比较多轮数据后推断字段来自哪里。另给一份从未演示过的输入和独立答案。验证成功后，第二个 MCP 客户端只看到组合后的业务操作。

[在中文工作台中亲手尝试](teacher-ui.md) · [从网页学一个计算按钮](../web/show.md) · [阅读录制协议实现](../../src/trace/index.ts)

## 三条复现路径

先在仓库安装依赖。桌面和网页演示需要本机受支持的 Chrome 或 Playwright Chromium，运费示例使用仓库中的受信任[合成配送服务](../../examples/peer/service.mjs)。

```sh
npm ci --ignore-scripts
npm run inventory
npm run teacher -- --out .any2mcp/shipping
```

1. **库存**。`inventory` 在临时本机网页上演示三次计算可用数量，并在独立上下文中复验。将新能力与合成 CSV 加入工作台，用两件商品演示“查库存、取两列、算可用数量”。页面用第三件商品核对答案，生成 `free_stock(sku)`。在工作台查询第四件商品得到 52 件。新的 SDK 客户端查询第五件商品得到 53 件。改变原网页文档后，旧工具须拒绝执行。演示使用真实的无头浏览器和 stdio 通信，退出时清理临时文件。
2. **运费**。`teacher` 建立持久示例，在两轮中各调用三个工具，额外验证一笔新订单。生成的 `tasks/shipping_fee/mcp.json` 仅允许查询运费，再由另一个客户端验证十二笔未见订单。工作目录里同时有合成源文件，保留这些文件和目录位置才可以继续运行。重新演示时请指定新目录。
3. **扩大目录**。对可信程序可选运行 `npm run teacher -- --out .any2mcp/large --full`。它还会探测本机工具包、ICU、VS Code 语言服务、LibreOffice 过滤器、[Calc 固定运算](../files/calc.md)和 Darwin units，具体数量依安装环境而变。`teacher.json` 是教学权限，能将样例交给该目录中所有已批准的程序。普通使用者只需单任务配置。需要每项工具的独立客户端和预览时，可运行[工具库实验](../tools/library.md)。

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
- 录制成果支持锁定版本、独立复验和发现失效。若要复验已录制任务，可在教学启动时显式选择 `--keep-examples`，或另行编写复验样例。参见[已录制任务的维护与回退](../maintenance/recorded.md)。

相关实现可见[推断](../../src/trace/infer.ts)、[会话](../../src/trace/session.ts)、[跨软件演示](../../examples/teacher/inventory.mjs)、[运费教学](../../examples/teacher/demo.mjs)和[故障测试](../../test/teacher.test.mjs)。
