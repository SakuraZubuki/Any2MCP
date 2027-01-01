# 从 macOS 的 units 发现只读换算工具

`discover-units` 检查本机的 `/usr/bin/units` 和默认单位定义库。它从[32 个已审阅的固定单位对](../../src/units/catalog.ts)中选出本机实际支持、结果通过独立参考值核验的操作。每个操作只收、发一个 `value` 字符串。工具名称确定方向，例如 `units_kg_to_gram` 把千克换成克。

## 实际调用

在项目根目录安装依赖后运行 `npm run build && node examples/units/demo.mjs`。[演示](../../examples/units/demo.mjs)在临时目录发现工具，使用独立的 stdio MCP 客户端给每个工具传入一组[新样例](../../examples/units/validation.mjs)。本机的 Darwin units 定义库列出 751 个单位名和 62 个前缀，32 个候选均通过发现和额外验证。其他安装上的数量可能不同。

演示还会从[模拟面板目录](../../examples/units/panels.csv)读取 `Panel-B` 的宽度 12.5 英寸，交给 `units_inch_to_cm` 得到 31.75 厘米，再交给 `units_cm_to_meter` 得到 0.3175 米。

要保留工具清单，可以执行以下命令。

```sh
npm run build
work="$(mktemp -d)"
node dist/cli.js discover-units --tools "$work/tools"
node dist/cli.js call units_kg_to_gram '{"value":"2.75"}' \
  --tools "$work/tools" --allow-units --only units_kg_to_gram
```

返回 `{"value":"2750"}`。要把英寸先换成厘米，再换成米，可以直接连接两个 MCP 工具。

```sh
node dist/cli.js pipe units_inch_to_cm.value units_cm_to_meter.value '{"value":"12.5"}' \
  --tools "$work/tools" --allow-units --only units_inch_to_cm --only units_cm_to_meter
```

返回 `{"value":"0.3175"}`。批量发现入口为 `node dist/cli.js learn-kit --with-units --out "$work/kit"`。发现不会授予运行权限。服务端需要 `--allow-units`，可重复传递 `--only` 限制工具名。不同单位对可能具有相同比例，例如千克到克与千瓦到瓦。按输入输出示范选择工作流时，建议显式限定符合业务含义的工具。

## 单位与精度

- 输入为十进制正数的字符串，范围从 `0.000001` 至 `999999999.999999`，整数部分最多 9 位，小数部分最多 6 位。必须包含整数部分，整数不能有多余的前导零。本机程序会拒绝零。负号、正号、指数、分数、空白、单位文字、附加字段和自由表达式均会被拒绝。
- 每次换算都由本机程序执行，使用 `%.16g` 读取结果。只接受一行有限正数。先与独立参考系数算出的数值比较，原始相对误差上限为 `1e-12`。随后将程序实际返回的数值四舍五入到最多 12 位有效数字，展开指数并去掉多余小数零。显示结果有额外的舍入误差。返回值最多 24 个字符。
- 后续工具仍会检查自己的输入范围，过大或小数位过多的中间结果不能直接串联。不会自动截断输入或取整。该工具适用于一般数据整理和单位归一化。涉及安全、计费或法定计量时应按相应专业规则复核精度和舍入方式。

下表列出工具名中 `units_` 之后的部分。方向固定，反向换算只有单独列出时才可用。

| 类别 | 操作 |
| --- | --- |
| 长度 | `inch_to_cm`、`cm_to_meter`、`foot_to_meter`、`yard_to_meter`、`mile_to_km`、`nautical_mile_to_meter` |
| 面积 | `acre_to_square_meter`、`hectare_to_square_meter` |
| 体积 | `liter_to_ml`、`us_gallon_to_liter` |
| 质量 | `pound_to_kg`、`ounce_to_gram`、`kg_to_gram`、`gram_to_kg` |
| 时长 | `minute_to_second`、`hour_to_minute`、`hour_to_second` |
| 速度 | `mph_to_kmh`、`knot_to_kmh`、`mps_to_kmh` |
| 压力 | `bar_to_pascal`、`atm_to_pascal` |
| 频率 | `khz_to_hz` |
| 能量 | `joule_to_kilojoule`、`kwh_to_joule` |
| 功率 | `kw_to_watt` |
| 力 | `kilonewton_to_newton` |
| 信息量 | `byte_to_bit`、`kibibyte_to_byte`、`mebibyte_to_kibibyte` |
| 角度 | `turn_to_degree`、`degree_to_arcminute` |

参考值独立于本机单位库。通用换算依据 [NIST 的 SI 换算表](https://www.nist.gov/pml/special-publication-811/nist-guide-si-appendix-b-conversion-factors/nist-guide-si-appendix-b8)和 [SI 前缀表](https://www.nist.gov/pml/owm/metric-si-prefixes)。长度、面积以[国际英尺及其衍生单位](https://www.nist.gov/pml/us-surveyfoot/revised-unit-conversion-factors)为准。质量采用常衡磅和常衡盎司。美制液体加仑以 231 立方英寸计算，详细定义见 [NIST Handbook 44 附录 C](https://www.nist.gov/system/files/documents/2025/12/30/appc-26-HB44-20251222.pdf)。信息量采用 [IEC 二进制前缀](https://physics.nist.gov/cuu/Units/binary.html)。这里的 KiB 是 1,024 字节。未收录有歧义的存储缩写、汇率、温标、历法年、药物剂量和未审阅的组合单位。

## 本机程序、定义库与复验

1. 仅支持 macOS 的固定系统安装。核对程序与定义库的真实路径、普通文件类型、大小、系统所有者及写权限。按 [Apple 发布的 units 手册](https://github.com/apple-oss-distributions/misc_cmds/blob/main/units/units.1)，使用 `-h` 核验选项摘要，`-v` 确认 Darwin units 标识和数据库路径，`-U` 再核对默认数据库位置。其他同名软件不会回退运行。
2. 读取 `/usr/share/misc/units.lib`，统计[单位与前缀](https://github.com/apple-oss-distributions/misc_cmds/blob/main/units/units.lib)并检查候选所需符号。定义库中的新条目不会自动变成新工具。固定参数为 `-q -t -o %.16g -f /dev/fd/3`。匿名描述符 3 提供核对过的定义库字节快照。通过标准输入送入受限数字与固定的源、目标单位。用户数值不进入程序参数，程序不接收调用者指定的路径、单位、表达式、格式或脚本。
3. 先测试 `1` 和 `2.5`，再用 `0.125` 单独验证。任一不符就跳过该项。发现报告用 `not-listed`、`mismatch`、`holdout-mismatch` 和 `failed` 标明原因。发现前后环境一致才会生成清单。清单固定程序、定义库原始字节、换算规则的摘要及版本和精度，未保存用户输入。
4. 每次调用重新核验环境及留出值，检查实际结果后再次核对程序和定义库。环境变更需在新目录重新发现并[审阅差异](../maintenance/maintenance.md)。缺少组件时报告 `missing`，不兼容或核验失败时报告 `unavailable`，发现期间摘要变化时报告 `changed`。部分成功时报告 `partial`，只保存核验通过的操作。
5. 子进程禁用 shell，固定工作目录与最小环境。单次启动限 1.5 秒，标准输出和错误输出各限 1 KiB。发现与单次调用分别使用 20 秒和 6 秒的进程启动预算。

构建后运行 `node --test test/units.test.mjs` 可验证接口范围、注册表、留出校验、上下限、权限和实际 MCP 调用。缺少系统程序或数据库时跳过本机实测部分。
