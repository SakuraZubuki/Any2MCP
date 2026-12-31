# 把可信的 Python 计算函数接到 MCP

假设你有几份版本不同的计算代码，知道原始输入与正确结果，却不知道该调用哪一个函数、参数顺序或返回值的位置。可以先预览源码中的公开签名，选出准许试算的函数，再用示范选出唯一的调用方法。使用时只给 MCP 业务字段。程序名、代码路径、候选选择和返回值投影都留在本机。

| 目的 | 入口 |
| --- | --- |
| 交互式教学和试算 | [海报裁切窗口](python-desk.md) |
| 联合计算函数、日历、CSV | [共享工位实验](python-demo.md) |
| 批量学习并导出每项的独立权限 | [20 项标准库示例](python-library.md) |
| 检查语法、依赖和运行边界 | [Python 运行器](python-engine.md) |

所有命令从已执行 `npm ci --ignore-scripts` 和 `npm run build` 的仓库根目录运行。只使用可信程序和非敏感输入。Python 进程以当前用户身份运行，未提供操作系统级沙箱。

## 一次学习

```sh
CLI=dist/cli.js
node "$CLI" inspect-python examples/python/desk.py
```

预览列出可选函数、声明行号、参数类型、程序版本和摘要。审核模块内容，复制 `sourceDigest` 填入下面的 `DIGEST`。候选开关可重复使用。目录中已有同名声明会停止保存。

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

预期结果为 `{"debit":"1100","served":"11"}`。`--allow-python` 指定实际来源，`--allow-function` 使用学习后的 MCP 工具别名。`config` 将所选目录的摘要放进 `--pin`。单个声明的 `fingerprint` 用于后续重学时识别基线。二者含义不同。学习和预览都不会自动给运行时授权。

## 示例格式和推断规则

[示范文件](../../examples/python/desk.json)是由 `input`、`output` 对象组成的数组。每组字段相同，输入组合不能重复。总计 3 至 12 组，训练部分的每个输入和输出至少出现两个不同值。声明支持 1 至 3 个参数和 1 至 4 个公开输出。

- 所有值在 MCP 端均使用字符串。整数为规范十进制，绝对值小于一百万。浮点数允许最多六位整数和六位小数，不接受科学计数法、负零或前导零。布尔值用 `true`、`false` 两个字符串。非空文本上限 4096 个 UTF-16 码元。
- 以输入类型过滤参数排列，逐个调用最多八个候选函数。标量用 `value` 表示，元组按从零开始的下标标记，字典按键名标记。学习器按整列示范值匹配，每个输出只能选择一个来源，每个来源也只能使用一次。字段名本身不作为答案。
- 训练后留下两个可行方案会触发 `PYTHON_AMBIGUOUS`。先增加能区分它们的训练行。若参数天然可交换且已知业务含义，使用 `--bind rate=monthly` 明确约束。绑定会记录在清单里，不能通过最后一行消除歧义。没有可行方案时报告 `PYTHON_NO_MATCH`。
- 唯一方案要在新进程中核对最后一行并重放第一行。声明绑定源码、解释器、桥接程序、候选签名、示范摘要、参数和完整结果结构。原始示范与源码路径不在声明中。摘要仍可能暴露可枚举的低熵值。运行时连未公开字段的结构变化也会使调用失败。

## 批量审核与生成

```sh
npm run python-library -- --out .any2mcp/functions
```

可编辑生成的 `python-plan.json`，内容形如 `{"version":1,"tools":[...]}`。每项含 `name`、`snapshot`、`candidates`、`examples`。可选的 `bind` 是与命令行相同的绑定字符串数组。`snapshot` 对应预览过的 `sourceDigest`。计划没有程序路径。所有引用的模块均需单独授权，不能遗漏或多给。

```sh
node dist/cli.js preview-python-kit .any2mcp/functions/python-plan.json \
  --allow-python stdlib:math --allow-python stdlib:calendar \
  --allow-python stdlib:colorsys --allow-python stdlib:unicodedata
```

检查计划中的程序、输入、候选和报告中的估计次数，再使用 `learn-python-kit` 代替 `preview-python-kit`，保持其余参数并追加 `--expect-plan 已审核的计划摘要 --confirm-python --out .any2mcp/approved`。目标目录必须不存在，父目录必须存在。上限为八个来源、32 项工具和 1024 次函数试算预算，预算包括留出验收和首行回放。提交之前再次核对所有来源，整批通过才发布清单。使用 `export-profiles` 可按工具拆分授权。

## 将函数示范直接放进工作流项目

`generate` 的 `sources` 可以包含 `kind` 为 `python` 的来源，使用 `name`、`snapshot`、`candidates` 和 `examples`。与预先学好的 `catalog` 来源不同，运行方还得分别批准每个候选。下面生成一个不使用已有工具目录的项目。项目有两层独立示范，每层都有自己的最后一组验收。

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

这里 `DIGEST` 沿用前面已审阅的值。`refresh` 同样要求授权并验证原始示范摘要。候选试算授权不会传给已部署的客户端。完整命令测试见[生成与刷新用例](../../test/python.test.mjs)。

## 更换实现和回滚

```sh
node examples/python/upgrade.mjs --out .any2mcp/revision
```

[升级实验](../../examples/python/upgrade.mjs)用 `learn-python --previous 旧清单 --pin 旧工具指纹` 对照新模块学习。每个新版都必须提供自己的源码摘要。原场景使用 `prorate(monthly,days,start)` 返回字典，新场景改用 `estimate(first,fee,span)` 返回元组。工具名、示范顺序、公开参数与字段的类型保持不变。更换实现时内部绑定可以重新推断。

两个新版都能通过原示范。第一版在月末当天启用时会漏算一天，独立的 `verify` 在四组边界样例中识别出两项错误。示例因此不发布这个候选。修正后四组都通过。脚本再执行 `diff` 和 `promote`，用单独进程核验新目录和保留的旧声明，最后从两个配置独立读取第五组输入。仅有本实验脚本会主动执行这些额外的业务检查。普通 `promote` 校验审核的清单差异，无法判断业务含义是否正确。

发布目录里的旧声明仍依赖原文件和解释器，请保留它们。用 `current.json` 和 `rollback.json` 可分别试用新版与原版。示例不会替你更改 MCP 客户端设置。
