# 一份示范，多个来源

从 [安装包里的四行 CSV](../installation.md) 开始，或者打开[中文工作台](adapt-desk.md)，演示一次场次编号到影厅、片长的查表。换成另一张列顺序不同的表，复用同一份示范。若目标涉及多个程序，参考[排练室报价](adapt-demo.md)和[文档示例](#直接使用软件自带示例)。

## 命令

安装依赖并执行 `npm run build`。以下命令使用仓库内的合成数据，在仓库根目录运行。先检查[价目表](../../examples/adapt/rooms.csv)、[计算程序](../../examples/adapt/meter.py)和[示范](../../examples/adapt/lesson.json)。

```sh
node dist/cli.js preview-adapt examples/adapt/lesson.json \
  --source tariffs=examples/adapt/rooms.csv \
  --source calculator=examples/adapt/meter.py \
  --candidate calculator.meter
```

在返回的 `sources` 中检查名称、来源类型、内容摘要、候选和需要的权限。确认 `ready` 为真后，把下方 `REVIEW_PIN` 替换成预览的 `pin`。预览只检查证据能否用于后续学习，不能保证执行结果正确。

```sh
node dist/cli.js adapt examples/adapt/lesson.json \
  --source tariffs=examples/adapt/rooms.csv \
  --source calculator=examples/adapt/meter.py \
  --candidate calculator.meter \
  --pin REVIEW_PIN --confirm-samples --confirm-run --out .any2mcp/room-bundle
```

客户端使用新目录里的 `mcp.json`，只会看到 `room_quote`。用 `{"room":"R-08","minutes":"101"}` 调用，应收到 `{"blocks":"4","cents":"1440"}`。第三笔任务验收通过后才生成这个目录。不要移动目录里的文件或移除原始来源。

## 输入的含义

- `version` 固定为 1。`name` 指定对客户端公开的任务名称，不能和来源重名。`examples` 中每个 `input` 和 `output` 都是以业务字段命名的字符串对象。最后一行保留给验收。训练时每个字段都要有至少两个不同值，每组内输入不能重复。
- 一个来源可以只写任务示范。指定 `--source records=文件` 后，同组示范用于学习内部能力和验证公开任务。这两层复用同一条留出记录。需要不同的验收集时，应显式填写 `sources`。
- 多来源用 `sources` 数组，每项有 `name` 和一组独立的 `examples`。一项对应一个 `--source 标识=位置`。来源标识只用于配对。输入文件不能提供路径、URL、命令、权限、提供方类型或要执行的程序。
- `from` 可以限制某个来源接收的数据，例如 `["input.minutes","tariffs.included","tariffs.unit"]`。省略时允许搜索器尝试来自任务输入和前序步骤的兼容值。多个来源都将看到试算数据，请只提交每一方都可接收的示范，必要时显式限制。`from` 使用业务输出名，即便内部单值字段名为 `result`。任务训练样本还可带 `via` 交接值，参见[中间观察](../../src/generate/project.ts)。最终验收行不接受 `via`。
- 最多 8 个来源。来源示范 3 至 8 条，网页计算器和向导最多 7 条。独立任务示范 3 至 12 条。默认搜索深度 3、每个工具使用一次、搜索上限 128 次调用。可分别调整 `maxSteps`、`maxUsesPerTool` 和 `maxCalls`，最大值为 4、4 和 512。来源学习和验收另计。
- 路径由本次命令的工作目录解析。预览与生成使用相同的来源、候选和可选的上版记录。输入改动或位置改变都应重新预览。

## 可识别的来源

| 来源 | 结构证据与限制 | 生成时的额外批准 |
| --- | --- | --- |
| [数据集](../files/dataset.md) | CSV、TSV、JSON 对象数组、独立 SQLite、普通 XLSX 或 ODS。按扩展名调用有限解析器，核对实际结构。示范只有一个键，可返回多个字段 | 无 |
| [公式工作簿](../files/sheet.md) | 同一 `.xlsx` 后缀下，普通数据和行公式分别采用两种结构检查。公式依赖与计算只接受支持的子集，由本机 Calc 复核 | `--confirm-run` |
| [本机网页](adapt-web.md) | 只接受明确指定的 `http://127.0.0.1:高端口/路径`。通过禁用页面脚本的快照识别静态表格、同屏计算或多步向导。表格为单键，计算为单输出 | 预览与生成均需 `--confirm-read`，交互页另需 `--confirm-run` |
| [Python](../tools/python.md) | 有类型标注的受限 `.py` 纯函数，或 `stdlib:calendar`、`stdlib:math`、`stdlib:colorsys`、`stdlib:unicodedata` 的已支持函数。检查签名及解释器版本 | `--candidate 标识.方法` 可重复，另需 `--confirm-run` |
| [JavaScript](../tools/jsdoc.md) | 有文档示例的自包含 `.js`、`.cjs`。按实际调用、类型与输出检查方法和参数顺序。支持下述独立验收写法 | 一个 `--candidate 标识.方法` 和 `--confirm-run` |
| [WebAssembly](../tools/wasm.md) | 受限整数计算模块。读取导出签名后才试算支持的同参数个数的导出。只接受单输出 | `--confirm-run` |

所有生成都要求 `--confirm-samples`。文件结构有疑问、示范存在多种解释、留出失败或超出支持范围时停止。查表和复算不会根据答案在两类解释之间切换。其余现有提供方仍可通过专用学习、导入和目录组合入口使用。

## 直接使用软件自带示例

`npm run adapt-libraries -- --out .any2mcp/collection` 使用锁定的 Lodash 和 Inflection，先校验两个开发依赖的文件摘要。这个[示例](../../examples/adapt/libraries.mjs)给每个函数一条独立验收，训练来自程序自身的文档。代码中业务任务的示范单独提供。

```json
{
  "name": "hyphens",
  "check": {
    "input": { "text": "ParcelBox" },
    "output": { "normalized": "parcel-box" }
  }
}
```

这种 `check` 只适用于明确批准的 JavaScript 方法。相同参数数量必须只对应一种已记录的签名。多个参数时要求按位置写 `arg1`、`arg2` 等。选择签名和顺序时不能参考这条验收的值。它的输入不能在文档里出现。如果改用完整 `examples`，训练行需能在文档示例中找到，最后一行仍要独立。

两个函数各自有三条示例。生成器根据另两条任务训练记录推断先做 `kebabCase`，再做 `pluralize`。第三条任务记录验收后，新客户端调用 `collection_slug({"label":"--OrderEntry--"})` 得到 `{"slug":"order-entries"}`。

## 换版与复核

每次发布保存以下证据。

- `adapt.json` 记录本次示范摘要、来源内容和位置摘要、哪些来源被选中、复核摘要和运行时摘要。它不保存供下次执行的参数或权限。
- `report.json` 给出预览、受选步骤、字段连线、搜索开销和独立验收计数。`report.adapt.pin` 对应本次复核，`report.pin` 约束生成后的服务。两者用途不同。
- `tools/` 只保留被选中的能力，工作流或团队文件列出协作关系。`mcp.json` 只授予这些能力需要的运行权限。这里包含本机路径，应留在本机。

如果要换源，给预览和生成都加 `--previous 旧目录/adapt.json`。命令核对旧记录校验和与示范摘要，报告 `changes`，要求使用新复核摘要和新目录。原来源可以离线。旧记录是本机变更对照，校验和不提供身份认证，单靠这些用例也无法证明所有输入等价。原配置不会自动切换到新目录。

预览不会调用用户提供的函数或页面脚本。Python 检查会启动本地解释器，网页检查会读取明确授权的文档并启动本机浏览器。生成可能运行模块初始化代码。只使用可信、授权、无副作用的来源。来源识别不提供通用沙箱。静态表格学习时核对文档摘要，运行时允许数据更新并检查已学结构。交互页运行时仍要求文档摘要一致。写入流程继续使用已有的独立授权与回读机制。
