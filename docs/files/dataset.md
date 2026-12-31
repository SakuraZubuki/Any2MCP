# 把结构化文件变成查询工具

若已有几条正确答案，可[从示范推断键列和返回列](dataset-examples.md)，或[直接生成完整的查询任务](../workflows/lesson.md)。

这里演示 CSV、TSV 与 JSON 数组。另见[单表 ODS](ods.md)、[单表 XLSX](xlsx.md)和 [SQLite 快照](sqlite.md)。

`learn-dataset` 从一份已审阅的本地数据文件生成只读 MCP 工具。调用方提供一个精确的 `key`，工具返回唯一匹配行中预先选择的列。适合非敏感的小型目录、时刻表或公开代码表。

也支持可信的[单表 SQLite 离线快照](sqlite.md)和[简单的 XLSX 工作簿](xlsx.md)。[四步配送实验](../workflows/warehouse.md)示范如何把多列结果交给不同的下游操作。如果保留了旧表并且列结构没变，可[更新已有任务中的数据快照](../workflows/portfolio.md)。

## 先运行演示

在仓库根目录安装依赖后执行 `npm run dataset`。[示例](../../examples/dataset/demo.mjs) 先查出包含逗号、引号和换行的中文导览备注，再执行[三个步骤](../../examples/dataset/visit.json)组成的工作流。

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

| 项目 | 要求 |
| --- | --- |
| 通用 | UTF-8，可含 BOM。扩展名为 `.csv`、`.tsv` 或 `.json` 的本机普通文件，拒绝符号链接和非普通文件。每份至多 512 KiB |
| 数据形状 | 2 至 2048 条记录，2 至 64 列。表头最多 120 个 UTF-16 代码单元，键 1 至 256，单元格最多 4096 |
| CSV 与 TSV | 首行为表头，分隔符分别为逗号和制表符。支持双引号包围的分隔符、换行和转义双引号。行宽必须一致。文本不会自动转为数字或日期 |
| JSON | 顶层为扁平对象数组。每行字段集合相同，按首条记录的属性顺序排列。同一列的值类型一致，可用字符串、布尔值和有限数字。拒绝重复属性、嵌套对象、数组单元格、`null` 和超出安全整数范围的整数。数字遵循 JavaScript 数值精度，精确编号请用字符串 |

## 用公开文件复现

[美国环保署 AQS 计量单位表](https://aqs.epa.gov/aqsweb/documents/codetables/units.html) 提供 [units.csv 下载](https://aqs.epa.gov/aqsweb/documents/codetables/units.csv)。下载并审阅这份公开 CSV 后，把本地副本的实际文件名交给[检验脚本](../../examples/dataset/epa.mjs)。脚本只读取明确传入的文件，不联网。

```sh
npm run build
node examples/dataset/epa.mjs /path/to/units.csv
```

本机实测时，该快照有 136 条记录，原始文件摘要为 `b8bbd6a16dde2b76c99a36d3af9096050023fd75d81d29abd7cb9e038446a9d8`。用 `Unit Code` 作键、`Units` 作输出，两个独立 MCP 查询分别验证了 `007` 和 `011`。数据发布方可能更新文件，脚本会报告所用副本的摘要和记录数。

项目的[专项测试](../../test/dataset.test.mjs) 不依赖网络，运行 `npm run build` 和 `node --test test/dataset.test.mjs` 即可。实现参考 [csv-parse 同步 API](https://csv.js.org/parse/api/sync/)、[CSV 格式说明 RFC 4180](https://www.rfc-editor.org/rfc/rfc4180) 和 [JSON 规范 RFC 8259](https://www.rfc-editor.org/rfc/rfc8259)。
