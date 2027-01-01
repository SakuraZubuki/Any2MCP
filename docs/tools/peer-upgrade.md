# 给只读工作流更换本机 MCP 插件版本

当一个已经发布的工作流需要换用新版自有插件时，先保留旧入口和原包。审核人分别批准两个入口，并给出每个受影响方法的预期结果。Any2MCP 在新旧服务上实际复验这些样例，再跑原来的整条业务流程。通过后生成一个新目录和新 `pin`，旧包仍可使用。

**只用于已逐行审核、可离线运行的自有单文件服务。** 复验会执行两个版本的代码，并把样例输入交给它们。请使用无敏感内容的合成数据，预先检查本地依赖。只读声明和示例验证不能证明所有行为都安全，进程限制也不能替代沙箱。入口格式和执行边界见[本机 MCP 服务](peer.md)。

## 跑一次完整演示

在已经安装依赖的仓库根目录运行 `npm run build && node examples/peer-upgrade/demo.mjs`。[演示](../../examples/peer-upgrade/demo.mjs) 使用[教学工作台](../workflows/teacher.md#用展馆目录试一次)的录制会话和真实 MCP 客户端，所有数据在临时目录中处理。

1. 先学习[旧插件](../../examples/peer/service.mjs)的配送区与运费方法，再从[合成展品表](../../examples/peer-upgrade/items.csv)学习展厅查询。通过两轮示范录制 `item_hall → delivery_zone → freight_cost`，第三轮独立验证，发布双角色工具 `shipping_estimate`。
2. [新版插件](../../examples/peer-upgrade/delivery-v2.mjs)将费率与路线合并为一份表，并用整数计算不足半千克的计费份数。它保留服务名 `museum-logistics`，版本从 `1.0.0` 变为 `1.1.0`。
3. [方法审核单](../../examples/peer-upgrade/review.json)为两个别名分别提供三组样例。新旧插件都需要通过各自的训练与留出验证。接着重放[业务项目](../../examples/peer-upgrade/project.json)的三组展品报价，核对原工作流和角色分配完全相同。
4. 分别启动新旧包导出的 MCP 服务。两者都只公开 `shipping_estimate`，各自只获批所需的一个插件入口。输入未在业务案例中出现的展品 `J64`，重量 `1501` 克，两次都返回南区 `South`、时效 `4` 天、运费 `1200` 分。

## 保留新旧包以便复查

下面的命令先在新临时目录录制示例，再执行与演示相同的换版操作。请先审核两个入口及样例。示例使用的 `delivery.mjs` 是旧插件的副本。

```sh
npm run build
work=$(mktemp -d)
pin=$(node --input-type=module - "$work" <<'JS'
import { teachDelivery } from './examples/peer-upgrade/demo.mjs'
const { policy } = await teachDelivery(process.argv[2])
console.log(policy.pin)
JS
)
node dist/cli.js refresh "$work/project.json" --recorded \
  --bundle "$work/original/shipping_estimate" --pin "$pin" \
  --confirm-samples --out "$work/updated" \
  --replace-peer "$work/review.json" \
  --allow-peer "$work/delivery.mjs" --allow-peer "$work/delivery-v2.mjs" \
  --allow-peer-tool delivery_zone --allow-peer-tool freight_cost \
  --allow-dataset "$work/items.csv"
```

检查 `$work/updated/report.json` 的诊断、受影响的步骤和验证结果，确认新 `pin` 后再使用 `$work/updated/mcp.json`。运行配置会包含获批的本地路径，请留在本机。审核单和项目文件含有样例，同样应妥善保管。原包在 `$work/original/shipping_estimate`。如需继续使用任一版本，请保留对应的入口和数据文件。

## 准备自己的审核单

每次 `--replace-peer` 指向一个 UTF-8 JSON 普通文件，大小最多 512 KiB，最多同时提交 16 份。拒绝符号链接、重复键、额外字段和无效编码。审核单只接受以下四项。

| 字段 | 含义 |
| --- | --- |
| `version` | 数字 `1`，表示审核单格式 |
| `previous` | 原清单 `contract.sourceDigest`，等于旧入口文件的 SHA-256 摘要 |
| `next` | 新入口文件的 SHA-256 摘要，两个摘要均为 64 位小写十六进制 |
| `examples` | 以本地别名为键，每项为 3 至 12 组 `{input, output}`，字段和值符合原方法的必填字符串约束 |

在仓库根目录运行 `shasum -a 256 examples/peer/service.mjs examples/peer-upgrade/delivery-v2.mjs` 可对照示例审核单。摘要绑定原始字节，换行也会影响结果。审核单不接受启动命令、文件路径、网络地址或额外方法配置。

- 每个来源独立进行一对一换版。旧摘要必须被原包引用，新摘要不能已在原包中使用。一次操作不能把多个旧入口合并到同一新入口，也不能串联或重复替换。
- 为本次涉及的所有任务中使用该来源的本地别名逐一提供样例。相同工具指纹只验证一次。别名冲突、同一入口的同一方法使用多个别名、漏项或多项都会被拒绝。未被工作流选中的插件方法不会自动开放。
- 每个方法的输入组必须互异，最后一组单独留出，前面各组的预期输出至少有两种。旧版与新版分别用新进程复核留出组。只将输入交给服务。两边的结构化结果必须分别与审核单完全一致。
- `--allow-peer` 分别批准旧入口和新入口。`--allow-peer-tool` 使用本地别名，继续保留工作流需要的其他授权。审核单没有授权作用。`--confirm-samples` 确认可以执行样例。`--recorded` 用于教学录制的工作流，项目使用 `sources: "granted"` 和原业务输入输出。
- `--pin` 必须来自审核过的旧版本。目标目录必须尚不存在，且在原包之外。换版不能与 `--restore` 同时执行。

## 如何判断失败原因

预检会先核对整批离线审核单、授权、输入输出及入口摘要，然后启动真实服务检查所有相关方法，最后才执行样例。服务名必须保持不变，旧版本字符串必须与原清单一致，新版本字符串必须不同。系统不推断版本号的大小关系。工具定义摘要、方法名、输入输出结构和只读标注均需一致。方法重命名或调整参数需要重新审核和学习。

| 错误码 | 应检查的内容 |
| --- | --- |
| `REFRESH_PEER_FILE`、`REFRESH_PEER_EXAMPLES` | 文件格式、组数、字段限制和样例区分度 |
| `REFRESH_PEER_SCOPE`、`REFRESH_PEER_COVERAGE` | 入口和别名授权、来源配对、方法覆盖或重名 |
| `REFRESH_PEER_VERSION`、`REFRESH_PEER_INTERFACE` | 服务与版本、可启动性、方法签名和只读声明 |
| `REFRESH_PEER_TRAINING`、`REFRESH_PEER_HOLDOUT` | 方法调用或输出与预期不符，分别检查训练和留出样例 |
| `REFRESH_PEER_BASELINE`、`REFRESH_REVIEW_RESULT` | 旧包的业务基线失败，或完整工作流结果有差异 |
| `REFRESH_PEER_SOURCE_CHANGED`、`REFRESH_PEER_REVIEW_CHANGED`、`REFRESH_SOURCE_CHANGED` | 核验期间的文件变化，重新检查入口、审核单、原包和数据 |

新旧入口均从核验过的字节副本启动。发布前再次检查原包、入口和审核单，任何差异都会阻止发布。样例只覆盖已测试的输入，不能证明所有输入都等价。例如审核单中的运费方法没有单测东区，业务回放仍能发现东区计价变化。[专项测试](../../test/peer-upgrade.test.mjs)包含这个案例，可运行 `npm run build && node --test test/peer-upgrade.test.mjs` 复现。
