# 用示范选出 OpenAPI 查询接口和返回列

有几份已知只读、允许本机访问的目录接口，想按一个编号返回名称和位置，却不知道哪个接口能提供这组值。先明确批准允许读取的操作，再给出至少三组示范。Any2MCP 会在批准范围内选择唯一能解释训练示范的接口、键列和输出列。最后一组留作独立复验。

示范模式只读取文档明确声明的**无参数 GET 数组**。查找键、输出别名和预期答案都留在本地。每次 GET 会读取整份数组，请只批准自己审核过、无需认证、可将整份响应交给此工具的服务。按照 [RFC 9110 的安全方法说明](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.1)，GET 的语义无法保证实际实现没有副作用。

## 运行馆藏示例

在已经安装项目依赖的仓库根目录执行 `npm run spec-examples`。[演示](../../examples/spec-examples/demo.mjs)启动[合成的 HTTP 服务](../../examples/spec-examples/catalogue.mjs)，通过 CLI 学习工具，再用真实 MCP SDK 客户端调用它。临时清单在退出时清理。

[接口文档](../../examples/spec-examples/openapi.json)有三个相同结构的目录。只批准 `museum_inventory` 和 `reserve_inventory`。第三个目录 `archive_inventory` 的内容与正确答案完全相同，但没有授权，整个实验中对它的请求数为零。

[示范文件](../../examples/spec-examples/samples.json)只包含样例值和想要的输出名。

```json
[
  { "input": { "key": "X17" }, "output": { "item": "湖畔", "hall": "H-10" } },
  { "input": { "key": "Y38" }, "output": { "item": "林间", "hall": "H-20" } },
  { "input": { "key": "Z12" }, "output": { "item": "溪谷", "hall": "H-30" } }
]
```

| 阶段 | 服务收到的请求 | 实际结果 |
| --- | --- | --- |
| 离线检查 | 无 | 检查两项授权、GET 声明、响应约束和示范格式 |
| 前两组训练 | `GET /museum` 和 `GET /reserve` 各一次 | 唯一匹配为 `museum_inventory`，按 `code` 查找，将 `title` 返回为 `item`，将 `display.hall` 返回为 `hall` |
| 独立复验 | 重新 `GET /museum` 一次 | 用已选规则重查训练记录，再验证第三组 `Z12` |
| 业务调用 | `GET /museum` 一次 | 查询从未示范过的 `J64`，得到 `{"item":"深海","hall":"H-40"}` |

## 在真实 FastAPI 应用上复现

可选的 [Python 应用](../../examples/spec-examples/app.py)独立实现上述三条路由，并从类型声明生成 OpenAPI 文档。实机验证使用 Python 3.12、FastAPI 0.115.12、Pydantic 2.11.5 和 Uvicorn 0.34.2。普通 Node 演示和运行已学习的 MCP 工具均无需这些 Python 依赖。

在已备好这些依赖的环境中，选择一个空闲的本机端口并启动应用。

```sh
python -B -m uvicorn app:app --app-dir examples/spec-examples \
  --host 127.0.0.1 --port 8432 --no-access-log
```

另开终端，在同一环境和仓库根目录运行以下命令。第一步从本地代码直接导出文档。请确认这两个操作允许访问后再执行带 `--confirm-read` 的命令。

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

导入时 `--candidate` 逐项指定文档中的 [operationId](https://spec.openapis.org/oas/v3.1.0.html#operation-object)，`--confirm-read` 只确认本轮示范读取。导入报告保留 `authorization: "none"`，运行时仍要独立批准来源。示范模式不能混用 `--operation` 或 `--lookup-key`。若已知道操作和匹配键，或接口需要原有的路径、查询参数，可以使用[显式按键查询](spec-lookup.md)。

## 选择规则及限制

- 只支持 `http://127.0.0.1:非特权端口` 和 1 至 8 个明确批准的操作。先检查全部候选，任一声明不受支持时不会发请求。读取成功最多需要候选数加一次 GET。每次最多 5 秒、512 KiB、256 条记录，不跟随重定向、外部引用和分页链接。
- 沿用[数组查询的类型约束](spec-lookup.md#接受范围和失败提示)。所有记录都要符合声明，即使该记录或列没有参加输出。仅尝试顶层必填字符串或整数作为键。按原文精确匹配，整列键必须非空且按 Unicode NFC 规范化后唯一。[JSON Schema 的数组唯一约束](https://json-schema.org/draft/2020-12/json-schema-validation#section-6.4)针对整条记录，无法保证某一列唯一。
- 提供 3 至 12 组不同的 `input.key`。示范键最多 256 个 UTF-16 代码单元，首尾不能有空白。每组必须提供相同的 1 至 15 个输出别名。所有示范值均为字符串，布尔值写作 `"true"` 或 `"false"`。训练部分的每个输出别名至少有两种不同的值。
- 每个别名都要与某一列的全部训练值逐一相符。两个别名不能共用一列。若有多个可行的操作、键列或列分配，会拒绝学习。最后一组的预期值不会参与取舍。独立复验失败也不会自动换一个接口。
- 返回值只含所选别名，完整的字段类型、原始路径及匹配规则保留在工具清单内。每次调用只访问最终选定的操作并核对整份数组。结果顺序可以变化。运行时不会自动改用其他列或查找其他来源。

## 项目接入与检查

项目来源使用 `kind: "spec-examples"`，提供本地别名 `name`、`origin`、内嵌的 OpenAPI 对象 `document`、操作名数组 `candidates` 和示范数组 `examples`。生成项目时需单独使用 `--allow-origin`、逐项 `--allow-operation`、`--confirm-read` 和 `--confirm-samples`。工具示范和项目的端到端样例都要通过。

清单中的 `operation` 是选中的真实方法，`lookup.key` 是键列，`examples.bindings` 记录列与别名的对应关系。其余证据包含候选列表、示范数量、来源与绑定摘要。清单不会保存真实响应或示范行。公开文档里的字段名、枚举值和操作名可能进入清单，名称检查无法识别所有敏感信息，导入前请自行审核。示范只能说明这些输入和当前服务结果符合预期。

| 错误码 | 排查方向 |
| --- | --- |
| `SPEC_EXAMPLES_OPTIONS`、`SPEC_EXAMPLES_CANDIDATES` | 批准列表、命令选项、操作和响应声明 |
| `SPEC_EXAMPLES_INVALID`、`SPEC_EXAMPLES_VARIATION` | 输入重复、别名不一致或训练输出缺乏变化 |
| `SPEC_EXAMPLES_UNAVAILABLE` | 请求失败或某份响应无法完整核验。不可用的候选不能用来排除其他解释 |
| `SPEC_EXAMPLES_NO_MATCH`、`SPEC_EXAMPLES_AMBIGUOUS` | 没有可行解释或解释不唯一。可增加能区分候选的训练记录并另留一组验证 |
| `SPEC_EXAMPLES_DRIFT`、`SPEC_EXAMPLES_HOLDOUT` | 新一次读取中的训练记录已变化，或独立留出结果不符 |

运行 `npm run build && node --test --test-concurrency=1 test/spec-examples.test.mjs test/spec-lookup.test.mjs test/spec.test.mjs` 可复现[示范学习专项测试](../../test/spec-examples.test.mjs)及原有 OpenAPI 回归测试。
