# 用示例学习文件查询

如果你掌握几条正确的查询结果，就可以让 `learn-dataset --examples` 找出键列和需要返回的列。适用于已审阅的本地非敏感数据快照。生成的只读 MCP 工具只接受一个字符串参数 `key`，只返回示例指定的字段。

## 用相同示例核对六种格式

在仓库根目录安装依赖后执行 `npm run dataset-examples`。也可先运行 `npm run build`，再运行 `node examples/dataset-examples/demo.mjs`。

[演示程序](../../examples/dataset-examples/demo.mjs)把同一份[中文报价表](../../examples/dataset-examples/catalog.csv)按不同列顺序写成六种格式。每个文件都使用以下[三组示例](../../examples/dataset-examples/samples.json)，与[网页查表示例](../web/table-examples.md)相同。

```json
[
  { "input": { "key": "A10" }, "output": { "price": "42", "zone": "West" } },
  { "input": { "key": "B20" }, "output": { "price": "63", "zone": "North" } },
  { "input": { "key": "C30" }, "output": { "price": "35", "zone": "South" } }
]
```

前两组确定唯一映射，最后一组独立复验。表中列号从 1 开始，输出顺序由第一组的字段顺序确定。

| 格式 | `key` 货号 | `price` 单价 | `zone` 仓区 |
| --- | --- | --- | --- |
| CSV | 3 | 5 | 2 |
| TSV | 2 | 4 | 1 |
| JSON | 1 | 3 | 6 |
| XLSX | 6 | 2 | 5 |
| ODS | 5 | 1 | 4 |
| SQLite | 4 | 6 | 3 |

演示通过真实 stdio MCP 客户端依次查询各工具，传入未参与学习的 `{"key":"D40"}`，逐个核对 `{"price":"80","zone":"East"}`。文件中的编号、名称和批次均不返回。临时文件和工具目录会在演示结束时删除。

