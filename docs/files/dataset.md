# 把结构化文件变成查询工具

`learn-dataset` 从一份已审阅的本地数据文件生成只读 MCP 工具。调用方提供一个精确的 `key`，工具返回唯一匹配行中预先选择的列。适合非敏感的小型目录、时刻表或公开代码表。

- [CSV、TSV 和 JSON](#先运行演示) · [XLSX 和 ODS](#单表工作簿) · [SQLite 离线快照](sqlite.md)
- 有几条正确答案时，可以[从示范推断键列和返回列](dataset-examples.md)，或[直接生成完整查询任务](../workflows/lesson.md)。
- [四步配送实验](../workflows/warehouse.md)示范如何把多列结果交给不同的下游操作。如果保留了旧表并且列结构没变，可[更新已有任务中的数据快照](../workflows/portfolio.md)。

## 先运行演示

在仓库根目录安装依赖后执行 `npm run build && node examples/dataset/demo.mjs`。[示例](../../examples/dataset/demo.mjs) 先查出包含逗号、引号和换行的中文导览备注，再执行[三个步骤](../../examples/dataset/visit.json)组成的工作流。

| 读取文件 | 输入 | 选定输出 |
| --- | --- | --- |
| [展品目录 CSV](../../examples/dataset/works.csv) | 展品编号 `002` | 展厅代码 `H-20` |
| [展馆 TSV](../../examples/dataset/halls.tsv) | `H-20` | 馆名 `西馆` |
| [开放信息 JSON](../../examples/dataset/visits.json) | `西馆` | `false` 和 `0` 两个字符串 |

演示使用真实 stdio MCP 进程，执行后删除临时工具目录。要保留自己的清单，可以逐条学习并调用。

```sh
npm run build
tools=$(mktemp -d)
node dist/cli.js learn-dataset examples/dataset/works.csv --name work_notes \
  --key 编号 --column 展品 --column 导览备注 --tools "$tools"
node dist/cli.js call work_notes '{"key":"001"}' --tools "$tools" \
  --allow-dataset examples/dataset/works.csv --only work_notes
```

预期输出如下，备注中引号内的换行会保留。

```json
{
  "value_1": "潮汐线",
  "value_2": "入口, 第一展柜\n标签为\"海岸\""
}
```

## 选择键与输出列

- 用 `--key` 指定表头。程序对整列检查非空性、长度和唯一性。省略 `--key` 或传 `--key auto` 会自动选择。
- 自动模式优先检查 `id`、`编号`、`編號`、`标识符` 或 `識別碼`。出现多个优先列时要求明确指定。优先列不合格时停止。没有优先列时，仅在恰好一列满足键要求时自动选择。
- 表头按 Unicode NFKC 规范化，忽略大小写及首尾空白，内部连续空白视作一个空格。规范化后重名会被拒绝。实际键值按 NFC 规范化后精确比较，区分大小写并保留前导零。键不能有首尾空白、控制字符或格式控制符。`"001"` 和 `"1"` 对应不同的键。
- 多次使用 `--column` 选择并排列返回列。只选一列时返回 `value`，多列时依次返回 `value_1`、`value_2` 等。未指定时按源顺序返回除键列以外的所有列。不能重复选列或把键列也作为输出。输出超过 16 列时，请显式缩小范围。
- 报告中的 `keyColumn` 和 `selected` 都从 1 开始计数。`automatic` 表示是否自动选键。生成的清单仅记录格式、内容摘要、行列数、列序号和工具接口，不含原表头、源路径或样例值。

## 授权和文件变化

`--allow-dataset <file>` 明确批准一份本地文件，可以重复。服务启动时将获批文件按原始字节的 SHA-256 摘要和格式匹配到清单。只在内存中保留路径。每次调用重新打开文件，重新校验摘要、表结构和键，文件变化后原连接也会停止提供结果。请先复核新版数据，再学习到新目录中。仅改变换行或 BOM 同样会改变摘要。

相同内容、相同格式的副本可以替换原路径。同一进程不接受两份摘要相同的授权。一个文件可能对应多个投影工具，可用 `--only` 限定允许调用的工具名。输入无法指定文件、列号、过滤表达式或任意代码。

请只批准非敏感数据。即使没有选中相关列，常见的密码、凭据、个人联系方式、证件号等敏感表头也会阻止学习。表头检查依赖命名规则，可能误判或漏掉未标注的内容。审批前仍需人工检查整个文件。输出中的文本应作为普通数据处理。

## 格式和上限

下表适用于 CSV、TSV 和 JSON。

| 项目 | 要求 |
| --- | --- |
| 通用 | UTF-8，可含 BOM。扩展名为 `.csv`、`.tsv` 或 `.json` 的本机普通文件，拒绝符号链接和非普通文件。每份至多 512 KiB |
| 数据形状 | 2 至 2048 条记录，2 至 64 列。表头最多 120 个 UTF-16 代码单元，键 1 至 256，单元格最多 4096 |
| CSV 与 TSV | 首行为表头，分隔符分别为逗号和制表符。支持双引号包围的分隔符、换行和转义双引号。行宽必须一致。文本不会自动转为数字或日期 |
| JSON | 顶层为扁平对象数组。每行字段集合相同，按首条记录的属性顺序排列。同一列的值类型一致，可用字符串、布尔值和有限数字。拒绝重复属性、嵌套对象、数组单元格、`null` 和超出安全整数范围的整数。数字遵循 JavaScript 数值精度，精确编号请用字符串 |

## 单表工作簿

`node examples/xlsx/demo.mjs` 和 `node examples/ods/demo.mjs` 分别通过 stdio MCP 查询临时生成的展品和零件目录。两者均在 Node 内存中读取已审核的静态表。若需要计算公式，见 [XLSX 计算模板](sheet.md)。

要保留文件并比较两种格式，在仓库根目录运行以下示例。[XLSX 写入器](../../examples/xlsx/workbook.mjs)和 [ODS 写入器](../../examples/ods/workbook.mjs)使用开发依赖 `yazl`，只创建新文件。

```sh
npm run build
work=$(mktemp -d)
for format in xlsx ods; do
  node --input-type=module - "$work" "$format" <<'JS'
const [work, format] = process.argv.slice(2)
const { writeWorkbook } = await import(`./examples/${format}/workbook.mjs`)
await writeWorkbook(`${work}/catalog.${format}`, [
  ['编号', '展品', '重量克', '可借'],
  ['001', '亭与桥', 1220, true],
  ['002', '月光与海岸', 450.5, false],
  ['003', '秋日', 1050, true],
])
JS
  node dist/cli.js learn-dataset "$work/catalog.$format" --name item_details \
    --key 编号 --column 展品 --column 重量克 --column 可借 --tools "$work/$format"
  node dist/cli.js call item_details '{"key":"002"}' --tools "$work/$format" \
    --allow-dataset "$work/catalog.$format" --only item_details
done
```

两次都应得到 `{"value_1":"月光与海岸","value_2":"450.5","value_3":"false"}`。两种格式遵循相同的[选列](#选择键与输出列)和[授权规则](#授权和文件变化)。重新保存即使只改变文档属性也可能触发 `DATASET_CHANGED`。更新已有工作流用 `refresh --replace-dataset` 并批准新旧快照，列顺序改变时另需 `--allow-column-reorder`。

只接受从首行首列起的连续矩形、可见单表。首行必须是纯文本表头，2 至 64 列，另有 2 至 2048 行数据，含表头最多 65,536 个单元格。隐藏、合并、筛选、缺失单元格、公式及其缓存结果都不支持。审核时请检查整张表和附加元数据。支持的导出子集如下。

### XLSX

按 [ECMA-376](https://ecma-international.org/publications-and-standards/standards/ecma-376/) 和微软的 [SpreadsheetML 工作簿结构](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/structure-of-a-spreadsheetml-document)检查包内的内容类型与关系。当前仅支持常见的 2006 命名空间、固定工作簿位置 `xl/workbook.xml` 和一个[可见工作表](https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.spreadsheet.sheetstatevalues) `xl/worksheets/sheet1.xml`。

| 内容 | 读取规则 |
| --- | --- |
| 表区 | 行号、单元格坐标、列顺序和声明范围须一致 |
| 文本 | 支持 `inlineStr` 和[共享字符串表](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/working-with-the-shared-string-table)。保留中文、换行、首尾空格和文本编号的前导零。拒绝富文本、歧义转义、无效索引和未使用的共享字符串。表头必须是文本 |
| 数值 | 支持通用格式十进制数及科学计数法。从原始十进制位直接展开，去掉末尾无意义的小数零。最多 15 位有效数字、15 位整数、308 位小数。长编号应存为文本。写入前已经丢失的精度无法恢复 |
| 布尔 | 按[单元格类型](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/how-to-retrieve-the-values-of-cells-in-a-spreadsheet)把布尔单元格中的 `0`、`1` 转为 `false`、`true`。普通数字中的 `0`、`1` 仍是数字字符串 |
| 格式 | 仅支持默认样式。拒绝日期、货币、百分比等自定义显示格式、错误值、公式及其缓存结果。文本单元格中以 `=` 开头的内容保持普通文本，不参与计算 |
| 大小 | 本地普通文件最多 512 KiB，拒绝符号链接。ZIP 最多 10 项，展开后合计最多 4 MiB。共享字符串按实际引用展开的表格值合计最多 4 MiB。单元格最多 4096 个 UTF-16 代码单元 |
| 文件包 | 仅接受存储或 Deflate 压缩的常规包。逐项核对文件名、长度和 CRC，拒绝加密、ZIP64、数据描述符、额外部件、宏、嵌入对象、外部关系、链接、DTD、处理指令与 XML 注释。每份 XML 最多 160,000 个元素、24 层和每元素 40 个属性 |

### ODS

文件包校验参照 [OASIS OpenDocument 1.4 第 2 部分](https://docs.oasis-open.org/office/OpenDocument/v1.4/os/part2-packages/OpenDocument-v1.4-os-part2-packages.html)。工作表、重复行列、可见性及值类型参照[第 3 部分](https://docs.oasis-open.org/office/OpenDocument/v1.4/os/part3-schema/OpenDocument-v1.4-os-part3-schema.html)。读取器只接受常见命名空间前缀、声明为 1.2、1.3 或 1.4 的简单导出子集。

| 项目 | 读取范围 |
| --- | --- |
| 表区 | 重复行列先限制计数再展开 |
| 值 | 单段纯文本，可含显式空格、制表符、换行和前导零。支持显式空单元格、布尔值以及最多 15 个数字的普通十进制数。数字的显示文本必须等于存储值。布尔显示须为 `TRUE` 或 `FALSE`，返回小写字符串。文本中的 `=` 不会被解释成公式 |
| 样式 | 限简单可见的行高、列宽、工作表和默认或纯文本样式。拒绝公式及缓存结果、日期、货币、百分比、条件样式、富文本、命名表达式和未知样式引用 |
| 字节 | 只读本地普通文件，拒绝符号链接。文件上限 512 KiB，ZIP 展开总量和重复展开后的值各限 4 MiB，单元格最多 4096 个 UTF-16 代码单元 |
| ZIP | 首项必须是原样存储的 `mimetype`。最多 9 项，核对清单、名称、偏移、长度、CRC 和 Calc 使用的带签名数据描述符。拒绝加密、ZIP64、额外成员、宏、对象和脚本。允许默认元数据、样式、空配置目录及 PNG 缩略图。缩略图不解码 |
| XML | 按 UTF-8 严格解析。每份 XML 最多 160,000 个元素、24 层和每元素 96 个属性。拒绝 DTD、处理指令、CDATA、注释、外部链接和未识别的文档结构 |

### 工作簿复验

用 `npm run build && node --test test/xlsx.test.mjs test/ods.test.mjs` 检查两种格式。下面两项可选，各自只使用合成数据。

- [XLSX 对照](../../examples/xlsx/reference.py)需 `python3` 安装 [openpyxl](https://openpyxl.readthedocs.io/en/stable/tutorial.html) 和 [XlsxWriter](https://xlsxwriter.readthedocs.io/worksheet.html)。已用 3.1.5 和 3.3.5 分别复核内联和共享字符串、中文、前导零、换行、尾部空格、小数和布尔值。
- [ODS 对照](../../examples/ods/reference.mjs)在 macOS 上使用 `/usr/bin/sandbox-exec` 禁网和临时配置，按 [CSV 导入参数](https://help.libreoffice.org/latest/en-US/text/shared/guide/csv_params.html)和 [calc8 过滤器](https://help.libreoffice.org/latest/en-US/text/shared/guide/convertfilters.html)启动本机可信的 LibreOffice。已用 LibreOfficeDev 26.8 的导出文件通过 MCP 核对中文、前导零、小数和整数。

```sh
ANY2MCP_XLSX_REFERENCE=1 node --test test/xlsx.test.mjs
ANY2MCP_ODS_REFERENCE=1 node --test test/ods.test.mjs
```

## 用公开文件复现

[美国环保署 AQS 计量单位表](https://aqs.epa.gov/aqsweb/documents/codetables/units.html) 提供 [units.csv 下载](https://aqs.epa.gov/aqsweb/documents/codetables/units.csv)。下载并审阅这份公开 CSV 后，把本地副本的实际文件名交给[检验脚本](../../examples/dataset/epa.mjs)。脚本只读取明确传入的文件，不联网。

```sh
npm run build
node examples/dataset/epa.mjs /path/to/units.csv
```

本机实测时，该快照有 136 条记录，原始文件摘要为 `b8bbd6a16dde2b76c99a36d3af9096050023fd75d81d29abd7cb9e038446a9d8`。用 `Unit Code` 作键、`Units` 作输出，两个独立 MCP 查询分别验证了 `007` 和 `011`。数据发布方可能更新文件，脚本会报告所用副本的摘要和记录数。

项目的[专项测试](../../test/dataset.test.mjs) 不依赖网络，运行 `npm run build` 和 `node --test test/dataset.test.mjs` 即可。实现参考 [csv-parse 同步 API](https://csv.js.org/parse/api/sync/)、[CSV 格式说明 RFC 4180](https://www.rfc-editor.org/rfc/rfc4180) 和 [JSON 规范 RFC 8259](https://www.rfc-editor.org/rfc/rfc8259)。
