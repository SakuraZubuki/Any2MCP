# 用本机 LibreOffice 学习文本和表格工具

`learn-office` 查询本机的 LibreOffice 版本、命令行帮助和已安装的 Writer、Calc 过滤器。它用合成的中文和英文样本执行候选操作，每项通过独立核对后才注册。只提供纯文本和制表符分列的字符串输入。

## 运行盘点示例

安装依赖后，在仓库根目录执行 `npm run build && node examples/office/demo.mjs`。[示例](../../examples/office/demo.mjs) 在临时目录学习工具，再经 MCP 转换一份虚构的盘点记录，结束后移除临时清单。若要保留工具，选一个新目录执行下面的命令。

```sh
npm run build
node dist/cli.js learn-office --tools .any2mcp/office
node dist/cli.js inspect --tools .any2mcp/office
node dist/cli.js call office_tsv_to_csv '{"text":"编号\t商品\t数量\n0012\tCotton, blue\t32"}' --tools .any2mcp/office --allow-office --only office_tsv_to_csv
node dist/cli.js call office_text_statistics '{"text":"First report\n\nBlue cup"}' --tools .any2mcp/office --allow-office --only office_text_statistics
```

在本机 LibreOfficeDev 26.8.0.0.alpha0 上，上述两次调用分别返回以下结果。

```json
{ "text": "\"编号\",\"商品\",\"数量\"\n\"0012\",\"Cotton, blue\",\"32\"\n" }
```

```json
{ "paragraphs": "2", "words": "4", "characters": "20", "nonWhitespace": "18", "pages": "1" }
```

## 可学习的操作

| 工具 | 输入 `text` | 输出和检查方式 |
| --- | --- | --- |
| `office_text_to_html` | 多行纯文本 | `text` 只保留 Writer 的 `<pre>` 片段和语言标记。还原 HTML 实体后逐字比对输入 |
| `office_text_statistics` | 多行纯文本 | 从 Writer 导出的临时平面 XML 读取统计，独立复核非空段落数、字符数和非空白字符数。词数和页数只检查取值范围，受语言、版式、字体和版本影响 |
| `office_tsv_to_csv` | 矩形 TSV | `text` 为 UTF-8 逗号分隔文本。非空字段带双引号，内部双引号写两次，文件末尾保留换行。逐格构造预期结果并比对 |
| `office_tsv_to_html` | 矩形 TSV | `text` 为 HTML 表格片段。校验行数、列数及每格原始文本，只返回 `table`、`tr`、`td` 和核对过的文字 |

这里的 TSV 以实际制表符分列、换行分行。JSON 字符串中用 `\t` 和 `\n` 表示。单元格里的引号视为原文。Calc 导入时明确把每列设为文本，关闭公式求值，保留编号的前导零。参数定义见 [LibreOffice 的 CSV 过滤器说明](https://help.libreoffice.org/latest/en-US/text/shared/guide/csv_params.html)。

所有操作只接受一个 `text` 字段。输入和每个输出字段最多 4,096 个 UTF-16 码元，最多 128 行。转换可能扩展内容，超限会拒绝返回。TSV 需要 2 至 16 列，每格最多 512 个码元，不能有首尾空白或全空行。纯文本可以包含空行，不能包含制表符或只有空白的行。

## 安装与执行范围

- 需要可信的本机 LibreOffice，包含 Writer、Calc 和安装目录内可读的 `writer.xcd`、`calc.xcd`。已在 macOS 的 LibreOfficeDev 上实测。默认检查 macOS 的 `/Applications` 和常用系统链接，或 Linux 的系统安装位置。也可从受管理的无头运行时布局定位真实应用。Linux 的常见布局有检测逻辑，本轮未在 Linux 实机验证。外置或经符号链接转移的过滤器目录会被拒绝。
- 非标准安装可在启动 Any2MCP 前设置 `ANY2MCP_SOFFICE`，指向可信的 `soffice` 绝对路径。例如 macOS 应用内的 `/Applications/LibreOffice.app/Contents/MacOS/soffice`。显式设置优先，失效时停止。该选项属于启动环境，MCP 调用参数不能更改它。对外分享客户端配置前留意其中可能包含显式设置的程序路径。
- 每项转换使用独立的临时工作目录、HOME 和 LibreOffice 用户配置，完成后清理。不打开当前文档，不接收文件路径、活动文档、宏、链接、公式或自定义命令行。输入仅写入新建的 UTF-8 文本文件。对路径分隔符、标签、公式前缀和部分 URL 形式作保守检查，负号开头的金额、项目符号和部分普通标点文本也会被拒绝。仅处理可信纯文本。临时目录隔离不等于操作系统沙箱。
- 选用[官方命令行参数](https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html)运行无头转换。程序根据[官方过滤器表](https://help.libreoffice.org/latest/en-US/text/shared/guide/convertfilters.html)预设四个候选，读取安装目录内的 TypeDetection 记录，按文档服务及导入、导出标记判断可用性。发现新过滤器不会自动获得执行权限。
- 清单保留版本、程序及过滤器配置摘要、过滤器名和字段约束，不保留程序路径、临时路径、样本或结果。程序摘要覆盖启动文件及配套的 macOS 应用描述或 Linux 主程序。调用前复核摘要、版本和过滤器信息。摘要不覆盖全部共享库，无法替代软件来源验证。

## 诊断

`missing` 表示找不到安装，`unavailable` 表示没有可用且通过核验的操作。若报告为 `partial`，仅注册通过验证的项目。`OFFICE_INPUT` 提示输入不合规。`OFFICE_CHANGED` 或 `OFFICE_CONTRACT` 表示需要检查安装或清单，必要时换新目录重新学习并[审阅变更](../maintenance/maintenance.md)。`OFFICE_CONVERSION` 涵盖转换超时、缺失输出、结果不一致或超限，错误不会回显输入正文或程序日志。

已有构建上可执行 `node --test test/office.test.mjs`。缺少可识别的安装时，实机集成用例会跳过。
