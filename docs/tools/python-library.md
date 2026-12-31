# 批量学习 20 个 Python 标准库操作

[批量示例](../../examples/library/python.mjs)从四个标准库模块生成审核计划，学习参数顺序和输出字段，再为每项导出一份独立的 MCP 配置并验证新输入。需要 macOS 或 Linux 上可信的 Python 3。仅用非敏感数据，参见[运行器与限制](python.md#运行器与限制)。

## 单独运行

在仓库根目录指定新目录。脚本会直接试算受支持的函数，如需先看计划再批准执行，请按[批量审核与生成](#批量审核与生成)操作。

```sh
npm ci --ignore-scripts
npm run python-library -- --out .any2mcp/python-library
```

已有构建产物时可运行 `node examples/library/python.mjs --out .any2mcp/python-second`。要验收安装包，请保留仓库和开发依赖，在已安装本地 `node_modules/any2mcp` 的测试目录执行以下命令。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/library/python.mjs" --installed --out ./python-installed
```

查看 `checks.json` 的 `total` 和 `verified`，本例都应为 20。每份 `profiles/a2m_py_*.json` 可单独导入支持 stdio 的客户端。配置使用绝对路径，请保留当前安装和目录。

例如，打开 `profiles/a2m_py_monthrange.json` 对应的服务，调用 `py_monthrange` 并传入 `{"year":"2024","month":"3"}`，预期得到 `{"firstWeekday":"4","days":"31"}`。星期序号从星期一的 0 起算，4 表示星期五。所有参数与结果字段均以字符串传递。

## 标准库范围

桥接程序在固定名单中用 [inspect.signature](https://docs.python.org/3/library/inspect.html#inspect.signature) 验证签名，跳过参数数目不固定、带默认值或无法核实的方法。标准库函数行号记为 0。下表列出了在本机 CPython 3.15.2 上逐一验证的函数。批量示例缺少中间一列所需的任一函数时会停止。输入格式见[单函数指南](python.md#示例格式和推断规则)。

| 来源 | 本批生成的 20 项 | 可单独学习的其他方法 |
| --- | --- | --- |
| [stdlib:calendar](https://docs.python.org/3/library/calendar.html) | `isleap`、`weekday`、`monthrange` | — |
| [stdlib:math](https://docs.python.org/3/library/math.html) | `ceil`、`floor`、`trunc`、`sqrt`、`fabs`、`degrees`、`radians`、`asin`、`acos`、`atan`、`atan2` | `cos`、`sin`、`tan` |
| [stdlib:unicodedata](https://docs.python.org/3/library/unicodedata.html) | `category`、`east_asian_width`、`combining`、`normalize` | — |
| [stdlib:colorsys](https://docs.python.org/3/library/colorsys.html) | `rgb_to_hsv`、`hsv_to_rgb` | `rgb_to_hls`、`hls_to_rgb`、`rgb_to_yiq`、`yiq_to_rgb` |

`calendar.monthrange(2024, 2)` 的首项可能是整数或星期枚举，桥接程序统一为整数。CPython 3.9.6 和 3.15.2 都返回 `3`、`29`，即月首为星期四，当月 29 天。本批的 RGB 与 HSV 分量都在 0 到 1 之间。

计划为每项提供两到三组训练样例和一组独立留出。比如三种取整操作都尝试 `ceil`、`floor` 和 `trunc`，以正负小数区分行为。RGB 转换同时尝试 HSV 和 HLS。日期、颜色等多参数操作要根据示范匹配参数位置。工具名由示例指定，最终绑定的函数和参数位置可在 `python-kit.json` 复核。

[验收数据](../../examples/library/validate.mjs)独立写明每项的输入和期望值，批量学习时不会收到这些答案。对三个反三角函数的新样例，以小于 `1e-14` 弧度的绝对误差容纳不同系统数学库的末位差异，其他结果逐字段精确核对。这些样例用于回归检查，实际调用仍需采用各函数支持的输入范围。

## 批量审核与生成

执行 `npm run build` 后，可自行编写计划或使用示例生成的 `python-plan.json`。根对象为 `{"version":1,"tools":[...]}`，每项含 `name`、`snapshot`、`candidates`、`examples`，可选 `bind` 使用 `["rate=monthly"]` 形式。`snapshot` 填入已核对的 `sourceDigest`。计划不含程序路径，必须逐个批准引用的来源，不能遗漏或多给。以下命令假设使用完整示例计划。预览只查签名与预算，不试算候选。

```sh
node dist/cli.js inspect-python stdlib:calendar
PLAN=.any2mcp/python-library/python-plan.json
node dist/cli.js preview-python-kit "$PLAN" \
  --allow-python stdlib:math --allow-python stdlib:calendar \
  --allow-python stdlib:colorsys --allow-python stdlib:unicodedata
```

核对来源、输入、候选和调用上限后，在同一终端填入返回的 `planDigest`。父目录须已存在，输出目录须为新目录。

```sh
node dist/cli.js learn-python-kit "$PLAN" \
  --allow-python stdlib:math --allow-python stdlib:calendar \
  --allow-python stdlib:colorsys --allow-python stdlib:unicodedata \
  --expect-plan 已审核的计划摘要 --confirm-python --out .any2mcp/approved
```

每批最多 8 个来源、32 项工具和 1024 次试算，包含独立留出及首行重放。提交前重新核对全部来源，整批通过才发布。可用 `export-profiles` 按工具拆分授权。

## 查看审核和授权证据

- `python-preview.json` 记录计划摘要和调用上界，本例为 178 次。脚本会检查缺少来源授权或计划摘要失配时无法发布。
- `py-tools/` 保存学出的声明。只有整批通过后才会生成该目录。学习报告中的 `authorization` 为 `none`。
- `profiles/index.json` 列出 20 份配置。每份只给一个对应的 `--allow-python` 模块、一个 `--allow-function` 工具别名和相同的 `--only`，并固定单项 `--pin`。脚本逐份启动真实 MCP 服务，检查列出的工具和实际返回，结果写入 `trials.json`。

## 加入现有工具库

在[综合工具库](library.md)运行命令中加入 `--with-python` 即可。若原本有 170 项操作，增加这 20 项后共有 190 项。总数取决于安装环境和已启用的选项。

```sh
npm run library -- --out .any2mcp/combined-python \
  --with-python --with-images --with-calc --with-lsp --with-office --with-units
```

添加 `--live` 可在验收后打开试用窗口。用 `npm run try-library` 重开时也要带上 `--with-python`、原有选项和独立核对的目录摘要。窗口只向本次选定的工具授予执行权限。综合示例还会检查其余配置以及最终的运费服务都没有获得 Python 函数权限。综合搜索期间，获准的候选可以收到用于试算的合成数据。请勿换用敏感样例。
