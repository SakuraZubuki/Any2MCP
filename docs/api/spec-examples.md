# 用示范选出 OpenAPI 查询接口和返回列

只知道展品编号和期望的名称、位置时，给出至少三组示范。Any2MCP 会从获准接口中找出能唯一解释训练数据的操作、键列和返回列，最后一组单独复验。若查询还要连接其他工具，可先用[路线查询视图](#路线查询视图)在内存中比较不同组合。已知操作和键列，或接口需要路径、查询参数时，使用[显式按键查询](spec.md#数组按键查询)。

这两种探索都只访问**无参数 GET 对象数组**。请求只发往已批准的本机服务，查找键、输出别名和期望答案留在本地。每个 GET 都会读取完整响应，请只批准已审核、无需认证且全部记录都获准读取的只读操作。[GET 的安全语义](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.1)无法保证具体实现没有副作用。

## 运行馆藏示例

在已安装依赖的仓库根目录运行 `npm run build && node examples/spec-examples/demo.mjs`。[演示](../../examples/spec-examples/demo.mjs)启动[合成服务](../../examples/spec-examples/catalogue.mjs)，通过 CLI 学习工具，再用 MCP SDK 客户端调用，退出时清理临时清单。

[接口文档](../../examples/spec-examples/openapi.json)包含三个结构相同的目录。只批准 `museum_inventory` 和 `reserve_inventory`。`archive_inventory` 虽然也能给出正确答案，因未获授权，全程收到零次请求。[示范文件](../../examples/spec-examples/samples.json)只写编号、希望使用的输出名和期望值。

```json
[
  { "input": { "key": "X17" }, "output": { "item": "湖畔", "hall": "H-10" } },
  { "input": { "key": "Y38" }, "output": { "item": "林间", "hall": "H-20" } },
  { "input": { "key": "Z12" }, "output": { "item": "溪谷", "hall": "H-30" } }
]
```

| 阶段 | 请求 | 结果 |
| --- | --- | --- |
| 离线检查 | 无 | 检查候选操作、响应声明及示范格式 |
| 前两组训练 | `GET /museum` 和 `GET /reserve` 各一次 | 唯一匹配为 `museum_inventory`，按 `code` 查找，把 `title` 返回为 `item`，把 `display.hall` 返回为 `hall` |
| 独立复验 | 重新 `GET /museum` 一次 | 用已选规则重查训练行，再验证 `Z12` |
| 业务调用 | `GET /museum` 一次 | 输入未示范的 `J64`，得到 `{"item":"深海","hall":"H-40"}` |

## 选择规则及限制

- 明确批准一个 `http://127.0.0.1:非特权端口` 来源和 1 至 8 个忽略大小写后互不重复的 [operationId](https://spec.openapis.org/oas/v3.1.0.html#operation-object)。任一候选声明不合要求，整批都不会发起请求。成功学习共需候选数加一次 GET。
- 每次 GET 限 5 秒、512 KiB、1 至 256 条记录。按[数组查询规则](spec.md#接受范围和失败提示)核验所有记录和字段。只尝试顶层必填字符串或整数作键，整列须非空且按 Unicode NFC 规范化后唯一，匹配时使用原文。重复列仍可作为另一键的输出。
- 提供 3 至 12 组按 NFC 规范化后不同的 `input.key`，每个键最多 256 个 UTF-16 代码单元，首尾不能有空白。每组须使用相同的 1 至 15 个输出别名，忽略大小写后不能重复或取名 `key`。所有值均为字符串，布尔值写作 `"true"` 或 `"false"`。每个别名的训练输出至少有两种值。
- 每个别名须对应一列，且该列与全部训练值逐行相符。不同别名不能共用一列。操作、键列或列分配不唯一时停止学习。留出行不用于消除歧义，复验失败也不会自动换接口。
- 每次调用只访问选中的操作并核对整份数组，返回所选别名。行顺序可以变化，工具不会另选列或来源。

## 在真实 FastAPI 应用上复现

[另一个 Python 应用](../../examples/spec-examples/app.py)用类型声明生成上述三条路由的文档。可复用[导入指南](spec.md#用真实-fastapi-服务验证)中的 Python 3.12、FastAPI 0.115.12、Pydantic 2.11.5 和 Uvicorn 0.34.2 环境。两个示例是独立服务，请先确保端口 8432 空闲。Node 演示无需这些 Python 依赖。

在该 Python 环境中从仓库根目录启动服务。

```sh
python -B -m uvicorn app:app --app-dir examples/spec-examples \
  --host 127.0.0.1 --port 8432 --no-access-log
```

另开终端，在同一环境和仓库根目录从本地代码导出文档。确认两项操作都获准读取后再执行 `import-spec`。

```sh
npm run build
work=$(mktemp -d)
python -B examples/spec-examples/app.py > "$work/openapi.json"
base=http://127.0.0.1:8432
node dist/cli.js import-spec "$work/openapi.json" --origin "$base" \
  --candidate museum_inventory --candidate reserve_inventory \
  --examples examples/spec-examples/samples.json --name exhibit_location \
  --confirm-read --tools "$work/tools"
node dist/cli.js call exhibit_location '{"key":"J64"}' \
  --tools "$work/tools" --allow-origin "$base" --only exhibit_location
```

`--candidate` 逐项批准，`--confirm-read` 只确认本轮读取。示范模式不能混用 `--operation` 或 `--lookup-key`。导入报告仍为 `authorization: "none"`，调用时需另行授权。末行应返回上表中的 `深海` 和 `H-40`。

## 路线查询视图

如果还要用展厅代码查询配送区，[路线学习器](../workflows/discover.md#声明和授权)可以先比较各个来源的键列和返回列。[查询视图接口](../../src/spec/relations.ts)按 `code` 检索 `museum_inventory` 的 `display_hall`，输入 `J64` 应读到 `H-40`。用 `node --test test/spec-relations.test.mjs` 运行[馆藏样本测试](../../test/spec-relations.test.mjs)，核对离线准备阶段没有请求，首次加载各请求一次 `/museum` 和 `/reserve`，之后的查询只读内存。

两个接口各有 5 个展开后的标量字段。其中 `serial`、`code`、`title` 可作唯一键，每个键能返回其余 4 列，共 24 条关系。上面的 FastAPI 版本也验证了相同的请求次数和字段位置。

- `prepareSpecRelations(document, origin, approved)` 同步执行离线检查。每次调用返回的 `load()` 都会按操作名字典序逐个请求，每个操作一次。读取或验证失败时抛出 `SPEC_RELATIONS_UNAVAILABLE`，整批丢弃。接口间没有同一时刻的快照保证。
- `position` 记录原始操作名 `operation`、顶层键列 `key` 和展开后的列名 `column`，如 `display.hall` 对应 `display_hall`。即使值相同，不同操作或列也各自保留。实际数据中没有合法唯一键的接口贡献零条关系。
- `read(key)` 精确匹配并返回字符串，未命中返回 `undefined`。`keys()` 每次提供新的键迭代器。两者只查内存，重新加载不会改动已有索引。视图序列化为 JSON 时只保留 `position`，不要把键或中间结果展开写入日志、报告和清单。
- 视图只用于搜索。确定候选后仍须用示范和独立留出样例复验真实操作。

## 项目接入与检查

在[项目生成](../workflows/generate.md)中用 `kind: "spec-examples"`，提供本地别名 `name`、来源 `origin`、内嵌 OpenAPI 对象 `document`、操作名数组 `candidates` 和示范数组 `examples`。生成时单独使用 `--allow-origin`、逐项 `--allow-operation`、`--confirm-read` 和 `--confirm-samples`。工具示范和项目端到端样例都要通过。

清单保留 `operation`、`lookup.key`、列与别名的对应关系 `examples.bindings`、原始字段路径和类型、候选列表、示范数量及来源与绑定摘要。清单不保存真实响应或示范行。文档中的字段名、枚举值和操作名可能入清单，名称检查无法识别所有敏感信息，导入前请审核。示范只证明这些输入在当前服务上符合预期。

| 错误码 | 排查方向 |
| --- | --- |
| `SPEC_EXAMPLES_OPTIONS`、`SPEC_EXAMPLES_CANDIDATES` | 批准列表、命令选项、操作和响应声明 |
| `SPEC_EXAMPLES_INVALID`、`SPEC_EXAMPLES_VARIATION` | 输入重复、别名不一致或训练输出缺乏变化 |
| `SPEC_EXAMPLES_UNAVAILABLE` | 请求失败或响应无法完整核验。不可用的候选不能用来排除其他解释 |
| `SPEC_EXAMPLES_NO_MATCH`、`SPEC_EXAMPLES_AMBIGUOUS` | 没有可行解释或解释不唯一。可增加能区分候选的训练记录并另留一组验证 |
| `SPEC_EXAMPLES_DRIFT`、`SPEC_EXAMPLES_HOLDOUT` | 重新读取的训练记录已变化，或独立留出结果不符 |

运行 `npm run build && node --test --test-concurrency=1 test/spec-examples.test.mjs test/spec-relations.test.mjs test/spec-lookup.test.mjs test/spec.test.mjs` 可复现[示范选取](../../test/spec-examples.test.mjs)、[查询视图](../../test/spec-relations.test.mjs)及 OpenAPI 回归测试，覆盖真实请求计数、重读、同值列、多源竞争、重复键、整批失败和最终绑定的一致性。
