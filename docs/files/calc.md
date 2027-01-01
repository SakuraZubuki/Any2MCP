# 把本机 LibreOffice Calc 的固定运算变成 MCP 工具

`discover-calc` 使用真实的无头 LibreOffice Calc 计算合成数字表格。它检查安装、过滤器和临时进程的禁网策略，再逐项校验 16 个固定操作。每个工具只接受十进制数字字符串，输出字段统一为 `value`。调用者无需创建电子表格。

## 运行演示

在 macOS 上安装项目依赖和可信 LibreOffice 后，运行 `npm run build && node examples/calc/demo.mjs`。[演示](../../examples/calc/demo.mjs)使用临时工具目录和独立的 stdio MCP 服务。本机实测 LibreOfficeDev 26.8.0.0.alpha0，16 个操作均通过核验。

| 操作 | 输入 | 返回的 value |
| --- | --- | --- |
| 先取绝对值，再向上取整 | `-17.625` | `18` |
| 直接向上取整 | `-1.2` | `-1` |
| 相减 | `9999.999` 和 `9999.998` | `0.001` |

若希望保留清单，在仓库根目录运行以下命令。

```sh
npm run build
work="$(mktemp -d)"
node dist/cli.js discover-calc --tools "$work/tools"
node dist/cli.js call calc_round_up '{"value":"-1.2"}' \
  --tools "$work/tools" --allow-calc --only calc_round_up
node dist/cli.js call calc_subtract '{"left":"9999.999","right":"9999.998"}' \
  --tools "$work/tools" --allow-calc --only calc_subtract
node dist/cli.js pipe calc_abs.value calc_round_up.value '{"value":"-17.625"}' \
  --tools "$work/tools" --allow-calc --only calc_abs --only calc_round_up
```

批量发现可用 `node dist/cli.js learn-kit --with-calc --out "$work/kit"`。发现不会授予执行权限。调用时需要 `--allow-calc`，建议同时用 `--only` 指定允许的操作。已有的[文档格式转换](office.md)使用独立的 `--allow-office` 授权。

## 输入、输出与舍入

- 单参数工具接收 `{"value":"-1.25"}`，双参数工具接收 `{"left":"2.5","right":"3"}`。输出只有一个字符串字段，例如 `{"value":"7.5"}`。
- 允许零和正负十进制数，范围为 −9999.999 至 9999.999，整数部分最多 4 位，小数部分最多 3 位。拒绝负零、多余的前导零、正号、科学计数、空白、公式、链接和额外字段。
- 输出使用普通十进制，去除小数部分末尾多余的零。最大长度为 16 个字符。两数相乘最多产生 6 位小数，平均值与折半最多产生 4 位小数。串联时每一步都会单独校验输入范围。

| 工具 | 输入 | 含义 |
| --- | --- | --- |
| `calc_abs` | value | 绝对值 |
| `calc_round_up` | value | 向正无穷取整，−1.2 得到 −1 |
| `calc_round_down` | value | 向负无穷取整，−1.2 得到 −2 |
| `calc_round` | value | 取最近整数，恰好居中时远离零，−1.5 得到 −2 |
| `calc_truncate` | value | 向零取整 |
| `calc_sign` | value | 符号值 −1、0 或 1 |
| `calc_square` | value | 平方 |
| `calc_negate` | value | 相反数 |
| `calc_double` | value | 两倍 |
| `calc_half` | value | 一半 |
| `calc_add` | left, right | 相加 |
| `calc_subtract` | left, right | left 减 right |
| `calc_multiply` | left, right | 相乘 |
| `calc_mean` | left, right | 算术平均值 |
| `calc_max` | left, right | 取较大值 |
| `calc_min` | left, right | 取较小值 |

`calc_round_up` 的语义是数学上的上取整。根据 [LibreOffice Calc 的 INT 说明](https://help.libreoffice.org/latest/en-US/text/scalc/01/04060106.html)，INT 总是向下取整，因此用 `-INT(-x)` 实现向上取整。整数保持不变。

## 如何验证实际计算

1. 检查[本机安装](../../src/office/engine.ts)、版本、[命令行选项](https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html)和实际过滤器注册信息。必须具备 [OpenDocument Spreadsheet Flat XML 导入与 CSV 导出过滤器](https://help.libreoffice.org/latest/en-US/text/shared/guide/convertfilters.html)。
2. 以[预先审核的模板](../../src/calc/catalog.ts)生成[平面 ODF 文档](https://docs.oasis-open.org/office/OpenDocument/v1.3/os/part3-schema/OpenDocument-v1.3-os-part3-schema.html)。A、B 列只含数值，C 列只含本行引用的固定公式。输入值乘以 1,000 转成整数，公式按操作保留结果所需的小数位。例如两个千分位整数相乘后，将得到的整数按百万分位读回。这样可以避免相近小数直接相减的浮点误差。
3. 使用明确的 [CSV 导出参数](https://help.libreoffice.org/latest/en-US/text/shared/guide/csv_params.html)读取运算结果，核对行数、输入回显和每个结果单元格。Node.js 用 BigInt 独立计算整数参考值。结果必须完全一致，返回值来自实际的 Calc 输出。
4. 每个候选先跑两组样例，再用另一个临时配置及新进程核验留出样例。两批都通过才会登记。清单记录版本、程序、过滤器库、禁网策略与公式摘要，不保存程序路径、表格、公式正文或用户输入。执行时复核安装，使用两行分别计算留出样例和新输入，核验两行后再次检查环境。
5. 可运行 `node --test --test-concurrency=1 test/calc.test.mjs`。实机测试将[16 组独立样例](../../examples/calc/validation.mjs)和 7 组边界输入合并到一次受限转换中，还会运行 CLI 和 MCP 联调。缺少本机组件时跳过实机部分。

## 安装与隔离限制

- 当前平台为 macOS。优先使用标准安装，受管理的无头环境也可按[已有 Office 定位规则](office.md)识别。非标准安装可通过启动环境的 `ANY2MCP_SOFFICE` 指向可信 `soffice` 绝对路径。清单和 MCP 参数不能选择程序、过滤器、文件、脚本或表达式。
- [执行器](../../src/calc/host.ts)仅为本次子进程使用系统 `/usr/bin/sandbox-exec` 和固定的 `(deny network*)` 策略，版本及帮助查询也受此限制。该命令在 macOS 的 `man sandbox-exec` 中已标为弃用。找不到相应组件或不能启用该策略时停止，未提供联网回退。
- 每次转换使用独立的临时目录、HOME、缓存和 `UserInstallation` 用户配置。只打开刚刚生成的数字表格，禁用恢复流程，结束后清理。模板无宏、链接、外部引用和缓存答案。禁网策略没有限制进程对所有本机文件的访问，必须信任所安装的 LibreOffice。程序摘要覆盖启动器与应用描述，未覆盖全部共享库。
- 每个进程限时 15 秒。输出 CSV 最多 8 KiB，每次最多 32 行。部分公式未通过会报告 `partial`，只发布通过的操作。平台或组件缺失、运行失败、安装改变时分别报告 `missing`、`unavailable` 或 `changed`。升级软件后应在另一个目录重新发现并[审阅差异](../maintenance/maintenance.md)。
