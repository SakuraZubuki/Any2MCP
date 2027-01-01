# 从整份工具目录里学习一项任务

本机实验同时使用系统命令、程序帮助、Pandoc、LibreOffice、ICU、VS Code 语言服务、CSV 和自有 MCP 插件。默认情况下，客户端只提供输入输出与示范时观察到的中间值，不提供工具名、候选子集、列名或工作流。

在生成命令末尾加 `--live`，可以在验收后搜索操作并实际运行。也可凭独立保存的目录摘要，用 `npm run try-library` 再次打开已有目录。见[客户端用法和运行边界](../desktop/trial.md)。

## 一次生成可浏览的工具库

安装开发依赖后，从仓库根目录运行。需 Node.js 20.19+，建议给完整实验预留几分钟。每次使用一个新目录。

```sh
npm ci --ignore-scripts
npm run library -- --out .any2mcp/library --with-lsp --with-office
```

[演示程序](../../examples/library/demo.mjs)会运行已支持的本机工具、已审阅的[配送插件](../../examples/peer/service.mjs)和合成样例。仅在受信环境运行。`--with-office` 与 `--with-lsp` 可以分别省略。运行时会把样例及部分中间值交给目录里的候选。请勿替换为敏感数据。

打开 `.any2mcp/library/index.html`，按来源筛选或输入“拼音”“JSON”“grams”。选择一项操作，检查它的字段和固定摘要，再打开单项配置。顶部可以切换十二笔新货单。离线页面基于保存的实测结果及测试数据展示路线，不会发起新调用。

| 文件 | 适用场景 |
| --- | --- |
| `tasks/shipping_fee/mcp.json` | 仅计算运费。输入 `{"parcel":"BOX-103"}` 应得到 `{"fee":"1200"}`，单位为分 |
| `trials.json` | 独立客户端对每项基础操作传入的实际参数和核对过的返回值。离线页可展开查看 |
| `profiles/index.json` | 全部单项配置索引，每项包含文件名、字段、来源类型和版本摘要 |
| `profiles/a2m_*.json` | 每份配置只公开对应的一个基础操作。使用独立的 `mcpServers` 键，可在客户端按需选择 |
| `studio.json` | 启动具备学习和新建任务权限的服务。它可以试用获准操作，仅交给受信任的客户端 |
| `resources.json` | MCP 客户端实际读到的分组资源索引与三个可选提示词 |
| `catalog.json`、`lesson.json`、`decision.json`、`results.json` | 分别记录获准操作、请求、选择与验证、十二笔独立调用 |
| `tools/`、`packages.csv`、`delivery.mjs` | 已学习清单和本机数据、插件入口。配置通过绝对路径引用它们，请原地保留 |

配置可用于支持 stdio 的 MCP 客户端。打开 JSON 文件只会显示配置，系统不会修改任何客户端。完整工具目录和安装包都仅保留在本机。要换机器或移动目录，请重新生成。

## 按需扩充工具库

`--with-*` 可以独立选用。下面的命令启用全部来源，需先审核本机程序和样例。只试用部分来源时，在生成和重开命令中保留同一组选项。

```sh
npm run library -- --out .any2mcp/books --with-lsp --with-office --with-units \
  --with-calc --with-images --with-python --with-jsdoc --with-sheet
```

核对生成报告的 `pin`，再输入该值。`--check` 执行窗口验收，去掉它可手动试用。

```sh
printf 'PIN > '
read -r PIN
npm run try-library -- --library .any2mcp/books --pin "$PIN" --with-lsp --with-office \
  --with-units --with-calc --with-images --with-python --with-jsdoc --with-sheet --check
```

下面是这台 macOS 机器逐项增加来源时的运费学习记录。各行按顺序累加选项。各批次使用当时的搜索规则，空缺表示没有记录。

