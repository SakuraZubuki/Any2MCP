# 把本地 ODS 目录学成只读 MCP 工具

适用于已审核的、只含静态数据的单表 OpenDocument Spreadsheet 快照。学习和查询都在 Node 内存中读取文件，无需安装 LibreOffice。`npm run ods` 会在临时目录创建三个零件的合成清单，学习编号查询，再通过独立的 stdio MCP 客户端读取 `002` 的品名和宽度。

## 生成一份可以保留的示例

在装好依赖的项目根目录运行以下命令。[写入器](../../examples/ods/workbook.mjs)用开发依赖 `yazl` 创建新文件，拒绝覆盖已有文件。

```sh
npm run build
work=$(mktemp -d)
node --input-type=module - "$work/parts.ods" <<'JS'
import { writeWorkbook } from './examples/ods/workbook.mjs'
await writeWorkbook(process.argv[2], [
  ['id', 'item', 'width', 'stock'],
  ['001', '纸箱', 12.5, 3],
  ['002', '蓝色面板', 9.125, 21],
  ['003', '货架', 42, 9],
])
JS
node dist/cli.js learn-dataset "$work/parts.ods" --name part_lookup \
  --column item --column width --tools "$work/tools"
node dist/cli.js call part_lookup '{"key":"002"}' --tools "$work/tools" \
  --allow-dataset "$work/parts.ods" --only part_lookup
```

结果为 `{"value_1":"蓝色面板","value_2":"9.125"}`。选择一列时结果字段为 `value`。编号需精确匹配，`2` 与 `002` 不同。可以通过 `--key` 指定唯一键列，省略时复用[数据集的键推断与授权](dataset.md)。

学习只记录文件摘要、数据格式、行列数、列序号和调用约定。路径、表名、列名、行内容及文档属性都不会写进清单。每次调用均重新检查授权快照。替换文件或重新保存元数据都可能触发 `DATASET_CHANGED`。请保留旧快照，审核新副本，再学习并单独批准。客户端只能传一个字符串 `key`。

## 哪些文件能读

文件包校验参照 [OASIS OpenDocument 1.4 第 2 部分](https://docs.oasis-open.org/office/OpenDocument/v1.4/os/part2-packages/OpenDocument-v1.4-os-part2-packages.html)。工作表、重复行列、可见性及值类型参照[第 3 部分](https://docs.oasis-open.org/office/OpenDocument/v1.4/os/part3-schema/OpenDocument-v1.4-os-part3-schema.html)。读取器只接受常见命名空间前缀、声明为 1.2、1.3 或 1.4 的简单导出子集。

| 项目 | 读取范围 |
| --- | --- |
| 表区 | 一张可见工作表，从首行首列起连续矩形。首行纯文本表头，另有 2 至 2048 行数据、2 至 64 列。含表头最多 65,536 个单元格。重复计数先受限再展开。禁止隐藏、合并、筛选和缺失单元格 |
| 值 | 单段纯文本，可含显式空格、制表符、换行和前导零。支持显式空单元格、布尔值以及最多 15 个数字的普通十进制数。数字的显示文本必须等于存储值。布尔显示须为 `TRUE` 或 `FALSE`，返回小写字符串。文本中的 `=` 不会被解释成公式 |
| 样式 | 限简单可见的行高、列宽、工作表和默认或纯文本样式。拒绝公式及缓存结果、日期、货币、百分比、条件样式、富文本、命名表达式和未知样式引用 |
| 字节 | 只读本地普通文件，拒绝符号链接。文件上限 512 KiB，ZIP 展开总量和重复展开后的值各限 4 MiB，单元格最多 4096 个 UTF-16 代码单元 |
| ZIP | 首项必须是原样存储的 `mimetype`。最多 9 项，核对清单、名称、偏移、长度、CRC 和 Calc 使用的带签名数据描述符。拒绝加密、ZIP64、额外成员、宏、对象和脚本。允许默认元数据、样式、空配置目录及 PNG 缩略图。缩略图不解码 |
| XML | 按 UTF-8 严格解析。每份 XML 最多 160,000 个元素、24 层和每元素 96 个属性。拒绝 DTD、处理指令、CDATA、注释、外部链接和未识别的文档结构 |

复杂的合法工作簿也可能被拒绝，包括带自定义样式、附加文档属性或本地化数字显示的文件。可将审核过的值另存为独立的纯数据快照。格式检查不能保证所有内容在某个应用中肉眼可见，也无法识别所有敏感数据。只授权可信、非敏感的表格，即便查询只选择其中几列。

## 独立复验

`npm run build && node --test test/ods.test.mjs` 运行常规 Node 测试。另有一项可选对照使用真实 Calc 导出，需在 macOS 上安装可信 LibreOffice 并可使用 `/usr/bin/sandbox-exec`。仅在明确启用该测试时启动软件。

```sh
ANY2MCP_ODS_REFERENCE=1 node --test test/ods.test.mjs
```

[独立生成器](../../examples/ods/reference.mjs)仅接收内置合成数据，使用临时配置、禁网沙箱及官方 [CSV 导入参数](https://help.libreoffice.org/latest/en-US/text/shared/guide/csv_params.html)和 [calc8 转换过滤器](https://help.libreoffice.org/latest/en-US/text/shared/guide/convertfilters.html)。测试核对原始数据、合成 ODS 和实际导出的 ODS，再经 MCP 查询实际导出文件。已在 LibreOfficeDev 26.8 的无界面导出文件上核对中文、带前导零的编号、小数和整数。
