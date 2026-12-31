# 把单张 XLSX 表学成只读查询工具

适合把审核过的小型价目表、展厅目录或物料清单接入 MCP。第一行是表头，后续每行由一个唯一键定位。工具只接受一个字符串 `key`，按学习时指定的顺序返回各列的字符串值。整个读取过程都在 Node 内存中完成，无需启动 Excel、LibreOffice 或 Python。

## 先试一份合成目录

在已安装依赖的项目根目录运行 `npm run xlsx`。[演示](../../examples/xlsx/demo.mjs)临时生成三个展品的清单，学习编号查询，单独授权后通过真实 MCP 查询 `002`。结果包含展品“月光与海岸”、重量 `450.5` 克和可借状态 `false`。

如需保留工作簿和工具清单，可运行以下命令。[示例写入器](../../examples/xlsx/workbook.mjs)只新建文件，使用开发依赖 `yazl`，不会覆盖已有工作簿。

```sh
npm run build
work=$(mktemp -d)
node --input-type=module - "$work/catalog.xlsx" <<'JS'
import { writeWorkbook } from './examples/xlsx/workbook.mjs'
await writeWorkbook(process.argv[2], [
  ['编号', '展品', '重量克', '可借'],
  ['001', '亭与桥', 1220, true],
  ['002', '月光与海岸', 450.5, false],
  ['003', '秋日', 1050, true],
])
JS
node dist/cli.js learn-dataset "$work/catalog.xlsx" --name item_details \
  --key 编号 --column 展品 --column 重量克 --column 可借 --tools "$work/tools"
node dist/cli.js call item_details '{"key":"002"}' --tools "$work/tools" \
  --allow-dataset "$work/catalog.xlsx" --only item_details
```

输出为 `{"value_1":"月光与海岸","value_2":"450.5","value_3":"false"}`。选择一列时输出名为 `value`，多列时为 `value_1` 至 `value_16`。省略 `--key` 时复用[数据集的唯一键推断](dataset.md)。例如存在唯一的“编号”列时会优先验证该列，重复或空缺的键会阻止学习。

## 支持的表格

按 [ECMA-376](https://ecma-international.org/publications-and-standards/standards/ecma-376/) 和微软的 [SpreadsheetML 工作簿结构](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/structure-of-a-spreadsheetml-document)检查包内的内容类型与关系。当前仅支持常见的 2006 命名空间、固定工作簿位置 `xl/workbook.xml` 和一个[可见工作表](https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.spreadsheet.sheetstatevalues) `xl/worksheets/sheet1.xml`。

| 内容 | 读取规则 |
| --- | --- |
| 表区 | 从 A1 起连续矩形，2 至 64 列，表头以外 2 至 2048 行，含表头最多 65,536 个单元格。行号、单元格坐标、列顺序和声明范围须一致。拒绝缺失单元格、合并、隐藏行列、隐藏表、多表及自动筛选 |
| 文本 | 支持 `inlineStr` 和[共享字符串表](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/working-with-the-shared-string-table)。保留中文、换行、首尾空格和文本编号的前导零。拒绝富文本、歧义转义、无效索引和未使用的共享字符串。表头必须是文本 |
| 数值 | 支持通用格式十进制数及科学计数法。从原始十进制位直接展开，去掉末尾无意义的小数零。最多 15 位有效数字、15 位整数、308 位小数。长编号应存为文本。写入前已经丢失的精度无法恢复 |
| 布尔 | 按[单元格类型](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/how-to-retrieve-the-values-of-cells-in-a-spreadsheet)把布尔单元格中的 `0`、`1` 转为 `false`、`true`。普通数字中的 `0`、`1` 仍是数字字符串 |
| 格式 | 仅支持默认样式。拒绝日期、货币、百分比等自定义显示格式、错误值、公式及其缓存结果。文本单元格中以 `=` 开头的内容保持普通文本，不参与计算 |
| 大小 | 本地普通文件最多 512 KiB，拒绝符号链接。ZIP 最多 10 项，展开后合计最多 4 MiB。共享字符串按实际引用展开的表格值合计最多 4 MiB。单元格最多 4096 个 UTF-16 代码单元 |
| 文件包 | 仅接受存储或 Deflate 压缩的常规包。逐项核对文件名、长度和 CRC，拒绝加密、ZIP64、数据描述符、额外部件、宏、嵌入对象、外部关系、链接、DTD、处理指令与 XML 注释。每份 XML 最多 160,000 个元素、24 层和每元素 40 个属性 |

这是针对结构简单的导出文件的子集，部分办公软件保存的带扩展标记、表格样式或附加元数据的文件会被拒绝。建议用审核过的静态值单独导出纯数据表。格式检查不能保证所有文字在某个应用中都清晰可见，也不能识别所有敏感内容。只批准已审核的非敏感快照。即使 `--column` 排除了某一列，常见敏感表头仍会阻止学习。

## 授权与文件变化

清单保存格式 `xlsx`、原始文件摘要、行列数和列号。文件名、本地路径、工作表名、表头和样例内容不会写入这份清单。学习后需要用 `--allow-dataset` 独立批准快照。客户端无法传入文件、单元格范围、列号或表达式。

每次调用重新核对字节摘要。重新保存即使只改变了文档属性，也可能触发 `DATASET_CHANGED`。保留旧快照，审核并学习新副本，或对使用该表的已发布工作流执行 `refresh --replace-dataset` 并批准两份快照。列顺序发生变化时还需明确允许 `--allow-column-reorder`。工具不会自动切换文件。

## 独立导出器复验

运行 `npm run build && node --test test/xlsx.test.mjs` 执行纯 Node 用例。本机还使用 [openpyxl](https://openpyxl.readthedocs.io/en/stable/tutorial.html) 3.1.5 和 [XlsxWriter](https://xlsxwriter.readthedocs.io/worksheet.html) 3.3.5 分别生成相同合成数据。前者写入内联字符串，后者写入共享字符串。两种文件的中文、前导零、换行、尾部空格、小数和布尔值都得到逐字段复核。

若 `python3` 环境已安装这两个库，可额外执行以下命令。只有这两项交叉验证使用[独立导出脚本](../../examples/xlsx/reference.py)，脚本只向标准输出写入合成数据。

```sh
ANY2MCP_XLSX_REFERENCE=1 node --test test/xlsx.test.mjs
```
