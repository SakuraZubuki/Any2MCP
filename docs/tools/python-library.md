# 批量学习 20 个 Python 标准库操作

[批量示例](../../examples/library/python.mjs)只使用四个受支持的标准库模块。它会先检查本机可用签名，生成待审核计划，学习参数顺序和输出字段，最后为每项创建独立的 MCP 配置并传入一组新样例。需要项目依赖和可用的 Python 3 运行时。如果本机缺少所需函数，脚本会停止并指出缺少的函数。

## 单独运行

在仓库根目录使用一个尚不存在的输出目录。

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

## 可用操作

| 模块 | 数量 | 用途 |
| --- | ---: | --- |
| `calendar` | 3 | 闰年判断、日期对应的星期、月首星期及天数 |
| `colorsys` | 2 | RGB 与 HSV 双向换算，使用 0 到 1 的分量 |
| `unicodedata` | 4 | 单个字符的类别、东亚宽度类别、规范组合类编号，文本规范化 |
| `math` | 11 | 三种取整、平方根、绝对值、角度与弧度转换、反正弦、反余弦、反正切和二维方向角 |

计划为每项提供两到三组训练样例和一组独立留出。比如三种取整操作都尝试 `ceil`、`floor` 和 `trunc`，以正负小数区分行为。RGB 转换同时尝试 HSV 和 HLS。日期、颜色等多参数操作要根据示范匹配参数位置。工具名由示例指定，最终绑定的函数和参数位置可在 `python-kit.json` 复核。

[验收数据](../../examples/library/validate.mjs)独立写明每项的输入和期望值，批量学习时不会收到这些答案。对三个反三角函数的新样例，以小于 `1e-14` 弧度的绝对误差容纳不同系统数学库的末位差异，其他结果逐字段精确核对。这些样例用于回归检查，实际调用仍需采用各函数支持的输入范围。

## 查看审核和授权证据

- `python-plan.json` 包含来源摘要、候选方法与示范。来源路径由调用方单独批准。
- `python-preview.json` 包含精确的计划摘要和调用次数上界。本例预估上界为 178，包含候选试算、独立留出及首条重放。脚本用 `--expect-plan` 绑定同一计划，检查缺少来源授权或计划摘要失配时无法发布。
- `py-tools/` 保存学出的声明。只有整批通过后才会生成该目录。学习报告中的 `authorization` 为 `none`。
- `profiles/index.json` 列出 20 份配置。每份只给一个对应的 `--allow-python` 模块、一个 `--allow-function` 工具别名和相同的 `--only`，并固定单项 `--pin`。脚本逐份启动真实 MCP 服务，检查列出的工具和实际返回，结果写入 `trials.json`。

## 加入现有工具库

在[综合工具库](library.md)运行命令中加入 `--with-python` 即可。若原本有 170 项操作，增加这 20 项后共有 190 项。总数取决于安装环境和已启用的选项。

```sh
npm run library -- --out .any2mcp/combined-python \
  --with-python --with-images --with-calc --with-lsp --with-office --with-units
```

添加 `--live` 可在验收后打开试用窗口。用 `npm run try-library` 重开时也要带上 `--with-python`、原有选项和独立核对的目录摘要。窗口只向本次选定的工具授予执行权限。综合示例还会检查其余配置以及最终的运费服务都没有获得 Python 函数权限。综合搜索期间，获准的候选可以收到用于试算的合成数据。请勿换用敏感样例。
