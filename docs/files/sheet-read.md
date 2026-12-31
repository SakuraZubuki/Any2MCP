# 静态读取 XLSX 计算模板

[模板读取器](../../src/dataset/xlsx.ts)从经过审核的工作簿字节中提取表头、整数、公式原文和可选的缓存结果。这个步骤完全在 Node 内存中完成，不启动办公软件，不计算公式，不写出包内部件。普通[数据集查询](xlsx.md)仍拒绝含公式的工作簿，即使公式已有缓存。

## 一个单行模板

假设首行依次为“单价”“数量”“总计”，第二行前两格为 19 和 10。下面是第三格可能的 [SpreadsheetML 表示](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/working-with-formulas)。

```xml
<c r="C2"><f>A2*B2</f><v>190</v></c>
```

`readTemplate(bytes)` 返回以下结构，所有数字都保留为字符串。

```json
{
  "headers": ["单价", "数量", "总计"],
  "rows": [
    {
      "cells": [{ "value": "19" }, { "value": "10" }, { "formula": "A2*B2", "cache": "190" }]
    }
  ]
}
```

如省略 `<v>` 或写成 `<v/>`，第三格只含 `formula`。明确写入 `<v>0</v>` 会保留 `"cache": "0"`。缓存可能过期，也可能只是写入器生成的占位值。后续学习步骤仍需独立解析公式、核对逐行结构和依赖关系、重算并比较结果。读取器原样返回的数据可能含有业务信息，只应在已获授权的场景中查看。

## 支持的文件范围

- 沿用[工作簿容器校验](../../src/dataset/opc.ts)。文件最多 512 KiB，解压后合计最多 4 MiB。只接受一个可见工作表，禁止额外部件、外部关系、宏、DTD、隐藏行列、合并、筛选与非默认单元格样式。
- 从 A1 开始连续填满矩形，宽 2 至 16 列，第一行为文本表头，后续 1 至 32 行。支持内联与共享字符串表头，保留原始文本，拒绝空名、归一化后重名和已知敏感字段。
- 表体仅接受数字单元格，类型为 `n` 或省略。普通数值范围为 −999999 至 999999，缓存值最多 12 位十进制数字，均可带负号。拒绝前导零、负零、加号、空白、小数、科学计数法、数字文本、布尔值和错误值。
- 单元格可以有一个直接子元素 `<f>`，随后至多一个 `<v>`。公式按 XML 解码后原样保留，包括空格和大小写，长度为 1 至 256 个 UTF-16 码元。拒绝空白公式、开头的等号、公式属性或子元素，以及共享公式和数组公式标记。表头与工作簿其他位置不得出现公式。
- 此接口只提取结构。公式使用的函数、引用、运算、跨行行为和输入输出列数量由计算模块进一步限制。请勿把提取出的字符串直接交给表达式执行器。

## 用两种写入器复现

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