| 新增选项 | 新增操作 | 目录总数 | 检查方案 | 提前过滤 | 实际调用 |
| --- | --- | ---: | ---: | ---: | ---: |
| [基础配置](#120-项操作从何而来)含 `--with-lsp --with-office` | 8 类来源 | 120 | 2020 | — | 470 |
| `--with-units` | 32 项 [Darwin units 换算](units.md) | 152 | 2436 | 96 | 470 |
| `--with-calc` | 16 项[固定算术](../files/calc.md) | 168 | 3016 | 264 | 470 |
| `--with-images` | 2 项[图像读取](../../examples/library/images.mjs) | 170 | — | 270 | 470 |
| `--with-python` | 20 项 [Python 标准库操作](python-library.md) | 190 | 3058 | 200 | 502 |
| `--with-jsdoc` | 32 项 [Lodash 与 Inflection 操作](jsdoc-demo.md) | 222 | 3002 | 76 | 465 |
| `--with-sheet` | 5 项[计算模板任务](../files/sheet-library.md) | 227 | 3137 | 86 | 465 |

完整目录有 14 类来源。各批次的运费任务都只保留查货单、查区域和计费三步，未获得图片、Python、JavaScript 或工作簿权限。168、170、190 项三次实验得到相同的任务指纹。扩充至 227 项后仍通过 3 组复验和 12 笔新订单核验。

- **搜索范围**　默认搜索全目录，`lesson.json` 不指定候选，`tasks/shipping_fee/report.json` 记录实际考虑的工具。在 152 项实验中加 `--scoped` 后只搜索 CSV 和两个插件方法，仍需推断字段与顺序，实际调用降为 17 次。
- **表格**　`--with-calc` 用临时用户配置和数字模板运行，`--with-sheet` 从工作簿和示范学习，逐项授权文件及工具。两者可分开启用，均需要 macOS 和可信的 LibreOffice Calc。
- **图片**　用八张合成标签中的三张示范。`measure` 读取宽、高和像素数，只授权 macOS 的 sips、ImageMagick 7 和 ExifTool。`read_mark` 只使用带英文模型的 Tesseract 读取纸面编号。二者共用图片清单，其他工具无图集权限。参见[读取器要求](../files/raster-engine.md)。
- **JavaScript**　先审核两份自包含程序。脚本将固定摘要的副本写入输出目录，核对文档答案和独立样例，再逐项调用。请原地保留文件。

## 用数字示范区分单位

`--measure` 需要 `--with-units`，即使运费实验启用 `--scoped`，仍用完整目录运行[数字实验](../../examples/library/measure.mjs)。复现 152 项实验时，去掉下方的 `--with-calc` 并换用新目录。

```sh
npm run library -- --out .any2mcp/full --with-lsp --with-office --with-units --with-calc --measure
```

两份示范只给 `x`、`y`，省略中间值。打开离线页或查看 `measure.json`。

- **唯一匹配**　2 → 5.08、3.5 → 8.89 选出英寸换厘米。独立验证 8.125 → 20.6375，再核对 6 个新输入。`tasks/panel_width/mcp.json` 仅授权这一项换算。
- **五种匹配**　2 → 2000、3.5 → 3500 都符合乘 1000。再试 1.001 和 12 仍无法区分，系统返回 `GENERATE_AMBIGUOUS`，不创建 `scaled_amount`。`a2m_compare` 的 `unitQuestions` 列出五个方向。实际使用时需由示范者确认单位。

演示分别确认以下两种含义，每个方向各用两次训练调用，再用留出样例验证并重放。两项任务的工具指纹与发布摘要不同，各自只授权一种换算。

| 业务确认 | 新客户端实测 | 配置 |
| --- | --- | --- |
| 千克换克 | 0.375 kg → 375 g | `tasks/mass_in_grams/mcp.json` |
| 升换毫升 | 0.375 L → 375 mL | `tasks/volume_in_ml/mcp.json` |

[配送与回退实验](../maintenance/recorded.md)将千克换成克后交给插件计费。[四步配送实验](../workflows/warehouse.md)单独批准 50 项操作，包括 XLSX 查询和网页操作。

## 120 项操作从何而来

这是本机一次实测，数量随已安装程序和版本变化。按独立清单计数，多个操作可能使用同一程序，也可能有重复语义。

| 来源 | 数量 | 如何发现 |
| --- | ---: | --- |
| [命令行工具包](toolpacks.md) | 42 | 已审核的固定调用方式与真实程序试运行 |
| [命令行帮助](help.md) | 13 | 程序帮助中的参数证据与独立调用 |
| [Pandoc](../../src/pandoc.ts) | 4 | 格式列表和实际转换 |
| [LibreOffice](../files/office.md) | 4 | 使用一次性配置验证 Writer 与 Calc |
| [ICU](icu.md) | 45 | 本机列出 758 个转换标识符，选取支持的 45 项逐一验证，包含规范化、转写和码位查看 |
| [语言服务器](../desktop/lsp.md) | 9 | JSON、CSS、HTML 的格式化、文档符号、折叠范围。当前限已核实的 macOS VS Code 1.151.0 |
| [CSV](../files/dataset.md) | 1 | 按 `parcel` 列查合成货单。多列都满足唯一性时需给出审核过的键 |
| [本地 MCP 插件](peer.md) | 2 | 官方 SDK 发现三个方法，只有两个符合显式只读条件并通过样例 |

## 为什么需要示范中间值

合成货单同时记录了出库和退货信息。计费规则是每 500 克一档，不满一档向上取整，单价按区域变化。前两笔中，两个方向的费用巧合相同。

| 货单 | 出库仓区、区域、重量 | 出库费 | 退货仓区、区域、重量 | 退货费 |
| --- | --- | ---: | --- | ---: |
| BOX-101 | H-10、East、820 克 | 240 | H-30、North、430 克 | 240 |
| BOX-102 | H-20、West、2035 克 | 900 | H-40、South、1400 克 | 900 |
| BOX-103 | H-40、South、1850 克 | 1200 | H-10、East、410 克 | 120 |

运行 `npm run walkthrough` 可用[本机网页](../../examples/walkthrough/demo.mjs)替换 CSV。程序识别可见表格并推断主键，接入两个已验证的本地 MCP 方法。第一轮只给输入输出，系统返回 `GENERATE_AMBIGUOUS`。第三笔留作验证，不能查看正确答案来挑选方案。第二轮通过 `a2m_learn` 提供以下示范。

```json
{
  "name": "shipping_fee",
  "maxSteps": 3,
  "maxCalls": 512,
  "examples": [
    {"input":{"parcel":"BOX-101"},"via":["H-10","East"],"output":{"fee":"240"}},
    {"input":{"parcel":"BOX-102"},"via":["H-20","West"],"output":{"fee":"900"}},
    {"input":{"parcel":"BOX-103"},"output":{"fee":"1200"}}
  ]
}
```

`via` 是观察到的中间值序列。第一项代表第一步返回、第二步实际接收的值，第二项代表第二步返回、第三步实际接收的值。输入和输出都是普通字符串字段。系统必须找到能在各条示范上持续给出这些值的同一字段。多个字段碰巧相同且都能解释时，仍须补充证据。

- 至少两条训练记录标记 `via`，每条有 1 至 3 项，长度一致。每个位置都必须有变化。没有观察到中间值的其他训练行可以省略。最后一条一定省略。
- 一条轨迹描述连续步骤，允许后面的步骤同时使用其他上游数据。例如计算运费还需要第一步查到的重量。程序会自动推断重量来自哪一列。独立并行分支可沿用普通[样例搜索](../workflows/generate.md)。
- 系统不把 `via` 作为运行时常量。生成包只保留合成的字段引用、指纹和统计。演示程序在独立的 `lesson.json` 中保存合成教学数据。
- 某一步已无法满足观察值，或最后一步的返回无法向任何目标字段提供正确值时，可以停止试用该方案。搜索仍有 4096 个方案和 512 次调用的上限。超出时停止，不按当前最佳匹配发布。
- 生成的工作流分为货单查询与配送插件两个角色。学习成功后，单项配置只使用一个数据表和两个插件方法，底层操作均不可直接调用。实测更换插件入口内容会使旧授权失效。

## 让人纠正软件返回成功但业务含义有误的结果

在生成上述目录后，可在同一台具备已核实 VS Code 语言服务器和 ICU 的机器上运行以下实验。工作目录必须来自你刚核实过的本机安装。两条命令使用不同的学习范围，分别输出新任务，不修改最初的 120 项目录或运费服务。

```sh
npm run names -- --library .any2mcp/library
npm run glossary -- --library .any2mcp/library
```

[第一次实验](../../examples/library/names.mjs)在 45 个 ICU 转换和 3 个 JSON 语言服务操作中学习。输入 `{"document":"{\"title\":\"长沙\"}"}`。工作流格式化文档，再把汉字转为带调拼音，最后把声调标记转成数字。选取的三条示范都通过，但对照十四条事先给出的独立期望值，`a2m_check` 报告两个 `formatted` 字段不匹配。程序再用独立客户端运行相同输入，核对报告是否与实际差异一致。`names.json` 保留记录，出现两次差异是本次软件版本的观察结果。

| 输入 | 通用转写实测 | 参考读音 |
| --- | --- | --- |
| 成都 | `cheng2 dou1` | `cheng2 du1` |
| 长沙 | `zhang3 sha1` | `chang2 sha1` |

[第二次实验](../../examples/library/glossary.mjs)提供一份[含 19 个地名与带调拼音的演示词表](../../examples/library/cities.json)，其中没有数字调号的最终输出。它将`北京`和`上海`的观察顺序调整为先取带调拼音、再格式化。此时查表和通用转写都匹配，两条路线仍有歧义。随后加入已核实的`成都`纠正示范。系统选出词表查询、JSON 格式化、调号转数字的流程。`南京`仍是留出行。`长沙`的读音在词表中，但没有作为选择路线的训练示例。

新任务 `reviewed_label` 使用相同输入输出结构。检查上述十四条和额外的西安、哈尔滨共十六条，包含用于纠正的成都。表外杭州被拒绝。这里验证的是有限词表和工作流合成，无法据此推断任意地名的正确读音。只接受与词表键完全一致的紧凑 JSON，字段顺序、空格、内容或表版本变化均需重新核对。原始实验配置单独保留用于对照。

| 文件 | 用途 |
| --- | --- |
| `names.json` | 原始任务、检查计数与差异记录 |
| `glossary.json` | 修正后的样例、所选步骤和实际结果 |
| `reviewed/reviewed_label/mcp.json` | 只使用词表和两个转换功能的精确查询配置 |

## 只导出已有清单

`export-profiles` 是安装包内的独立 CLI 功能。它不会替你批准任何操作。以下示例仅选择已经验证的排序操作。

```sh
node dist/cli.js export-profiles --tools .any2mcp/library/tools \
  --allow-pack sort --only sort_unique --out .any2mcp/sorting
```

每个子进程只会注册对应单项工具。导出检查名称、只读标记、工具指纹和清单版本，然后一起发布到新目录。该步骤验证配置的可启动性与授权范围，业务效果需要在学习或独立复验时另行检查。`npm run library` 另有[逐项复验](../../examples/library/validate.mjs)，针对刚生成的配置执行合成输入并保存结果。导出上限为 256 项，支持 `--pin` 复核已有的清单摘要。

## 分组浏览

将 `studio.json` 中的配置交给受信任的客户端后，可以先通过 MCP `resources/list` 获取索引。`resources/read` 读取 `any2mcp://catalog/index`，再按需取 `any2mcp://catalog/lsp` 等已批准分组。分组记录含工具名、来源类型、结构化字段和指纹，单位换算还给出量纲、源单位和目标单位，不包含入口路径、程序返回的帮助文本或样例数据。权限或版本变化后读取失败。只有目录索引中明确存在的 URI 才能读取。

`prompts/list` 提供 `teach_from_examples`、`compare_routes` 与 `verify_after_change`。选择提示词只会返回静态文字，不会启动学习或写入。支持基础工具调用的客户端也可直接使用[学习服务的五项工具](../workflows/studio.md)。
