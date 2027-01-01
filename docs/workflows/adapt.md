# 一份示范，多个来源

`adapt` 从输入和预期答案学习工具。换文件、网页或计算程序时，可以用同一份示范重新验收。

从[四行工单 CSV](../installation.md#从三组示范生成第一个查表工具)开始，或直接试[三种文件查表](#三种文件共用查表示范)、[本机网页计算](#本机网页计算)、[软件自带示例](#直接使用软件自带示例)和[排练室报价](#排练室报价)。

在仓库根目录运行 `npm ci --ignore-scripts` 和 `npm run build`。每次 `--out` 指定新目录。窗口和网页示例需要 Chrome，纯值 XLSX 无需 Office。只使用已审核、获准读取且无副作用的来源和非敏感示范。写操作需另行[授权并回读](../maintenance/readback.md)。

## 命令

先用 CSV 和 Python 3 做一次只读报价。检查合成[价目表](../../examples/adapt/rooms.csv)、[计算程序](../../examples/adapt/meter.py)和[示范](../../examples/adapt/lesson.json)，再预览。

```sh
node dist/cli.js preview-adapt examples/adapt/lesson.json \
  --source tariffs=examples/adapt/rooms.csv \
  --source calculator=examples/adapt/meter.py \
  --candidate calculator.meter
```

核对 `sources` 中的名称、类型、内容摘要、候选与所需权限。确认 `ready` 为真，把 `REVIEW_PIN` 换成预览的 `pin`。实际结果还需验收。

```sh
node dist/cli.js adapt examples/adapt/lesson.json \
  --source tariffs=examples/adapt/rooms.csv \
  --source calculator=examples/adapt/meter.py \
  --candidate calculator.meter \
  --pin REVIEW_PIN --confirm-samples --confirm-run --out .any2mcp/room-bundle
```

第三笔任务验收通过后，用新目录里的 `mcp.json` 启动客户端，只会看到 `room_quote`。传入 `{"room":"R-08","minutes":"101"}`，扣除赠送的 10 分钟后剩 91 分钟，按 30 分钟一段向上取整。每段 360 分，应返回 `{"blocks":"4","cents":"1440"}`。保留目录和原始来源的位置。

## 输入的含义

- 示范文件用 `"version": 1` 和公开工具名 `name`，名称不能和来源重名。`examples` 每行含 `input` 和 `output`，字段名保持一致，值写成字符串。每组输入唯一，训练时各列至少有两个不同值。末行仅用于验收。
- 单个来源可省略 `sources`。此时内部能力和公开工具共用示范及验收行。需要独立验收集或多个来源时，填写 `sources` 数组，每项含 `name` 和独立的 `examples`。来源最多 8 个，示范各 3 至 8 条，网页计算器和向导各最多 7 条。独立任务示范 3 至 12 条。
- 用 `--source 标识=位置` 按 `name` 配对，文件路径相对当前目录。示范文件不能指定路径、URL、权限、来源类型或命令。预览和生成使用相同的来源、候选和上版记录。
- `from` 限制某个来源能接收的字段，例如 `["input.minutes","tariffs.included","tariffs.unit"]`。用业务输出名，即使内部字段名为 `result`。省略时所有兼容的输入和中间值都可能送往该来源。任务训练行可加 [`via` 交接值](../../src/generate/project.ts)，验收行不可加。
- `maxSteps`、`maxUsesPerTool` 和 `maxCalls` 分别限制搜索深度、单个工具使用次数和搜索调用总数。默认 3、1、128，上限 4、4、512。来源学习和验收另计。

## 可识别的来源

所有生成都需 `--confirm-samples`。来源结构不支持、出现多种解释或验收失败时停止。预览只检查结构，不执行用户函数或页面脚本。Python 检查会启动解释器，网页检查会启动本机浏览器。生成可能执行模块初始化代码，来源识别不提供通用沙箱。

| 来源 | 结构证据与限制 | 额外批准 |
| --- | --- | --- |
| [数据集](../files/dataset.md) | CSV、TSV、JSON 对象数组、独立单表 SQLite、单表纯值 XLSX 或 ODS。按扩展名解析并核对结构。单键查找，可返回多列 | 无 |
| [公式工作簿](../files/sheet.md) | 同为 XLSX，按结构区分纯值和行公式，不凭答案切换。仅支持部分公式和依赖，由本机 Calc 复核 | `--confirm-run` |
| [网页查表](../web/table.md#按示范选列) | 可见表格至少两列和一行数据，无交互表单。一个业务输入映射为 `key`，可返回多列 | 预览和生成均需 `--confirm-read` |
| [单屏计算](../web/widget.md) | 控件、按钮、结果区同屏，有内联脚本或事件处理器。单个输出映射为 `result` | 两步均需 `--confirm-read`，生成加 `--confirm-run` |
| [多步向导](../web/wizard.md) | 首屏有按钮和内联逻辑，尚无可见结果区，可从菜单开始。单个输出映射为 `result` | 两步均需 `--confirm-read`，生成加 `--confirm-run` |
| [Python](../tools/python.md) | 有类型标注的受限 `.py` 纯函数，或 `stdlib:calendar`、`stdlib:math`、`stdlib:colorsys`、`stdlib:unicodedata` 的已支持函数。检查签名及解释器版本 | `--candidate 标识.方法` 可重复，另需 `--confirm-run` |
| [JavaScript](../tools/jsdoc.md) | 有文档示例的自包含 `.js`、`.cjs`。按实际调用、类型与输出检查方法和参数顺序。支持下述独立验收写法 | 一个 `--candidate 标识.方法` 和 `--confirm-run` |
| [WebAssembly](../tools/wasm.md) | 受限整数计算模块。读取导出签名后才试算支持的同参数个数的导出。只接受单输出 | `--confirm-run` |

## 换版与复核

- `adapt.json` 记录选中项以及示范、来源内容、位置和版本的摘要，不保存执行参数或权限。`report.json` 记录预览、步骤、字段连线、搜索开销和验收计数。`report.adapt.pin` 对应审核，`report.pin` 约束发布后的服务。
- `tools/` 只保留选中项，工作流或团队文件记录协作关系。把 `mcp.json` 的 `mcpServers.any2mcp` 加入本机 stdio 客户端。配置只授权所需能力，包含绝对路径，须保留来源、安装位置和生成目录。
- 换源时给预览和生成都加 `--previous 旧目录/adapt.json`，核对 `changes`，用新 `pin` 生成到新目录。旧来源可以离线，旧配置不会自动切换。校验和与示范摘要只用于比对，不能认证身份或证明所有输入都等价。

## 三种文件共用查表示范

运行 `npm run adapt-desk -- --out .any2mcp/planetarium`，在[离线学习台](../../examples/adapt-desk/window.mjs)按天文馆场次号查影厅和片长。缺少[受支持的 SQLite 环境](../files/sqlite.md)时仍可试 CSV 和 XLSX。

1. 选择 `schedule.csv`，核对三行训练示范和黄色验收行。点「预览所选来源」，查看格式、行列数和版本。展开「核对完整摘要」可检查示范、文件和审核摘要。
2. 勾选查询范围，点「学习并生成 MCP」。前三行匹配列，`SKY-04` 单独验收。可在首次预览前把它的片长从 `35` 改为 `36`，确认验收失败，再改回 `35` 重新预览生成。
3. 查 `SKY-05` 应得到银河厅、48 分钟。未知键 `SKY-99` 会清除旧结果并提示拒绝。每次试查都启动独立的 MCP stdio 进程。
4. 首次成功后示范锁定。换文件并预览时，窗口会与上次成功生成的版本比较。逐份确认生成，切回已生成的文件可直接查询。下表列号从 1 起计。

| 文件 | 查找 `show` | 读取 `hall` | 读取 `minutes` |
| --- | ---: | ---: | ---: |
| `schedule.csv` | 1 | 2 | 3 |
| `programs.sqlite` | 3 | 4 | 1 |
| `screenings.xlsx` | 3 | 2 | 4 |

按成功顺序保存到 `bundle/`、`bundle-2/`、`bundle-3/`。每份配置只读对应文件。关闭窗口后，按[换版与复核](#换版与复核)接入其中一份配置。调用 `lookup_record({"show":"SKY-08"})` 应得到 `{"hall":"月球厅","minutes":"27"}`。内部参数 `key` 不对外开放。预览后换文件会使审核失效，运行时文件变化也会被拒绝。

### 使用自己的单表文件

```sh
npm run adapt-desk -- --out .any2mcp/showtimes --file ./current.tsv --file ./next.xlsx
```

- 重复 `--file` 可列出 1 至 4 份[数据集](#可识别的来源)，各最多 512 KiB、2048 条记录和 64 列。窗口按传入顺序编号，预览时才读取所选文件。临时示范文件在每次 CLI 调用后移除。公式请用[计算模板窗口](../files/sheet-desk.md)。
- 填工具名、一个唯一查找列和 1 至 3 个答案列。字段名可与表头不同，须以英文字母开头，仅含英文字母、数字、下划线，避免重名和保留词。窗口接受 3 至 7 组示范，可按「＋ 训练行」补充。每格 1 至 256 个 UTF-16 码元，不含控制或格式字符及首尾空白。

### 无头验收

运行 `npm run adapt-desk -- --out .any2mcp/planetarium-check --check`。只用合成表，不能与 `--file` 同用。

[验收脚本](../../examples/adapt-desk/check.mjs)核对错误末行、示范复用、列映射、未知键、错误或多余字段，以及关窗后的 SDK 重启。它还会在预览后和运行中替换只改动 `SKY-08` 片长的文件，检查拒绝和恢复。输出含 `before.png`、`preview.png`、`after.png` 和 `checks.json`。

## 本机网页计算

只用已审核、无需登录的本机页面和合成数据。GET 及试按任何候选按钮都须无副作用。先审阅[库存页](../../examples/widget/inventory.html)，运行 `node examples/widget/app.mjs` 并保持服务在线。另开终端进入仓库根目录，粘贴服务打印的完整地址，含 `/inventory`。

```sh
work=$(mktemp -d)
printf '库存页完整地址 > '
read -r page
cat > "$work/lesson.json" <<'JSON'
{
  "version": 1,
  "name": "available_units",
  "examples": [
    { "input": { "held": "5", "stock": "23" }, "output": { "available": "18 units" } },
    { "input": { "held": "12", "stock": "8" }, "output": { "available": "-4 units" } },
    { "input": { "held": "3", "stock": "11" }, "output": { "available": "8 units" } }
  ]
}
JSON
node dist/cli.js preview-adapt "$work/lesson.json" \
  --source "calculator=$page" --confirm-read
```

确认预览显示 `widget`、内容摘要正确且 `ready` 为真。在同一终端输入审核过的 `pin`，允许运行内联脚本并试按按钮。

```sh
printf '已核对的预览指纹 > '
read -r pin
node dist/cli.js adapt "$work/lesson.json" \
  --source "calculator=$page" --confirm-read --confirm-samples --confirm-run \
  --pin "$pin" --out "$work/bundle"
```

用客户端加载 `$work/bundle/mcp.json`，调用 `available_units`。新输入 `{"stock":"19","held":"3"}` 应得到 `{"available":"16 units"}`。后续调用仍需原页面服务在相同地址运行。

### 页面限制与排查

- 每次预检向指定的 `http://127.0.0.1:高端口/简单路径` 发送一次匿名 GET，仅接收最多 512 KiB 的 UTF-8 HTML。拒绝查询串、片段、重定向、压缩响应和 Cookie。离线浏览器禁用脚本并阻断子请求，仅按静态结构判断类型。
- 表格混用表单、同屏结果混用隐藏控件会报 `ADAPT_WEB_AMBIGUOUS`。纯脚本生成首屏、外部脚本、嵌套页面或图片均不支持。
- 生成、验收和调用会重新读取页面。审核指纹不符报 `ADAPT_PIN`，学习期间页面变化报 `ADAPT_WEB_CHANGED`，请核对后重新预览。交互页先比对摘要，再在独立离线上下文执行副本。静态表格发布后允许更新数据行，仍检查表头、列位置与匹配键。
- 用 `node --test test/adapt-web.test.mjs` 复现同一示范从单屏计算迁移到多步向导，并通过独立 MCP 客户端验证两版工具。

## 直接使用软件自带示例

运行 `npm run adapt-libraries -- --out .any2mcp/collection`。[示例](../../examples/adapt/libraries.mjs)先校验 Lodash 和 Inflection 的文件摘要，再用各自的文档训练。每个函数只需补一条独立验收。

```json
{
  "name": "hyphens",
  "check": { "input": { "text": "ParcelBox" }, "output": { "normalized": "parcel-box" } }
}
```

仅明确批准的 JavaScript 方法可用 `check`。参数个数须唯一确定文档签名，多参数按位置写 `arg1`、`arg2` 等。验收输入不能出现在文档里，也不参与选择签名或顺序。改用完整 `examples` 时，训练行须出自文档，最后一行仍须独立。

两个函数各自有三条示例。生成器根据另两条任务训练记录推断先做 `kebabCase`，再做 `pluralize`。第三条任务记录验收后，新客户端调用 `collection_slug({"label":"--OrderEntry--"})` 得到 `{"slug":"order-entries"}`。

## 排练室报价

[换源实验](../../examples/adapt/demo.mjs)把[首次报价](#命令)的示范交给三套来源。除 CSV 和 Python 程序外，先审阅[本机网页](../../examples/adapt/rooms.html)和[另一套计费程序](../../examples/adapt/studio.py)。

在装有 Python 3 的环境运行 `npm run adapt -- --out .any2mcp/rooms`。已构建时也可直接运行 `node examples/adapt/demo.mjs --out .any2mcp/rooms`。

| 目录 | 价目表 | 房号、单价、赠送分钟的列号 | 计算程序与结果位置 |
| --- | --- | --- | --- |
| `web/` | 本机静态网页 | 3、4、2 | `studio(length, bonus, price)` 返回字典，取 `count` 和 `due` |
| `csv/` | CSV | 2、1、4 | `meter(rate, booked, allowance)` 返回元组，取下标 2 和 0 |
| `xlsx/` | 调换列顺序、倒序写入各行的 XLSX | 4、3、1 | 复用 `meter.py`，重新验收 |

列号从 1 开始，元组下标从 0 开始。示范只给出业务字段和答案。每版分别学习三个部分。

- `tariffs` 用 R-01、R-02 学习查表，用 R-03 复验。输入别名 `studio` 对应内部参数 `key`，只返回单价和赠送分钟。
- `calculator` 用三组输入从两个候选函数中选择方法、参数顺序和结果字段，第四组复验。只计满半小时和就近取整的算法都未通过训练。
- `room_quote` 用 R-04、R-05 推断两步间的参数传递，R-06 验收。`from` 只允许房号交给查询工具，计费程序接收使用分钟数、赠送时长与单价。

网页在第一轮后关闭。查看 `csv-preview.json` 和 `xlsx-preview.json` 的 `changes`，前者更换价目表和计费程序，后者只换价目表。要手动复核最后一次迁移，在仓库根目录预览，核对新来源、候选和变化后，将第二条命令中的 `XLSX_PIN` 换成本次预览的 `pin`。

```sh
d=.any2mcp/rooms
node dist/cli.js preview-adapt "$d/lesson.json" \
  --source "tariffs=$d/rooms.xlsx" --source "calculator=$d/meter.py" \
  --candidate calculator.nearest --candidate calculator.meter --previous "$d/csv/adapt.json"
```

```sh
node dist/cli.js adapt "$d/lesson.json" \
  --source "tariffs=$d/rooms.xlsx" --source "calculator=$d/meter.py" \
  --candidate calculator.nearest --candidate calculator.meter --previous "$d/csv/adapt.json" \
  --pin XLSX_PIN --confirm-samples --confirm-run --out "$d/reviewed-xlsx"
```

`checks.json` 记录映射、真实 MCP 调用和拒绝结果。R-07 使用 20 分钟，赠送 20 分钟，应收 0 分。R-08 的结果见[首次报价](#命令)。三版分别改动网页表头、CSV 单价或计费公式，当前连接应拒绝报价。恢复来源并重启后，R-09 使用 90 分钟，无赠送，应收 3 段共 825 分。脚本还检查过期预览、漏授权、多余参数和直接调用内部工具都被拒绝。

在 `.any2mcp/rooms` 下选一份 `csv/mcp.json`、`xlsx/mcp.json` 或 `web/mcp.json` 接入 stdio 客户端。三版工具同名，每份配置只授权对应价目表、Python 程序和两个内部工具。使用网页版时，先在仓库根目录按原端口重启页面，用完按 Ctrl+C 停止。

```sh
port=$(node -p "require('./.any2mcp/rooms/launch.json').port")
node examples/adapt/app.mjs "$port"
```

## 验证本机安装包

保留已构建的源码仓库及依赖，切换到含可信 `node_modules/any2mcp/dist` 的目录。将下方源码路径换为实际路径。界面和样例来自仓库，预览、学习与服务使用安装包。

```sh
node /绝对路径/Any2MCP/examples/adapt-desk/window.mjs --out planetarium-installed --installed --check
node /绝对路径/Any2MCP/examples/adapt/demo.mjs --installed --out ./room-test
```
