# 一份排练室示范，三套可独立启动的 MCP 配置

一家社区中心先用网页公布场地价目表，之后改成 CSV，再换成同事维护的 XLSX。计算费用的程序也换过一次。[演示](../../examples/adapt/demo.mjs)把同一份[业务示范](../../examples/adapt/lesson.json)交给三套来源。调用者始终只看到一个只读工具 `room_quote`。

例如输入 `{"room":"R-08","minutes":"101"}`，先扣除赠送的 10 分钟，剩余 91 分钟按四个半小时计。每段 360 分，应得到 `{"blocks":"4","cents":"1440"}`。场地和价格全部为合成数据。实验只计算报价，不预订场地或发起付款。

## 运行

需要仓库依赖、Chrome 和 Python 3。第三版只读取普通 XLSX 数据，无需启动 LibreOffice。先审阅[本机页面](../../examples/adapt/rooms.html)和两份自有计算模块 [studio.py](../../examples/adapt/studio.py)、[meter.py](../../examples/adapt/meter.py)，再从仓库根目录指定一个尚不存在的输出目录。

```sh
npm ci --ignore-scripts
npm run adapt -- --out .any2mcp/rooms
```

已构建时可执行 `node examples/adapt/demo.mjs --out .any2mcp/rooms2`。若要验证独立安装包，请保留仓库依赖，并在装有 `node_modules/any2mcp` 的测试目录运行以下命令。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/adapt/demo.mjs" --installed --out ./room-test
```

## 同一份示范如何复用

`lesson.json` 包含三组示范，每组的最后一条独立留出。来源名称与字段使用业务别名。文件格式、网址、文件路径、Python 函数和参数位置都没有写在示范里。

- `tariffs` 使用 R-01、R-02 学习单键查表，用 R-03 复验。输入别名 `studio` 由表格适配器转换为内部查询参数 `key`。只返回单价和赠送分钟。
- `calculator` 使用三组输入选择函数、参数顺序和两个结果字段，第四组复验。每个模块授权两个候选函数。只计满半小时、就近取整的替代算法都无法通过全部训练。
- `room_quote` 用 R-04、R-05 的最终报价推断传参顺序，R-06 独立复验。`from` 限制房间号只可传给查询工具。计算器可接收分钟数、赠送时长与单价，哪一个值传给哪一个参数由示范决定。

| 目录    | 价目表来源                           | 房间号、单价、赠送分钟的列号 | 计算程序和返回位置                                             |
| ------- | ------------------------------------ | ---------------------------- | -------------------------------------------------------------- |
| `web/`  | 本机静态网页                         | 3、4、2                      | `studio(length, bonus, price)` 返回字典，选择 `count` 和 `due` |
| `csv/`  | [CSV](../../examples/adapt/rooms.csv)   | 2、1、4                      | `meter(rate, booked, allowance)` 返回元组，选择下标 2 和 0     |
| `xlsx/` | 根据合成 CSV 重排列并逆序写入的 XLSX | 4、3、1                      | 使用同一份 `meter.py`，再次验证                                |

列号从 1 开始，Python 元组下标从 0 开始。第一轮完成后脚本关闭网页。CSV 和 XLSX 两轮都可在原网页离线时完成。

## 预览、更换来源和审批

`preview-adapt` 按显式给定的 `--source` 检查来源，识别适配器。读取指定的本机网页要加 `--confirm-read`。预览不运行这些 Python 方法。脚本在预览和正式学习时传入相同的来源、候选列表和上次生成的 `adapt.json`。第二轮更换了价目表与计算模块，第三轮只换价目表。对应的 `*-preview.json` 中，`changes` 分别记录每项来源的位置、内容与类型变化。

若要单独复查从 CSV 迁移到 XLSX 的步骤，可在上述自动实验结束后运行以下命令。先查看预览输出，核对候选函数、来源摘要和变化记录。

```sh
d=.any2mcp/rooms
node dist/cli.js preview-adapt "$d/lesson.json" \
  --source "tariffs=$d/rooms.xlsx" --source "calculator=$d/meter.py" \
  --candidate calculator.nearest --candidate calculator.meter \
  --previous "$d/csv/adapt.json"
```

确认后把本次预览返回的 `pin` 赋给环境变量 `PIN`，再运行以下命令。此处 `--out` 指向全新的目录。

```sh
node dist/cli.js adapt "$d/lesson.json" \
  --source "tariffs=$d/rooms.xlsx" --source "calculator=$d/meter.py" \
  --candidate calculator.nearest --candidate calculator.meter \
  --previous "$d/csv/adapt.json" --pin "$PIN" \
  --confirm-samples --confirm-run --out "$d/reviewed-xlsx"
```

每轮都重新学习、通过真实 MCP 回放并生成独立配置。`adapt.json` 记录示范摘要、预览指纹、运行指纹和上次记录的校验值。`report.json` 记录最终执行图与验收结果。示例也会检查旧预览指纹、缺失的读取授权、执行授权或样例确认均被拒绝。

## 如何验证新输入

可将输出目录里的 `csv/mcp.json` 或 `xlsx/mcp.json` 分别加载到本机 stdio 客户端，保留原目录和 Python 环境。每份配置只授权对应的表格来源、Python 文件和两个内部工具。请一次选择一个版本，它们对外使用相同名称。

| 房间 | 使用分钟 | 赠送分钟 | 计费段数 | 总价（分） |
| ---- | -------: | -------: | -------: | ---------: |
| R-07 |       20 |       20 |        0 |          0 |
| R-08 |      101 |       10 |        4 |       1440 |
| R-09 |       90 |        0 |        3 |        825 |

`checks.json` 汇总每版列映射、参数顺序、结果位置、新输入和拒绝记录。脚本分别在活跃连接上改动网页表头、CSV 价格和计算公式，确认原配置都拒绝继续报价。恢复各自的合成来源后，重启 stdio 服务核对 R-09。多余输入和调用内部查询工具也必须失败。

若要试用 `web/mcp.json`，请先从仓库根目录按原端口重启静态页。窗口使用完毕后按 Ctrl+C 停止服务。

```sh
port=$(node -p "require('./.any2mcp/rooms/launch.json').port")
node examples/adapt/app.mjs "$port"
```
