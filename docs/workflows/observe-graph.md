# 差价相同，怎样分清两种算法？

剧场改签可以按票面价计算，也可以按含服务费的结算价计算。如果新旧票收取同样的服务费，两种算法会给出相同的差价。[离线示范窗口](../../examples/observe-graph/window.mjs)让你查看原票或新票的结算记录，补入两笔看得见的金额，再用新的票号检验学到的规则。

这是固定的合成售票场景，只读本机示例文件。不会访问真实票务网站、付款或改签。

## 从示范到真实调用

在已安装依赖的仓库根目录执行以下命令。需要 Node.js 20.19+ 和 Chrome，使用已安装的 Playwright Chromium 时可设置 `ANY2MCP_BROWSER=chromium`。请选择尚不存在的目录。

```sh
npm run build
node examples/observe-graph/window.mjs --out .any2mcp/theatre
```

1. 核对四笔改签记录和右侧的范围。确认后点击「比较计价方式」。前两笔训练，后两笔分别验收来源和完整工具。仅凭最终差价有两种解释，窗口不会在这一步发布工具。
2. 点击「查看原票」，按票根顺序手动填入 `136` 和 `193`。也可以选择「查看新票」并填入 `176` 和 `166`。每次只核对同一侧的两笔记录。切换时会清空已填金额。
3. 点击「用观察值验证并生成」。只有两张表的第 3 列含费价能同时解释这两笔结算记录及原有差价。通过独立验收后，系统生成 `ticket_change`。如果想先验证拒绝行为，可在原票侧故意混填 `136` 和 `166`，确认没有发布，再更正。
4. 试算 `OLD-05` 和 `NEW-05`，结果应补 64 元。改成 `OLD-06` 和 `NEW-06`，结果为 `-46`，表示应退 46 元。输入不存在的 `OLD-99` 会清除旧结果并显示错误。

| 改签组合 | 按票面价计算 | 按含费价计算 |
| --- | ---: | ---: |
| 训练 01 | 168 − 128 = 40 | 176 − 136 = 40 |
| 训练 02 | 158 − 185 = −27 | 166 − 193 = −27 |
| 新组合 05 | 240 − 180 = 60 | 252 − 188 = 64 |

新组合的服务费不同，这时才能从最终差价看出两种算法的区别。补充观察的作用是选择与真实过程一致的规则。示范者需要如实抄录，系统只能核验数据是否相符。如果把另一种同样自洽的价格当作观察值，系统也可能学到另一种规则。

## 观察值如何参与选择

原票表 `original.csv` 和新票表 `replacement.tsv` 各自绑定完整文件摘要。本机程序先根据[独立示范](../../examples/wasm/examples.json)学习固定的[整数减法](../../examples/wasm/stock.wat)工具 `difference`。业务请求只列出来源、两个输入和一个最终输出。首次比较返回候选与建议核对的来源序号、训练行号，不给出待抄录的金额。窗口中的合成票根来自[单独编写的示例记录](../../examples/observe-graph/session.mjs)，输入框不会自动填写答案。

原票侧的补充内容如下，和原先的两条训练记录一一对应。

```json
{
  "observations": [
    { "name": "ticketAmount", "source": 1, "values": ["136", "193"] }
  ]
}
```

新票侧使用来源 `2`。只有真正传入下游减法参数的金额才能匹配观察。两行验收数据不会补入观察数组。最终报告记录核对过的训练行、来源和列号。含手填金额的临时请求在操作结束时删除。输出目录保留合成价目表、初始请求和服务文件。

## 授权与复验

`preview-discovery` 先核对来源并产生范围摘要，不执行候选。窗口据此单独保存 `policy.json`，补证时再次检查范围未变。实际发现命令始终使用 `--flow-policy`，没有批准全部传递。七条规则分别限定以下方向。

| 来源 | 允许送往 | 条数 |
| --- | --- | ---: |
| `input.original` 和 `input.replacement` | 各自文件的 `key` 参数 | 2 |
| 原票表第 2、3 列 | `difference.held`，减数 | 2 |
| 新票表第 2、3 列 | `difference.inventory`，被减数 | 2 |
| `difference.result` | 最终字段 `extra` | 1 |

关闭窗口后，支持 stdio 的 MCP 客户端可使用 `bundle/mcp.json` 中的 `mcpServers.any2mcp`。保持本机安装、授权文件和输出目录的位置不变。运行配置含本机路径，分享截图或文件前请检查。客户端只需调用 `ticket_change`，提供 `{"original":"OLD-05","replacement":"NEW-05"}`，返回 `{"extra":"64"}`。不能指定列、文件路径或命令。

```sh
node examples/observe-graph/window.mjs --out .any2mcp/theatre-check --check
```

无头验收会撤销一次输出传递规则，核实没有发布，再测试混填金额、正确补证、两次试算、缺失票号、关闭窗口后通过配置重新连接的三次调用和越界参数拒绝。产物包含 `checks.json`、`before.png`、`ambiguous.png`、`after.png` 以及可重启的 `bundle`。截图仅含合成数据。

若需测试独立安装，先构建源码仓库，再切换到含可信 `node_modules/any2mcp/dist` 的目录运行 `node /绝对路径/Any2MCP/examples/observe-graph/window.mjs --installed --out theatre-installed --check`。窗口和合成素材由源码仓库提供，CLI、发现、回放及服务使用安装目录的版本。

## 改变中间证据会产生什么差异

在仓库根目录运行以下[对照实验](../../examples/observe-graph/compare.mjs)。它直接用两套 SDK 客户端复验生成的工具，无需填写窗口。

```sh
npm run build
node examples/observe-graph/compare.mjs --out .any2mcp/theatre-comparison
```

`face` 补入两笔票面价，`total` 补入两笔结算价。两个目录中的原始请求、授权策略、数据文件和差值模块必须逐字节相同。脚本核对全部 36 种组合，将预期与实测结果列在 `comparison.json` 中。两套工具都能通过原始的四行记录，另有 16 种组合能区分它们。请按业务实际确认应使用的价格。
