# 让两条查询汇合成一个 MCP 工具

备料时，给出批次号和工单号，希望一次查到库存、需求和余量。[本机示范窗口](../../examples/branches/window.mjs)只需要这两项输入和三项正确答案。系统会从获批的文件中选择来源和列，尝试把查到的数字交给本机差值工具。用户无需编写步骤、指定减法顺序或补充中间变量。

## 先用合成数据

仓库示例需要 Node.js 20.19+、npm 及本机 Chrome 或 Playwright Chromium。安装依赖后在仓库根目录运行以下命令。输出目录必须是新目录。

```sh
npm run build
node examples/branches/window.mjs --out .any2mcp/materials
```

默认使用 Chrome。已有 Playwright Chromium 时可先设置 `ANY2MCP_BROWSER=chromium`。窗口离线运行，默认生成 `inventory.csv` 和 `orders.ods`，各有 8 条合成记录。读取 ODS 无需安装 Office。

1. 核对工具名 `material_balance`、5 个字段和表格中的 4 组示范。前两行训练，倒数第二行验收选中的来源，最后一行验收完整工具。
2. 检查右侧两份文件及 `difference`。确认允许读取文件、回放示范并向本机运算工具传递候选数值后，点击「学习并验证」。
3. 检查图中的两条查询。`lot` 在库存表查得 `onHand`，`order` 在工单表查得 `requested`。两个结果分别作为减法的第一和第二个操作数，生成 `balance`。
4. 点击「通过 MCP 试算」。试用区预填的参数没有参加学习。可以再输入下表中的其他组合，或试一个不存在的工单号。失败时会清空上一笔结果。

| 批次 lot | 工单 order | 库存 onHand | 需求 requested | 余量 balance |
| --- | --- | ---: | ---: | ---: |
| LOT-E | WO-05 | 108 | 21 | 87 |
| LOT-F | WO-06 | 22 | 136 | -114 |
| LOT-H | WO-02 | 53 | 57 | -4 |

正数代表剩余，负数代表短缺。只计算数量差，工具没有扣减库存或登记工单的权限。查找键和结果都采用字符串。

窗口从固定的[仓库算术样例](../../examples/wasm/stock.wat)编译本地组件，利用[独立的 WASM 示范](../../examples/wasm/examples.json)学习 `difference`，核验导出函数和两个参数的对应关系。随后才使用业务示范进行[路线发现](discover.md)。报表截图和试算结果来自已发布工具的真实 stdio MCP 调用。

## 自选文件和字段

通过启动参数传入 2 至 4 份已审核的非敏感[本地数据快照](../files/dataset.md)，每份文件重复一次 `--file`。例如复用先前生成的文件，调换文件顺序，并改用新的输出目录。

```sh
node examples/branches/window.mjs --out .any2mcp/reordered \
  --file .any2mcp/materials/orders.ods \
  --file .any2mcp/materials/inventory.csv
```

自选模式不会预填文件内容。将输入字段改为 `lot`、`order`，输出字段改为 `onHand`、`requested`、`balance`。可照下面四行填写，或替换成自己的可靠示范。

| lot | order | onHand | requested | balance |
| --- | --- | ---: | ---: | ---: |
| LOT-A | WO-01 | 72 | 18 | 54 |
| LOT-B | WO-02 | 46 | 57 | -11 |
| LOT-C | WO-03 | 115 | 80 | 35 |
| LOT-D | WO-04 | 39 | 39 | 0 |

- 这个窗口固定接收两个键、三个整数结果和 4 至 6 行示范。字段名互不重复，以英文字母开头，后续可用字母、数字或下划线，最多 63 个字符。名称是对外参数，无需与文件表头相同。
- 两个键各自最多 256 个字符。每个训练列至少需要两种不同的值。每条分支在全部训练行和来源验收行使用互不相同的键，所有示范的输入组合必须唯一。
- 每个数字采用标准十进制有符号 32 位整数格式，不带前导零。WASM 减法越界时会回绕，请选择不会溢出的业务范围。
- 如果多种步骤都能解释训练行，窗口会提示方案数量。点击「添加训练行」，补入一组独立核实的正确答案，再学习。新增行插在两条验收记录之前，最多补两行。合成目录还可用 `LOT-G / WO-07`，对应 `99 / 45 / 54`。
- 浏览器不能修改授权范围、选择程序或输入命令。其他文件模式仅在显式传入 `--file` 时可用。学习可能把最终未选中的候选值传给固定的本机 WASM 运算，因此应批准整个候选范围。

## 导出与复验

发布成功后，`bundle/report.json` 记录选中的步骤、文件摘要、列号及验证结果。`bundle/mcp.json` 的 `mcpServers.any2mcp` 条目可用于支持 stdio 的客户端。窗口每次试算都会启动新的 SDK 连接，并检查服务只公开选中的业务工具。以下是默认示例的一次调用。

```json
{
  "name": "material_balance",
  "arguments": { "lot": "LOT-E", "order": "WO-05" }
}
```

返回的结构化结果是 `{"onHand":"108","requested":"21","balance":"87"}`。请保留输出目录和获批文件的原位置。配置内含本机路径和授权范围，勿公开分享。修改快照后需在新目录重新学习并审核。

以下命令只操作合成样例，不打开可见窗口。它会检查增删示范、重复键拒绝、分支汇合、两次试算、缺失键拒绝及关闭窗口后的三次新调用。生成 `before.png`、`after.png` 和 `checks.json`，截图包含合成示范和结果。`--check` 禁止与 `--file` 组合。

```sh
node examples/branches/window.mjs --out .any2mcp/materials-check --check
```

需要核查本地安装时，先在源码仓库安装开发依赖并运行 `npm run build`。再切换到含可信 `node_modules/any2mcp/dist` 的安装目录，执行 `node /绝对路径/Any2MCP/examples/branches/window.mjs --installed --out materials-installed --check`。此模式从安装目录加载学习逻辑、CLI 和服务，窗口与合成数据写入器仍由源码仓库提供。
