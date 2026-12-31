# 从 Python 函数学习共享工位的首月试算

一个工位从 2 月 28 日启用，同一套餐在平年计一天，在闰年计两天。[可运行示例](../../examples/python/demo.mjs)从本机 Python 函数、日历和一份 CSV 学出只读工具 `desk_quote`。公开输入是套餐代码、年、月、日，输出是本月的试算金额和计费天数。全部使用虚构套餐，金额用整数分表示。示例不创建账单，也不发起扣款。

## 运行

需要项目依赖和系统能识别的 Python 3。示例只运行仓库内[经过审阅的纯计算模块](../../examples/python/desk.py)和标准库 `calendar.monthrange`。请先查看模块内容。静态签名检查不能代替对代码行为的审阅。

在仓库根目录指定一个还不存在的输出目录。

```sh
npm ci --ignore-scripts
npm run python -- --out .any2mcp/desk
```

已构建时可直接执行 `node examples/python/demo.mjs --out .any2mcp/desk2`。若要检查本地安装包，请保留仓库依赖，在已安装 `node_modules/any2mcp` 的独立测试目录执行以下命令。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/python/demo.mjs" --installed --out ./desk-installed
```

## 第一步，先让示范暴露歧义

脚本分别用 `inspect-python` 检查模块和标准库，保存签名、版本与摘要。预览阶段不执行用户函数，也不授予调用权。随后 `learn-python` 指定已审阅的候选、`--expect-source` 和 `--confirm-python`。这一轮没有传入手工参数对应关系。

[模块](../../examples/python/desk.py)里的三个函数接收相同的整数参数，均返回含金额、天数和减免额的字典。按自然月试算时，三个函数的区别如下。

| 候选函数 | 何时开始计费 | 不足一分如何处理 |
| --- | --- | --- |
| `prorate` | 启用当天 | 四舍五入 |
| `truncate` | 启用当天 | 舍去小数 |
| `next_day` | 启用次日 | 四舍五入 |

[示范](../../examples/python/desk.json)先按启用日、月天数、月费的顺序给出三个别名。学习器要检验三个候选函数各六种参数顺序，再匹配所需的两个输出字段。

| 月费 | 月天数 | 启用日 | 预期天数 | 预期金额 |
| ---: | ---: | ---: | ---: | ---: |
| 63000 | 30 | 11 | 20 | 42000 |
| 89900 | 31 | 4 | 28 | 81200 |
| 53400 | 28 | 4 | 25 | 47679 |
| 72000 | 29 | 14 | 16 | 39724 |

先只提供前三行。前两行都能整除，`prorate` 与 `truncate` 同时成立。第三行虽然能区分两者，此时属于独立留出，因而脚本要求出现 `PYTHON_AMBIGUOUS`。再以全四行重新学习，第三行加入训练。53400 乘 25 再除以 28 约等于 47678.57，预期的 47679 选中 `prorate`。第四行独立验证已选结果。另一次反向检查把第四行答案少写一分，学习应因 `PYTHON_HOLDOUT` 停止。

## 第二步，发现参数顺序和输出投影

| 学到的工具 | 实际调用 | 返回给下游的内容 |
| --- | --- | --- |
| `allocation` | `prorate(rate, cycle, activated)` | 字典 `due` 改名为 `debit`，`count` 改名为 `served`。不暴露 `waived` |
| `month_size` | `monthrange(vintage, period)` | 只取元组索引 1 的当月天数，改名为 `span` |

[日历示范](../../examples/python/calendar.json)把月份放在年份之前。学习器要判断两个参数的位置，并区分元组中的首日星期和当月天数。每个工具用三组训练数据和一组独立留出，随后重放首组。

## 第三步，从业务结果学习组合

[任务示范与策略规则](../../examples/python/task.mjs)给出五组端到端答案。每组只含客户输入和最终结果，省略了中间月费、当月天数和步骤顺序。前三组用于发现，第四组复验来源，第五组检验完整任务。

```mermaid
flowchart LR
  P["套餐 plan"] --> L["CSV 工位月费"]
  Y["year 和 month"] --> C["month_size"]
  L -->|rate| F["allocation"]
  C -->|cycle| F
  D["启用日 day"] -->|activated| F
  F --> M["cents"]
  F --> N["days"]
```

`preview-discovery` 给出已审阅的工具身份和文件快照。独立的 `policy.json` 同时允许[套餐表](../../examples/python/plans.csv)中的工位费和储物柜费参与试算，也允许计算器两个结果字段参与输出匹配。最终图选择套餐表第 2 列工位费。另一次测试只允许储物柜费流入计算器，必须以 `DISCOVER_NO_MATCH` 停止。发布的三个角色分别只持有一种工具。

## 检查已发布的任务

打开 `checks.json`，检查 `learned`、`roles`、`graph` 以及新输入的 `verified` 结果。服务通过五组发布复验后，真实 MCP 客户端只应看到 `desk_quote`。以下是学习阶段未用过的组合。

| 套餐 | 启用日 | `days` | `cents` |
| --- | --- | ---: | ---: |
| S-24 | 2023-02-28 | 1 | 1961 |
| S-24 | 2024-02-28 | 2 | 3786 |
| S-93 | 2024-02-29 | 1 | 3362 |
| S-93 | 2027-12-01 | 31 | 97500 |

可将 `bundle/mcp.json` 导入支持 stdio 的本机客户端，保留原目录和运行时。调用 `desk_quote` 时以字符串传参，例如 `{"plan":"S-24","year":"2024","month":"2","day":"28"}`，预期得到 `{"cents":"3786","days":"2"}`。月份和日期不带前导零。

程序还验证缺少任一 Python 来源或工具授权时无法发布。无效月份、平年的 2 月 29 日、未知套餐、多余字段和直接调用内部工具都会失败。最后，脚本只在新目录里修改一处计费公式，检查现有连接拒绝调用、旧预览摘要无法用于重新学习，再恢复原文并在新进程中重启。用 `bundle/evidence/project.json`、原任务 `pin` 与显式授权执行 `refresh`，预期状态为 `healthy`。该维护项目因启用 `--keep-examples` 而包含示范与推断出的中间值。