SQLite 使用隔离的 Python 3.11 以上环境和支持[内存数据库反序列化](https://docs.python.org/3/library/sqlite3.html#sqlite3.Connection.deserialize)的 SQLite 构建。缺少受支持的解释器时，演示的 `skipped` 数组会列出 `DATASET_SQLITE_UNAVAILABLE`。其他格式照常验证。

## 学一份文件并实际调用

```sh
npm run build
tools=$(mktemp -d)
source_file=examples/dataset-examples/catalog.csv
node dist/cli.js learn-dataset "$source_file" --name quote \
  --examples examples/dataset-examples/samples.json --tools "$tools"
node dist/cli.js call quote '{"key":"E50"}' --tools "$tools" \
  --allow-dataset "$source_file" --only quote
```

预期返回 `{"price":"51","zone":"West"}`。学习结果本身不授予文件读取权限。每次启用工具时需给出已审阅的 `--allow-dataset` 路径。`--only` 限制可见工具。示例模式与 `--key`、`--column` 互斥。已有按表头学习的工具继续使用[原本的键列和输出命名规则](dataset.md)。

## 准备新的示例

- 提供 3 至 12 组 JSON 对象，全部使用相同的输入和输出字段。每项只含 `input` 和 `output`。CLI 读取的示例文件上限为 512 KiB。将所有值写成字符串，布尔值也用 `"true"` 和 `"false"`。每组必须有不同的键。
- `input` 只能含 `key`。键长 1 至 256 个 UTF-16 码元，区分大小写，保留前导零，禁止首尾空白、控制字符与格式控制符。键按 NFC 比较。表头沿用数据读取器的 NFKC、空白和大小写规范化，重名会被拒绝。两种规范化见 [Unicode UAX #15](https://unicode.org/reports/tr15/)。
- `output` 选择 1 至 16 个字段。原始表头、键和内容可用中文等 Unicode 文本。公开别名使用 ASCII 字母开头，后续只用 ASCII 字母、数字或下划线，总长不超过 63。别名忽略大小写后须互不相同，不得与 `key` 冲突。避免原型保留名及可能含敏感信息的名称。
- 输出按各格式读取器产生的字符串逐字比较，长度上限为 4096 个 UTF-16 码元，可含空字符串。保留空格、换行和前导零。若文件把编号储存成数字，读取器可能已丢失显示格式，请把精确编号储存成文本。
- 只使用可公开的合成数据。工具名和输出别名会出现在 MCP 目录与清单中。不要把真实记录、人员信息或凭据写进这些名字。即使未选中，常见敏感表头也会使整个文件被拒绝。表头检测不能替代审阅。

## 推断范围和歧义

程序检查每个候选键列，要求全表每条记录都有合规且唯一的键。仅用最后一组之前的训练键定位记录。对每个输出别名，把各训练记录中期望的值按顺序组成一列，再与实际数据列逐一比较。键列不能再当作输出，同一源列只能分配给一个别名。

例如，前两组的现价和原价都相同，即便最后一组的两个价格不同，学习也会以 `DATASET_AMBIGUOUS` 停止。可以补充价格不同的已核验记录作为训练例，同时保留另一条独立记录放在末尾。两个输出要求完全相同的训练值而数据中只有一列能满足时，则缺少一一对应的映射。

匹配器按整列训练值分组并计数。最多检查 64 个候选键，每个键最多比对 63 个结果列，每列至多 11 条训练值。即使许多列数值相同，也不会枚举列排列。只有一个完整解释时才固定映射，用真实读取路径重新打开文件，复核内容摘要，再检验最后一组。最后一组不会参与选择或修正映射。

这种方法能验证给定快照内的精确查找和列选择。示例恰好吻合仍可能只是巧合。它无法证明两个来源业务含义相同，也不能从样例推导汇率换算、合计、模糊搜索或多键联查。请使用能区分相近列的样例，并另行核对新键。

## 文件边界与维护

支持[CSV、TSV 和扁平 JSON 对象数组](dataset.md)、[单工作表 XLSX](xlsx.md)、[单工作表 ODS](ods.md) 和[单表 SQLite](sqlite.md)。沿用各格式的结构检查。每份源文件最多 512 KiB，最多 2048 行数据、64 列。示例模式至少需要与示例数一样多的记录。工作簿仍受压缩包、可见性和单元格类型限制。SQLite 仅接受符合约束的独立快照。

`projection` 记录训练数、独立复验数和映射摘要。摘要绑定操作名、源格式、快照 SHA-256、行列数、键列、按序排列的结果列号及其公开别名。`automatic: false` 表示运行时使用固定键列。工具清单没有原始表头、文件路径或样例行。输入的样例文件仍保留在用户指定的位置。

调用时再次打开授权文件，复查格式、字节摘要、表格尺寸和键唯一性。任何字节变化都会中断旧授权。若换用新版文件，应先复核数据，用已核准的示例重新学习并确认映射。保留原有清单便于对照。

| 失败代码 | 建议核对 |
| --- | --- |
| `DATASET_SOURCE_OPTIONS`、`INVALID_EXAMPLES_FILE` | 命令行参数冲突、样例文件大小或 JSON 语法 |
| `DATASET_EXAMPLES` | 数量、重复键、字段名、类型或别名冲突 |
| `DATASET_NO_MATCH` | 训练值、全表键唯一性以及是否重复指定同一源列 |
| `DATASET_AMBIGUOUS` | 多个候选键，或多列在所有训练行上同值 |
| `DATASET_HOLDOUT_FAILED` | 末组期望值、该键是否存在或复验期间文件是否改变 |
| `DATASET_NOT_APPROVED`、`DATASET_CHANGED` | 授权文件、格式和快照版本 |

构建后运行 `node --test test/dataset-examples.test.mjs` 检查示例推断、实际授权、数据变化以及旧版指纹兼容性。
