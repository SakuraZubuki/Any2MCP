# 把可信的 Python 计算函数接到 MCP

用几组输入和预期答案，选出符合业务要求的函数、参数顺序和返回字段。调用者只传业务参数，程序路径和候选函数由本机维护。

| 目的 | 入口 |
| --- | --- |
| 用命令行学习一项计算 | [一次学习](#一次学习) · [示例格式和推断规则](#示例格式和推断规则) |
| 在窗口里补一条示范，解决歧义 | [海报裁切窗口](#海报裁切窗口) |
| 联合函数、日历和 CSV 试算首月费用 | [共享工位实验](#共享工位实验) |
| 把示范嵌入项目或替换旧算法 | [生成工作流](#将函数示范直接放进工作流项目) · [更换实现和回滚](#更换实现和回滚) |
| 检查可用语法、标准库和批量权限 | [运行器与限制](#运行器与限制) · [20 项标准库示例](python-library.md) |

在 macOS 或 Linux 安装可信的 Python 3，在仓库根目录运行 `npm ci --ignore-scripts` 和 `npm run build`。每次实验使用新目录。**只试算你有权使用、已完整审阅的纯计算代码和非敏感数据。** 候选可能被多次换序调用。Python 以当前用户身份运行，进程隔离无法代替操作系统沙箱。

## 一次学习

先审阅[工位试算模块](../../examples/python/desk.py)。`inspect-python` 列出函数签名、源码行号、版本和摘要，不导入用户模块或执行函数。

```sh
CLI=dist/cli.js
node "$CLI" inspect-python examples/python/desk.py
```

把已核对的 `sourceDigest` 填入 `DIGEST`，在同一终端中继续。`--candidate` 逐个批准试算。目录中已有同名声明时会停止保存。

```sh
DIGEST=已核对的源码摘要
node "$CLI" learn-python examples/python/desk.py --expect-source "$DIGEST" \
  --name desk_charge --candidate prorate --candidate truncate --candidate next_day \
  --examples examples/python/desk.json --confirm-python --tools .any2mcp/fees
node "$CLI" call desk_charge '{"rate":"3100","cycle":"31","activated":"21"}' \
  --tools .any2mcp/fees --allow-python examples/python/desk.py \
  --allow-function desk_charge --only desk_charge
node "$CLI" config --tools .any2mcp/fees --allow-python examples/python/desk.py \
  --allow-function desk_charge --only desk_charge
```

预期结果为 `{"debit":"1100","served":"11"}`。`--allow-python` 指定实际来源，`--allow-function` 使用学习后的 MCP 工具别名。`config` 将所选目录的摘要放进 `--pin`。单个声明的 `fingerprint` 用于后续重学时识别基线。预览和学习均不授予运行权限。

## 示例格式和推断规则

参照[示范文件](../../examples/python/desk.json)写一个数组，每项含 `input` 和 `output`。提供 3 至 12 组数据，字段名各自唯一且每组一致。输入 1 至 3 列，输出 1 至 4 列。输入组合不得重复。末行只用于验收，其余训练行的每一列都要至少有两个不同值。工具名和列名以英文字母开头，后接英文字母、数字或下划线，最多 63 个字符，排除保留名。

每个值都用非空字符串传递，最多 4096 个 UTF-16 码元，拒绝 NUL 和不完整的 Unicode 代理项。

| 类型 | 输入 | 返回 |
| ------- | -------------------------------------------------------------------- | -------------------------------------------------- |
| `str` | 原样传递，包括看起来像算式的文本 | 原样返回 |
| `int` | −999999 到 999999 的十进制整数，拒绝前导零、加号和负零 | 绝对值不超过 9007199254740991 |
| `float` | 整数部分最多六位，可选一至六位小数，拒绝前导零、负零、加号和指数写法 | 有限值，按 Python `repr` 返回，保留 `3.0` 一类表示 |
| `bool` | 仅 `true` 或 `false` | 同样使用小写 |

结果可为标量、1 至 8 项的平坦元组或 1 至 8 个字段的平坦字典。内部标量字段名为 `value`，元组按 `0`、`1` 等从零编号，字典保留公开键名。超过限制、嵌套结构、非有限浮点数和空结果都会失败。

1. [学习器](../../src/python/index.ts)按训练输入类型过滤 1 至 8 个候选函数的参数排列。输出按整列示范值一一匹配，不用字段名猜答案。两个公开字段不能共用一个返回项。
2. 无解时报 `PYTHON_NO_MATCH`，多解时报 `PYTHON_AMBIGUOUS`。先补能区分算法的训练行。若参数完全对称且已知含义，可用 `--bind rate=monthly` 明确绑定，约束会写入清单。
3. 唯一解在新进程核对末行，再重放首行。验收失败报 `PYTHON_HOLDOUT`，不能用验收行挑选算法。清单绑定程序、运行环境、候选签名、示范摘要、参数和完整结果结构。未公开字段的结构变化也会使调用失败。清单不保存原始示范与源码路径，但取值范围很小的示范仍可能从摘要猜出。

## 海报裁切窗口

[离线教学窗口](../../examples/python-desk/window.mjs)另需 Chrome。先运行交互示例。

```sh
node examples/python-desk/window.mjs --out .any2mcp/poster-lesson
```

[海报程序](../../examples/python-desk/poster.py)按毫米计算裁纸尺寸。每张海报四边留出卷边，顶部另加 12 毫米给挂杆。两个函数的区别是 `full_margin` 按实际卷边计算，`compact_margin` 最多留 10 毫米。

1. 展开“查看程序全文和摘要”，核对两个函数和预填工单。保留两个候选，勾选确认后点击“开始学习”。
2. 前三张工单的卷边分别为 4、8 和 10 毫米，两种算法都能解释。系统会提示歧义，暂不生成工具。橙色验收行使用 18 毫米，只用于最终检验。
3. 点击“加入 15 毫米的工单”。这张工单的画面宽 205、高 300，预期裁纸宽 235、高 342。确认新增示范后重新开始学习。
4. 系统从两个函数和每个函数的六种参数顺序中选出 `full_margin`。它还会独立核对验收行并重放首行。点击“调用工具”，用未参与示范的 `280 × 390` 画面和 `20` 毫米卷边试算，应得到 `320 × 442`。

工具按 `full_margin(rim, high, base)` 传入卷边、画面高和画面宽。返回字典的 `cut_width` 和 `cut_height` 分别映射为 `across` 和 `drop`，余料 `offcut` 不公开。关闭窗口后，将 `bundle/mcp.json` 中的 `mcpServers.any2mcp` 配置加入本机 MCP 客户端，再调用 `poster_cut`。传入 `{"base":"310","high":"395","rim":"16"}`，应得到 `{"across":"342","drop":"439"}`。

### 换成自己的程序

先把下列纯计算函数保存为 `tickets.py`，按[运行器与限制](#运行器与限制)审核。函数返回总价和双倍基础票价。

```python
def admission(member: bool, base: int):
    return (base if member else base + 5, base * 2)
```

```sh
node examples/python-desk/window.mjs --module ./tickets.py --out .any2mcp/tickets
```

自选程序默认不选任何函数。展开源码，选择 `admission`，把输入和输出都设为两列，填写英文列名与下表数值。窗口只接受单行文本，各候选的参数个数必须相同，其余要求见[示例格式和推断规则](#示例格式和推断规则)。

| 输入 `fee` | 输入 `vip` | 输出 `total` | 输出 `final` | 用途 |
| ---------- | ---------- | ------------ | ------------ | ---- |
| 52 | true | 104 | 52 | 训练 |
| 48 | false | 96 | 53 | 训练 |
| 20 | true | 40 | 20 | 验收 |

示范中的输入和输出顺序都与函数相反。确认后点击“开始学习”，界面会显示 `vip → member`、`fee → base`，并将元组下标 `1` 映射到 `total`、下标 `0` 映射到 `final`。试算 `fee=75`、`vip=false` 应返回 `total=150`、`final=80`。

修改示范或候选会清除本次确认。保存前重新核对源码、运行环境和工具版本。示范写入私有临时目录，用完即清除。`bundle/tools` 保存工具清单，`bundle/mcp.json` 仅授权这一个工具和对应模块。配置使用本机绝对路径，请保留程序及工具目录，并妥善保管配置。源码改变后旧调用会停止，重新审阅后用新目录再次教学。

### 自动验收

```sh
node examples/python-desk/window.mjs --out .any2mcp/poster-check --check
```

`--check` 只使用固定摘要的内置程序副本，不能与 `--module` 同用。无头浏览器先验证多解和错误验收都会阻止发布，再补充正确示范，生成工具并试算两次。SDK 按保存的配置重启，再验证两组新输入，检查多余字段、越界和源码变化都被拒绝，恢复副本后复测。输出含 `before.png`、`ambiguous.png`、`after.png`、`checks.json` 和 `bundle/mcp.json`。

## 共享工位实验

[示例脚本](../../examples/python/demo.mjs)把本机计算函数、`calendar.monthrange` 和[套餐 CSV](../../examples/python/plans.csv)组合为只读工具 `desk_quote`。使用虚构套餐，金额单位为分，不产生账单或扣款。审阅[试算模块](../../examples/python/desk.py)后运行。

```sh
node examples/python/demo.mjs --out .any2mcp/python-desk
```

再次运行时请更换输出目录，例如 `node examples/python/demo.mjs --out .any2mcp/desk2`，也可[验收独立安装](#验收独立安装)。

### 怎样区分三种算法

[四行示范](../../examples/python/desk.json)按启用日、月天数、月费给出输入。三个候选函数各有六种参数顺序，共 18 种。`prorate` 从启用当天起算并四舍五入，`truncate` 舍去小数，`next_day` 从次日起算并四舍五入。

脚本检查三种情况。

- 前两行金额都能整除，`prorate` 与 `truncate` 均成立。第三行用于验收，不能消除歧义，应报 `PYTHON_AMBIGUOUS`。
- 加入第四行，第三行进入训练。月费 53400 分，28 天中计费 25 天，结果约为 47678.57 分。预期值 47679 只匹配 `prorate`。第四行独立核对 39724 分和 16 天。
- 把第四行金额改成 39723 分，应报 `PYTHON_HOLDOUT`，不生成工具。

| 学到的工具 | 实际调用 | 返回给下游的内容 |
| --- | --- | --- |
| `allocation` | `prorate(rate, cycle, activated)` | 字典 `due` 改名为 `debit`，`count` 改名为 `served`。不暴露 `waived` |
| `month_size` | `monthrange(vintage, period)` | 只取元组索引 1 的当月天数，改名为 `span` |

[日历示范](../../examples/python/calendar.json)把月份放在年份之前。学习器要判断两个参数的位置，并区分元组中的首日星期和当月天数。每个工具用三组训练数据和一组独立留出，随后重放首组。

### 从最终答案发现组合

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

`preview-discovery` 列出工具身份和文件快照。`policy.json` 允许工位费和储物柜费两列参与试算，两个结果字段都可用于匹配。最终选中第 2 列工位费。若仅批准储物柜费，学习以 `DISCOVER_NO_MATCH` 停止。三个角色各持有一个工具。

在 `checks.json` 核对 `learned`、`roles`、`graph` 和 `verified`。五组示范复验通过后，将 `bundle/mcp.json` 导入本机 stdio 客户端，只应看到 `desk_quote`。月份和日期不带前导零。传入 `{"plan":"S-24","year":"2024","month":"2","day":"28"}`，应得 `{"cents":"3786","days":"2"}`。把年份改为 2023，平年只计一天，金额为 1961 分。[四组新输入](../../examples/python/task.mjs)还覆盖闰日与整月启用。

脚本检查缺少任一 Python 来源或工具授权时无法发布，拒绝无效日期、未知套餐、多余字段和内部调用。它仅修改实验副本，验证旧连接和旧摘要失效。恢复后重启服务，用 `bundle/evidence/project.json`、原任务 `pin` 与显式授权执行 `refresh`，应得 `healthy`。该项目启用 `--keep-examples`，请妥善保存其中的示范与推断出的中间值。

## 验收独立安装

保留源码仓库和开发依赖，在装有可信 `node_modules/any2mcp/dist` 的独立目录运行。示例与页面来自源码，检查、学习、配置和服务使用安装包。第二条示例命令另需 Chrome。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/python/demo.mjs" --installed --out ./desk-installed
node "$repo/examples/python-desk/window.mjs" --installed --out ./poster-installed --check
```

## 将函数示范直接放进工作流项目

在[一次学习](#一次学习)所用的仓库终端中沿用已审核的 `DIGEST`。`generate` 可直接学习 `kind` 为 `python` 的来源，无需已有工具目录。每个候选都要单独批准，函数和任务各留最后一组验收。

```sh
export DIGEST
node --input-type=module <<'JS'
import {readFile,writeFile} from 'node:fs/promises'
const examples=JSON.parse(await readFile('examples/python/desk.json','utf8'))
const project={version:1,name:'trial_charge',
 sources:[{kind:'python',name:'compute',snapshot:process.env.DIGEST,candidates:['prorate','truncate'],examples}],
 examples:[
  ['54900','28','28','1961','1'],
  ['97500','29','29','3362','1'],
  ['59000','30','11','39333','20'],
  ['3100','31','21','1100','11']
 ].map(([amount,month,start,cost,days])=>({input:{amount,month,start},output:{cost,days}}))}
await writeFile('.any2mcp/month.json',JSON.stringify(project),{mode:0o600,flag:'wx'})
JS
node dist/cli.js generate .any2mcp/month.json --confirm-samples \
  --allow-python examples/python/desk.py --allow-function compute \
  --allow-python-candidate compute.prorate --allow-python-candidate compute.truncate \
  --out .any2mcp/month
```

`refresh` 同样要求授权并验证原始示范摘要。候选试算授权不会传给已部署的客户端。完整命令测试见[生成与刷新用例](../../test/python.test.mjs)。

## 更换实现和回滚

```sh
node examples/python/upgrade.mjs --out .any2mcp/revision
```

[升级实验](../../examples/python/upgrade.mjs)用 `learn-python --previous 旧清单 --pin 旧工具指纹` 对照新模块学习。每个新版都必须提供自己的源码摘要。原场景使用 `prorate(monthly,days,start)` 返回字典，新场景改用 `estimate(first,fee,span)` 返回元组。工具名、示范顺序、公开参数与字段的类型保持不变。更换实现时内部绑定可以重新推断。

两个新版都能通过原示范。第一版在月末当天启用时会漏算一天，独立的 `verify` 在四组边界样例中识别出两项错误。示例因此不发布这个候选。修正后四组都通过。脚本再执行 `diff` 和 `promote`，用单独进程核验新目录和保留的旧声明，最后从两个配置独立读取第五组输入。这些额外检查由实验脚本执行。普通 `promote` 只核对已审核的清单差异。

发布目录里的旧声明仍依赖原文件和解释器，请保留它们。用 `current.json` 和 `rollback.json` 可分别试用新版与原版。示例不会替你更改 MCP 客户端设置。

## 运行器与限制

本地预览用 [ast.parse](https://docs.python.org/3/library/ast.html#ast.parse) 读取语法树，不执行装饰器、参数默认值或注解。标准库另按[可验证签名](python-library.md#标准库范围)筛选。

[运行器](../../src/python/engine.ts)为每次调用创建一个独立进程，复核来源和签名后，[固定的桥接程序](../../src/python/engine-worker.ts)才编译选中的函数体，并用 [types.FunctionType](https://docs.python.org/3/library/types.html#types.FunctionType) 和受限的内置名称创建函数。用户模块没有导入阶段。任务的参数通过标准输入以 JSON 数据传递，保持原有顺序，不插入 Python 源码、表达式或命令行。

### 可审阅的文件格式

可参考[两参数示例](#换成自己的程序)或[工位试算模块](../../examples/python/desk.py)。

- 提供一个 UTF-8 的普通 `.py` 文件，上限 64 KiB。拒绝符号链接、可被所有人写入的文件、重复的顶层名称和无效编码。允许开头有模块文档字符串，随后只接受函数定义。最多 64 个定义，语法树最多 4096 个节点。
- 可用函数是公开、无装饰的同步顶层 `def`。支持 1 至 3 个必填位置参数，可带 `/`。每个参数都要直接标注 `str`、`int`、`float` 或 `bool`。不支持默认值、仅关键字参数、可变参数、泛型和字符串注解。返回注解不参与判断。函数名、参数名和字段名都使用以字母开头的 ASCII 标识符，上限 63 个字符，排除保留名。
- 支持普通局部变量赋值、算术、比较、布尔判断、`if`、切片、索引、有限的 f-string、`return` 和显式抛错。可用的计算内置函数有 `str`、`int`、`float`、`bool`、`len`、`abs`、`min`、`max` 和 `round`，以及少量固定方法，如 `strip`、`upper`、`split`、`replace`、`zfill` 和字典的 `get`。
- 文件内不支持导入、循环、推导式、类、跨函数调用或动态表达式执行。未通过语法和签名筛选的函数不会列为候选。即使函数出现在预览里，运行时仍会检查实参、计算边界和最终结果。

参数超出声明的输入范围，或函数抛出 `ValueError`、`TypeError`、`IndexError`、`ArithmeticError` 及其子类时，运行器向学习器返回 `null`。程序错误、摘要变化、结果不合规、超时或异常输出会终止计算，避免用一次运行故障排除竞争候选。

### 进程限制与复现

- 仅搜索固定安装位置的 Python 3。使用 [Python 命令行选项](https://docs.python.org/3/using/cmdline.html) `-I -S -B -X utf8 -c`，禁用 shell，不继承用户设置的 Python 搜索路径或用户站点包。每次调用使用独立临时目录，结束后删除，工作目录不包含用户源码或参数文件。
- `sourceDigest` 绑定原始文件字节或被选标准库模块的文件字节，`programDigest` 绑定解释器入口文件，`bridgeDigest` 绑定固定桥接程序与隔离进程加载的运行时文件。执行前后复核。解释器、已加载的库文件或现有字节码缓存变更时可能需要重新审核。
- 每个进程最多运行 4 秒，输入最多 768 KiB，标准输出与错误流各限 256 KiB，错误不回显原文。使用 [resource.setrlimit](https://docs.python.org/3/library/resource.html#resource.setrlimit) 将 CPU 时间限制为 2 秒，并限制普通文件写入及核心转储。Linux 另设 256 MiB 地址空间限制，macOS 上没有等价的硬内存上限。
- 摘要未覆盖所有动态库。请保留可信的解释器和依赖，版本改变后重新核对。

[运行器测试](../../test/python-engine.test.mjs)自动探测本机 Python。若要求缺失解释器也算失败，在项目根目录运行以下命令。

```sh
ANY2MCP_PYTHON_TEST=1 node --test --test-concurrency=1 test/python-engine.test.mjs test/python.test.mjs
```
