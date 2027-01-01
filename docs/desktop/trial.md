# 在本机试用工具与生成任务

这是随源码提供的中文客户端。它用官方 SDK 连接 stdio 服务，从 `tools/list` 取得实际字段，在一个新的浏览器窗口中显示表单。点击运行会发出真实的 `tools/call`。客户端不会替你改动其他软件的 MCP 配置。请使用已审核的程序和非敏感样例。

需要 Node.js 20.19+、npm、已安装的 Chrome 或 Playwright Chromium。先在源码仓库根目录依次运行 `npm ci --ignore-scripts` 和 `npm run build`。使用 Playwright Chromium 时，设置 `ANY2MCP_BROWSER=chromium`。示例的 `--out` 均须指向全新目录。退出时关闭浏览器窗口。

## 选一种入口

| 想做什么 | 命令 | 可以先试 |
| --- | --- | --- |
| 观察同一任务由三条流程核对 | `node examples/quotes/demo.mjs --out .any2mcp/quotes-live --live` | 交换左右货号，查看差价符号。[实验细节](../workflows/quotes.md) |
| 在同一入口切换六项任务 | `node examples/workbench/demo.mjs --out .any2mcp/workbench-live --live` | 选择 `locate_book`，输入 `004`。选择 `rank_scores`，编辑第二列数值。[所需本机程序](../workflows/portfolio.md) |
| 查找某一个基础操作 | `node examples/library/demo.mjs --out .any2mcp/library-live --live` | 搜索“拼音”，选择一个操作，修改例子再执行。[可选工具包](../tools/library.md) |
| 从多轮示范生成新任务 | 见[教学工作台](../workflows/teacher.md#用展馆目录试一次) | 另行启动教学服务，需要明确授予录制及发布权限 |

生成与验收可能耗时数分钟。所有示例中的 `index.html` 都可独立查看验收时的结果，实时执行需要窗口仍在运行。窗口在执行期间会锁定选择项，避免重复提交。换任务或改参数会立即清除旧答案。多行输入支持选择 LF 或 CRLF，展开“查看本次调用参数”可以检查转义后的实际请求。

## 重新打开已验证的工具库

按[工具库生成命令](../tools/library.md#用数字示范区分单位)建立 `.any2mcp/full`。该命令会向四组本机程序传入合成数据，请先核对范围。

创建和打开目录时都加 `--with-sheet`，可试用[五份计算模板](../files/sheet-library.md)。选择 `sheet_print_run`，填写 `copies` 为 `317`、`slots` 为 `16`、`proofs` 为 `5`，应得到 `sheets` 为 `25`、`blanks` 为 `3`。尝试自选表格可用[模板教学](../files/sheet-desk.md)。

用 [JavaScript 示例](../tools/jsdoc-demo.md)扩充目录时，创建和打开都加 `--with-jsdoc`。试试 `js_pluralize`，将 `arg1` 改为 `child`，应返回 `children`。每次调用只把一个已批准的源文件、一个导出名和一个工具名交给服务。与下列其他选项合用可查看[完整目录](../tools/library.md)。

使用[Python 标准库操作](../tools/python-library.md)时，在创建与打开目录两次命令中都加 `--with-python`。在 `py_monthrange` 中用 `2000` 年、`2` 月检查 `days` 为 `29`，改为 `2100` 年后应为 `28`。

如需同时使用[图片工具](../tools/library.md#按需扩充工具库)，在生成和重新打开时分别加 `--with-images`。本机扩展目录中选择 `measure`，输入 `label5`，得到 320、146 与 46720。选择 `read_mark`，输入 `label7`，得到 `8927`。

保存你审核过的生成输出顶层 `pin`。在同一台机器、相同位置，输入保存的目录摘要，并传入与生成时相同的可选软件授权。若生成时未启用某组能力，请去掉相应开关。

```sh
printf 'PIN > '
read -r PIN
node examples/trial/library.mjs --library .any2mcp/full --pin "$PIN" \
  --with-lsp --with-office --with-units --with-calc
```

加 `--check` 会在无头浏览器中逐项比对表单参数，并为每类来源实际执行一项合成测试。若要测试全部基础操作，生成工具库时已经逐一建立了独立 SDK 连接，调用结果保存在 `trials.json`。为减少本机程序互相影响，验收时给 ICU、Office 和 Calc 单独的执行时段。运行完整测试时，建议等其他大批量验证结束。

[工具库客户端](../../examples/trial/library.mjs)只从固定的本机工具类型、合成数据文件 `packages.csv` 和仓库自带配送插件构造授权。它先复算目录摘要、核对实际 MCP 清单和各操作指纹，然后关闭全目录连接。用户点击时重新构造一个只允许被选工具的子进程，核对单项版本和输入输出结构。执行后立即关闭连接。启动配置不取自 `profiles/*.json` 或网页。

## 试用自己的多任务包

使用[两个命令行任务的生成示例](../workflows/generate.md#一次生成两项业务能力)得到 `.any2mcp/two` 后，输入单独保存的整包摘要。这个示例只需 `cut`、`sort`、`wc` 和运行客户端的浏览器。

```sh
printf 'PIN > '
read -r PIN
node examples/trial/app.mjs rank_scores review_list --tools .any2mcp/two --pin "$PIN" \
  --allow-pack cut --allow-pack sort --allow-pack wc
```

[启动器](../../examples/trial/app.mjs)把参数传给本仓库的 `serve-batch`。请明确列出所有任务名、授权和版本摘要。联合入口还需传入 `--agree-as` 和之前审核的名称。关闭窗口后服务退出。该入口不会根据保存的命令字符串启动外部客户端。

## 支持范围与信任边界

- 多任务入口支持最多 16 项，基础工具库支持最多 256 项。目录必须完整、名称唯一，工具必须声明只读且非破坏性。当前表单要求输入与输出均由必填字符串字段组成，枚举使用下拉菜单。
- 工具说明是声明。必须另行审核获准程序、插件、文件和地址的真实行为。摘要可以发现内容变化，不能证明作者身份。可操作的本机程序通过自身权限访问资源。
- 浏览器界面离线运行，禁用外部资源、下载和服务工作线程，不读取已有浏览器账号。连接只允许当前主页面提交已列出的名称和通过约束检查的参数。任务进程仍可访问明确授权的本机应用。请勿输入密码或个人资料。
- 客户端调用前后重新核对工具声明，只把通过输出检查的结构化结果作为文字显示。发生错误时显示有限的原因，不把返回的 HTML 或任意错误详情作为界面内容执行。
