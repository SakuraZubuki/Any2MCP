# 从两份 XLSX 模板学会考务排班

输入 `{"exam":"EX-35"}`，只读 MCP 工具 `exam_plan` 返回 `{"rooms":"8","spare":"17","proctors":"18"}`。这场考试有 199 名考生，每间教室有 27 个座位。需要 8 间教室，空余 17 个座位。每室安排两名监考员，另加两名巡视员，共 18 人。

[默认示例](../../examples/sheet/demo.mjs)从 CSV 查询考试登记信息。[网页登记表](#网页登记表)改从本机网页查询，并换用两份列顺序不同的工作簿。两版共用业务示范和验收答案。全部数据均为合成数据，示例只计算人数，不会分配人员、预订教室或修改排班表。

## 本机复现

两版都需要 Node.js 20.19+、npm 和 macOS 上可用的 `sandbox-exec` 与 [LibreOffice Calc](calc.md)。计算会多次启动无头进程。请在仓库根目录运行，输出目录须尚未创建。

```sh
npm ci --ignore-scripts
npm run build
node examples/sheet/demo.mjs --out .any2mcp/exam-test
```

再次运行时请更换输出目录，例如 `node examples/sheet/demo.mjs --out .any2mcp/exam-test2`。验证独立安装包时，保留仓库依赖，在已经安装 `node_modules/any2mcp` 的测试目录执行以下命令。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/sheet/demo.mjs" --installed --out ./exam-installed
```

脚本在新目录内创建[两份模板](../../examples/sheet/templates.mjs)、一份只改动巡视阈值的对照模板、示范和配置。工作簿由[固定写入器](../../examples/sheet/workbook.mjs)生成，文本表头和显式公式分开编码。学习前请先审阅文件及其来源，只使用获准的本机单工作表模板。系统将支持的数字和公式重建到隔离的临时表中交给 Calc 复算。

## 第一步，找出输入和结果列

`inspect-sheet` 列出每列的类型、依赖和文件摘要。教学时用 `--pin` 固定源文件，用 `--confirm-sheet` 确认复算。教学示范只有业务字段和预期答案，字段值均为规范整数字符串。最后一组单独用于验收。

| 文件            | 输入列               | 工作簿中的计算                                                     | 实际公开字段               |
| --------------- | -------------------- | ------------------------------------------------------------------ | -------------------------- |
| `seating.xlsx`  | A 每室容量、B 考生数 | C 向上取整计算所需教室，D 计算空余座位，E 计算超出首室的人数       | C 为 `rooms`、D 为 `spare` |
| `staffing.xlsx` | A 考场数             | B 计算场内监考，C 计算巡视人数，D 按旧制计总数，E 按现行办法计总数 | E 为 `proctors`            |

[考场示范](../../examples/sheet/seating.json)将考生数放在每室容量之前，两个输出字段也与表内顺序相反。工作簿没有保存计算结果。以第二行为例，C 的公式是 `ROUNDUP(B2/A2,0)`，D 的公式是 `C2*A2-B2`。12 个候选映射中仅有一个满足训练示例。选中这两列后，调用者只会收到所需教室数和空余座位数。

[监考示范](../../examples/sheet/staffing.json)刻意保留了两套都能解释小场次的算法。旧制始终安排一名巡视员，现行办法在超过三间考场时改为两名。

| 考场数 | 旧制 D 列 | 现行 E 列 | 首次学习 | 完整学习 |
| -----: | --------: | --------: | -------- | -------- |
|      2 |         5 |         5 | 训练     | 训练     |
|      3 |         7 |         7 | 训练     | 训练     |
|      4 |         9 |        10 | 独立验收 | 训练     |
|      7 |        15 |        16 | 未提供   | 独立验收 |

第一次只提供前三条。仅凭两条训练样例无法选出 D 或 E，必须报告 `SHEET_AMBIGUOUS`。第二次明确把四间考场的答案用于训练，并另给七间考场的答案独立验收。脚本还会把最后一条答案故意改成 15，要求得到 `SHEET_HOLDOUT_FAILED`。两次失败都不能留下可用工具。

## 第二步，学习如何传递字段

[项目](../../examples/sheet/project.json)列出三个候选工具。每个来源的 `from` 限定可用输入，减少无关的表格复算。项目允许两种数字列都传到考场表，也允许考场表的两个结果都进入监考表。项目没有指定哪个数字字段要传给哪个参数。

从[登记表](../../examples/sheet/exams.csv)查到的第一个值是考生数，第二个是每室容量。两版都用 `generate` 根据 EX-31 和 EX-32 的最终答案推断传递关系，用 EX-33 独立验收。可在 `generated.json` 检查执行顺序和参数。CSV 版的结果如下。

| 工具       | 推断出的输入                                                 |
| ---------- | ------------------------------------------------------------ |
| `exams`    | `key` 取 `input.exam`                                        |
| `seating`  | `students` 取 `exams.value_1`，`capacity` 取 `exams.value_2` |
| `staffing` | `rooms` 取 `seating.rooms`                                   |

## 第三步，验证发布配置与文件变化

两版都通过真实 stdio MCP 客户端调用唯一公开的 `exam_plan`，将三场新考试的验收结果写入各自的 `checks.json`。保留输出目录和运行环境，即可将 `bundle/mcp.json` 导入本机客户端。CSV 版只授权指定 CSV、两份原模板和对应工具。网页版还需按下文重启登记页。

| 考试号 | 考生数 | 每室座位 | 考场数 | 空座数 | 监考和巡视总人数 |
| ------ | -----: | -------: | -----: | -----: | ---------------: |
| EX-34  |     54 |       18 |      3 |      0 |                7 |
| EX-35  |    199 |       27 |      8 |     17 |               18 |
| EX-36  |    290 |       28 |     11 |     18 |               24 |

两版都会把巡视阈值从 `>3` 临时改成 `>2`。EX-34 正好需要 3 间考场，按新规则会从 7 人变成 8 人。已连接的服务必须拒绝调用。脚本恢复原文件后，用新的 stdio 进程核对 EX-36。CSV 版的监考模板只含 1、5、9、12 间考场的记录，改动前后 16 个公式缓存值完全一致。该版还会检查 `refresh.json` 的状态为 `healthy`。

单独试用考场表时必须同时指定文件和已学习的工具名。CSV 版还会检查缺少任一授权、文件错配、输入含多余前导零、未知考试号、多余字段和直接调用内部工具都会失败。

```sh
d=.any2mcp/exam-test
node dist/cli.js inspect-sheet "$d/seating.xlsx"
node dist/cli.js call seating '{"capacity":"20","students":"108"}' \
  --tools "$d/tools" --only seating \
  --allow-sheet "$d/seating.xlsx" --allow-sheet-tool seating
```

最后一条命令应返回 `{"rooms":"6","spare":"12"}`。

## 网页登记表

[网页示例](../../examples/sheet/web.mjs)可单独运行。除上述本机环境外，还需 Chrome 和装有 openpyxl、XlsxWriter 的 Python 3。脚本不会安装这些软件。先在仓库根目录安装项目依赖并构建，已完成的步骤可跳过。

```sh
npm ci --ignore-scripts
npm run build
python3 -c 'import openpyxl, xlsxwriter'
node examples/sheet/web.mjs --out .any2mcp/web-exams
```

验证独立安装包时，保留仓库依赖，在已安装 `node_modules/any2mcp` 的测试目录中运行。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/sheet/web.mjs" --installed --out ./web-exams
```

脚本在 `127.0.0.1` 启动[静态登记页](../../examples/sheet/web-exams.html)。`learn-table` 用[三组查询](../../examples/sheet/web-table.json)中的前两组训练，第三组独立验收。它按第三列考试号查找，只返回第四列已报名人数和第二列单室座位。校区、候补人数和楼栋表都不传出。

[Python 脚本](../../examples/sheet/web-office.py)只生成合成工作簿。复用原示范时须重新学习列映射，Calc 仍在隔离的临时表中复算。

- openpyxl 生成的 `rooms.xlsx` 没有缓存答案。A 列考生数取 `exams.registered`，B 列容量取 `exams.seats`，顺序与 CSV 版相反。C、D 列仍是考场数和空座数。
- XlsxWriter 生成的 `staff.xlsx` 接收 `seating.rooms`。现行监考总人数从 E 列移至 D 列。

发布配置只授权登记页来源、两份指定工作簿和对应工具，不授予 Python 或 CSV 访问权限。缺少网页授权时不能读取页面。除上述验收外，脚本还会单独把表头“已报名”改成“待审核”，确认服务拒绝返回排班结果，再恢复原表头。

验收结束后登记页会关闭。复用配置前，先从 `launch.json` 取回原端口，在仓库根目录重启页面。以下命令使用源码版的输出目录。

```sh
port=$(node -p "require('./.any2mcp/web-exams/launch.json').port")
node examples/sheet/web-app.mjs "$port"
```

保持服务运行，将 `.any2mcp/web-exams/bundle/mcp.json` 加载到本机 stdio 客户端，调用 `exam_plan`。结束后按 Ctrl+C 停止页面服务。
