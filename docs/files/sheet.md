# 从一张 XLSX 模板学习可复算的工具

适用于重复填写的整数计算表，例如装箱、排班和印刷。准备一份已审阅的本地模板和 3 至 8 条独立业务示范。你给出字段名和答案，学习器找出字段和列之间的对应关系。它不会打开原工作簿的应用窗口，也不会在原文件里填数。

| 目标 | 入口 |
| --- | --- |
| 手动演示列含义和补充示范 | [灯具租赁窗口](sheet-desk.md) |
| 一份 CSV 加两份工作簿 | [考场与监考排班](sheet-demo.md) |
| 从本机网页查询人数，再用两份工作簿排班 | [网页登记表](sheet-demo.md#网页登记表) |
| 运行独立的计算模板 | [综合工具库](sheet-library.md) |
| 只需按键查找已有数据 | [XLSX 数据集](dataset.md#xlsx) |

## 在自己的表上运行

使用 Node.js 20.19+ 和 npm。静态检查只用项目依赖。复算需要 macOS、可用的 `sandbox-exec` 和经过审阅的本机 LibreOffice Calc，安装检测与[固定运算](calc.md)共用。必要时设置 `ANY2MCP_SOFFICE` 指向实际应用包内 `Contents/MacOS/soffice` 的绝对路径。

以下命令可以用仓库样例复现。换成自己的工作簿时，另备示范文件。

```sh
npm ci --ignore-scripts
npm run build
mkdir -p .any2mcp
OUT=$(mktemp -d .any2mcp/rooms.XXXXXXXX)
BOOK="$OUT/rooms.xlsx"
node --input-type=module - "$BOOK" <<'JS'
import { seating } from './examples/sheet/templates.mjs'
await seating(process.argv[2])
JS
node dist/cli.js inspect-sheet "$BOOK"
```

查看 `columns` 中每列的类型、直接引用 `dependsOn` 和向上追溯到的全部数字列 `inputColumns`。`cached` 是存有缓存的公式单元格数量。`conflicts` 标出缓存与整数计算不符的位置。用 `--show-examples` 可查看表头、数字、公式和缓存原文，含私有数据时请保留在本机。这里还没有运行 LibreOffice。

核对 `sourceDigest` 与材料来源，用下列命令输入核对过的摘要。仅在同一终端中继续操作。[示范文件](../../examples/sheet/seating.json)的四组样例包含两个输入 `students`、`capacity` 和两个答案 `spare`、`rooms`。最后一组保留到映射唯一后才检查。

```sh
printf '已核对的 sourceDigest > '
read -r PIN
node dist/cli.js learn-sheet "$BOOK" --pin "$PIN" --name seating \
  --examples examples/sheet/seating.json --confirm-sheet --tools "$OUT/tools"
node dist/cli.js call seating '{"students":"75","capacity":"24"}' \
  --tools "$OUT/tools" --allow-sheet "$BOOK" --allow-sheet-tool seating --only seating
node dist/cli.js config --tools "$OUT/tools" --allow-sheet "$BOOK" \
  --allow-sheet-tool seating --only seating > "$OUT/mcp.json"
```

75 人、每室 24 座，应使用 4 间教室，空余 21 座。消费者配置只有 `seating`，另一个客户端可以从不同工作目录调用。`--allow-sheet` 批准特定文件，`--allow-sheet-tool` 批准工具名，两者都需要。`--allow-calc`、`--allow-office`、`--allow-dataset` 都不能替代这两个授权。该工具没有写权限。

## 在候选之间提问

学习器尝试将 1 至 3 个输出字段分配给互不重复的公式列。所选公式依赖的全部原始数字列，必须与 1 至 4 个输入字段一一对应。只枚举这组对应关系。表头不作为正确答案的依据。其他计算列和未参与的输入不进入公开接口。每条示范的输入字段和输出字段集合须保持一致，不能重复使用同一输入。

- 没有解释符合训练时返回 `SHEET_NO_MATCH`。留出值答错返回 `SHEET_HOLDOUT_FAILED`。
- 剩余多种解释时返回 `SHEET_AMBIGUOUS`，同时列出有分歧的字段和候选列。若另有凭证证明某列含义，可追加 `--bind capacity=A`。参数可重复，同名输入和输出不能用这种方式绑定。
- 需要补充示范时运行 `compare-sheet`。保持与学习时相同的文件、示范、摘要及绑定。该命令不发布工具。

```sh
node examples/sheet/review.mjs --out .any2mcp/sheet-review
```

[复验脚本](../../examples/sheet/review.mjs)先保留两条训练和一条验收。2 间考场需要 5 人，3 间需要 7 人。此时 D 和 E 列都符合。它以如下方式提问，其中 `REVIEW_PIN` 取自 `before-preview.json`。

```sh
node dist/cli.js compare-sheet .any2mcp/sheet-review/before.xlsx \
  --pin "$REVIEW_PIN" --examples .any2mcp/sheet-review/uncertain.json \
  --confirm-sheet --show-examples
```

每次只调整某个训练输入中的一个整数，分别加一或减一，排除越界、重复、已用过的输入和任一解释算不出的情况。选择能使最大同答案分组最小的输入，平局优先区分更多组。最多对 48 种解释提问。这里找到了 4 间考场。Calc 同时重算两种解释，分别是 9 和 10 人。默认只列出不同的映射与分组大小，显式请求 `--show-examples` 才输出输入和预测。

**预测不能代替业务答案。** 样例独立规定超过 3 间时多加一名巡视员，实际需要 10 人，因此在训练区加入这条新答案，继续保留最后的 7 间考场验收。`unresolved` 表示相邻输入不足以区分候选，例如乘法的交换律。此时可以补一个不同含义的输出，或用已经核实的列绑定。

## 在改版后重新学习

`learn-sheet` 可用 `--previous` 引用旧清单，在新目录学习已经重新审阅的工作簿。名称、字段名、逐条示范及其顺序必须与旧版一致。脚本保留了两种改版材料。

| 版本 | 观察 | 处理 |
| --- | --- | --- |
| `changed.xlsx` | 巡视阈值从 3 移到 2。表内 16 个缓存值均与原版相同 | 3 间考场的示范失败。拒绝替换。试着把原示范改成 8 人又会触发 `SHEET_PREVIOUS` |
| `moved.xlsx` | 输入从 A 移至 D，答案从 E 移至 C。缓存 C4 有误 | 重新复算后通过同一组示范。六间考场和十四间考场分别验证出 14 和 30 人。旧目录继续可用 |

`previous.mappingChanged` 和 `previous.graphChanged` 分别报告映射和计算结构是否变化。通过相同示范只说明现有覆盖范围内兼容。核对原始规则、边界样例和新配置后再迁移。对已经发布的[多工具任务](../maintenance/refresh.md)还需按任务的独立样例复验。

## 支持范围与运行方式

- 详见[静态读取规则](#静态读取规则)。单个可见工作表，首行文本表头，1 至 32 条完整数据行。2 至 16 列，其中原始数字列 1 至 6 列，公式列 1 至 10 列。各行按相同结构填写。行内引用可以向前或向后，允许固定列如 `$A2`，不允许跨行、循环引用或外部引用。
- [公式语法](../../src/sheet/formula.ts)支持整数、括号、负号、四则运算、`ABS`、`MIN`、`MAX`、`SUM`、简单比较的 `IF` 以及精度为零的 `ROUND`、`ROUNDUP`、`ROUNDDOWN`。聚合可引用同行连续范围。除法需整除，直接作为取整函数的表达式时可有余数。公式最多 256 个字符、96 个词法单元，聚合展开后最多 16 个参数。复杂样式、日期、文本运算、跨表公式、宏、脚本和动态函数均不支持。
- 输入与答案均为规范的十进制整数字符串。输入与常量绝对值不超过 999999，结果和整数中间值绝对值不超过 999999999999。拒绝负零、前导零、加号、小数和科学计数法。没有自动施加库存、容量等具体业务约束。
- [独立整数计算](../../src/sheet/grid.ts)根据解析树检查公式，再将允许的运算序列化为临时 OpenFormula。程序不会把 XLSX 文件、原始公式字符串、表头或缓存答案直接交给 Calc。只在已授权、可信的非敏感材料上使用。临时表使用单独的用户目录和禁网策略，无法提供完整的操作系统隔离。
- 学习时复算全部原始数字行与训练数据，再单独计算留出。每次调用重新核对源文件、引擎、程序与注册表摘要，临时表包含一条原始见证行和新输入。所有输出和中间列逐格校验，任一不一致即停止。清单只存摘要、字段和列号等证据，不含原始表格和示范值。请保留原件、示范和含路径的客户端配置。

## 静态读取规则

[模板读取器](../../src/dataset/xlsx.ts)从经过审核的工作簿字节中提取表头、整数、公式原文和可选的缓存结果。这个步骤完全在 Node 内存中完成，不启动办公软件，不计算公式，不写出包内部件。普通[数据集查询](dataset.md#xlsx)仍拒绝含公式的工作簿，即使公式已有缓存。

例如 `A2`、`B2` 分别为 19 和 10，`C2` 的 XML 是 `<c r="C2"><f>A2*B2</f><v>190</v></c>`。`readTemplate(bytes)` 保留字符串 `{"formula":"A2*B2","cache":"190"}`。缺少 `<v>` 或写作 `<v/>` 时省略 `cache`，`<v>0</v>` 则保留 `"0"`。缓存可能过期，学习时须重新计算。

- 沿用[工作簿容器校验](../../src/dataset/opc.ts)。文件最多 512 KiB，解压后合计最多 4 MiB。只接受一个可见工作表，禁止额外部件、外部关系、宏、DTD、隐藏行列、合并、筛选与非默认单元格样式。
- 从 A1 开始连续填满矩形。支持内联与共享字符串表头，保留原始文本，拒绝空名、归一化后重名和已知敏感字段。
- 表体仅接受数字单元格，类型为 `n` 或省略。普通数值范围为 −999999 至 999999，缓存值最多 12 位十进制数字，均可带负号。拒绝前导零、负零、加号、空白、小数、科学计数法、数字文本、布尔值和错误值。
- 单元格可以有一个直接子元素 `<f>`，随后至多一个 `<v>`。公式按 XML 解码后原样保留，包括空格和大小写，长度为 1 至 256 个 UTF-16 码元。拒绝空白公式、开头的等号、公式属性或子元素，以及共享公式和数组公式标记。表头与工作簿其他位置不得出现公式。
- 此接口只提取结构。公式使用的函数、引用、运算、跨行行为和输入输出列数量由计算模块进一步限制。请勿把提取出的字符串直接交给表达式执行器。

### 用两种写入器复现

[openpyxl 的公式说明](https://openpyxl.readthedocs.io/en/stable/simple_formulae.html)指出写入时不会计算公式。[XlsxWriter 的缓存说明](https://xlsxwriter.readthedocs.io/working_with_formulas.html#formula-results)说明默认写入 0，也可提供指定结果。本机用 openpyxl 3.1.5 和 XlsxWriter 3.3.5 验证了上面的单行模板。前者写入内联表头和空缓存，后者写入共享字符串表头并显式设置缓存 190。两份工作簿均在内存中生成。

安装项目开发依赖后，运行以下命令。默认测试使用项目自带的合成夹具。

```sh
npm run build
node --test test/sheet-read.test.mjs test/xlsx.test.mjs
```

如果 `python3` 可导入 `openpyxl` 和 `xlsxwriter`，以下命令会额外启用独立写入器的测试。Python 只用于生成测试文件。

```sh
ANY2MCP_XLSX_REFERENCE=1 node --test test/sheet-read.test.mjs test/xlsx.test.mjs
```
