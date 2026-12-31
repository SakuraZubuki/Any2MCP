# 从 OpenAPI 文档导入本机查询工具

`import-spec` 从本地的 OpenAPI 3.0 或 3.1 JSON 文件读取公开 GET 操作，把路径参数、查询参数和嵌套输出编译为 MCP 工具。默认离线导入。另有[示范模式](spec-examples.md)，`--examples` 会在明确授权后实际请求候选 GET。它适合已经确认只读、无需认证、允许本机访问的服务。仅凭文档里的 GET 方法无法判断服务实际是否改变数据。

## 先跑一个例子

仓库中有一份由 [FastAPI 应用](../../examples/spec/app.py) 生成的[原始接口文档](../../examples/spec/fastapi.json)。在安装项目依赖后执行下面的命令。

```sh
npm run spec
```

该演示使用 [Node 本地服务](../../examples/spec/catalogue.mjs) 复现相同的示例响应，导入真实 FastAPI 文档，发起 MCP 调用，再把展品所在展馆交给另一个查询工具。它不安装 Python 依赖，结束时删除临时清单目录。

| 文档中的操作 | 导入结果 | 原因 |
| --- | --- | --- |
| `exhibit_info` | 成功 | 路径参数 `number` 为 1 至 3 的整数，查询参数 `language` 只能是 `en` 或 `zh` |
| `find_label` | 成功 | 查询参数 `term` 为 1 至 32 个字符的字符串 |
| `recent_exhibits` | 默认拒绝 | 根响应是数组。可在单独导入时[指定唯一列](spec-lookup.md) |

输入 `{"number":"3","language":"zh"}` 会产生 `GET /exhibits/3?language=zh`。原始 JSON 中的 `gallery.name` 和 `gallery.level` 会被展开，布尔值和整数也转换为可传递的字符串。

```json
{
  "title": "盛夏",
  "gallery_name": "东馆",
  "gallery_level": "3",
  "on_view": "false"
}
```

## 用真实 FastAPI 服务验证

安装 uv 并准备好 Python 3.12 后，可直接运行 `npm run benchmark:api`。首次运行可能需要下载 Python 依赖。该[实验脚本](../../scripts/benchmark-api.py)绑定随机本机端口，核对在线导出的接口文档，验证两项文档导入、六组路径与语言组合和一次跨工具传递。随后为未能导入的 `recent_exhibits` 单独提供已审核的 `/recent` 地址和三组预期记录，通过[样例学习](json.md)生成并验证第三个工具。脚本关闭临时服务，清理工具清单。

也可以在仓库根目录使用独立 Python 环境。下面的命令适用于 macOS 和 Linux，示例端口应为空闲的本地端口。

```sh
work=$(mktemp -d)
python3.12 -m venv "$work/venv"
"$work/venv/bin/python" -m pip install fastapi==0.115.12 pydantic==2.11.5 uvicorn==0.34.2
PYTHONDONTWRITEBYTECODE=1 "$work/venv/bin/python" -m uvicorn examples.spec.app:app \
  --host 127.0.0.1 --port 8432 --no-access-log
```

保持服务运行，在第二个终端执行下列命令。第一条演示脚本会使用刚启动的 FastAPI 服务。之后从该服务导出文档，再重复指定 `--operation`，只编译需要的两项。

```sh
npm run build
base=http://127.0.0.1:8432
node examples/spec/demo.mjs "$base"
work=$(mktemp -d)
curl --fail --silent --show-error "$base/openapi.json" --output "$work/openapi.json"
node dist/cli.js import-spec "$work/openapi.json" --origin "$base" \
  --operation exhibit_info --operation find_label --tools "$work/tools"
node dist/cli.js call exhibit_info '{"number":"2","language":"en"}' \
  --tools "$work/tools" --allow-origin "$base" --only exhibit_info
node dist/cli.js pipe exhibit_info.gallery_name find_label.term '{"number":"3","language":"zh"}' \
  --tools "$work/tools" --allow-origin "$base" --only exhibit_info --only find_label
```

第二个终端中的 `call` 应返回 `Cloud study` 所在的 `East` 展馆，`pipe` 则应得到 `{"name":"东馆","level":"2"}`。测试后可在第一个终端按 Ctrl+C 停止示例服务。本机集成实测使用 Python 3.12 和上述依赖版本，实际 `/openapi.json` 与仓库示例按 JSON 内容比较一致。

## 如何审核导入结果

- 不指定 `--operation` 时会逐项判断，保留通过的操作并报告拒绝原因。`report.summary` 分别给出 `accepted`、`rejected` 和 `skipped` 数量。指定了不存在的操作会报错。全部拒绝时命令输出报告，退出码为非零，且不会生成工具。已有同名清单不会被覆盖。
- 每个工具的 `contract.source` 包含 OpenAPI 版本、对象键排序后的文档摘要 `documentDigest` 和对应 GET 操作的位置 `pointer`。`contract.parameters` 保留参数位置、类型与约束，`contract.projection` 记录每个输出字段对应的原始 JSON 路径。文档的自由文本说明和示例不会进入工具描述。
- 清单顶层 `path` 是由工具名组成的内部标识。实际请求只使用 `contract.route` 的固定模板和已声明参数。导入结果的 `authorization` 为 `none`，运行时需另行指定 `--allow-origin`，建议同时用 `--only` 缩小可见范围。
- 导入成功仅表示接口声明可编译。程序会在每次调用时校验真实响应，在接入后续流程前仍应以独立业务样例确认结果。

## 支持范围

| 项目 | 约束 |
| --- | --- |
| 文档 | JSON，规范化后不超过 2 MiB，最多 256 个路径条目。只使用当前文件内 `components.schemas`、`components.parameters` 和 `components.responses` 的直接命名引用，每条引用链最多 8 次 |
| 目标 | 显式指定 `http://127.0.0.1:端口`，端口至少为 1024。拒绝文档的服务器覆盖、认证要求、请求体、Cookie 与请求头参数、回调和可重叠的动态路径 |
| 参数 | 1 至 16 个必填的路径或查询参数。支持字符串长度、整数上下界、布尔值和至多 32 项的短枚举。参数名、响应属性名和 operationId 必须是有效的项目标识符 |
| 路径 | 首段固定，每个占位符独占整段。路径值限字母、数字、下划线及连字符，最多 128 个 UTF-16 代码单元。查询值通过 URLSearchParams 编码，完整 URL 上限 8192 个字符 |
| 标量 | 调用方统一传字符串。整数采用无前导零的十进制安全整数，布尔值使用 `true` 和 `false`。字符串拒绝控制字符，最小长度按 Unicode 码点检查，最大长度还受项目的 UTF-16 长度限制，最长 4096 |
| 响应 | HTTP 200，UTF-8 `application/json`，限时 5 秒，最多 512 KiB，不跟随重定向。支持最多 6 层属性路径、16 个必填标量输出，嵌套名称以下划线连接。同名冲突、缺少字段、额外属性或类型变化均会被拒绝 |

默认模式拒绝数组。显式选择 `--operation` 与 `--lookup-key` 时支持受限的根对象数组。可选参数、其他数组、可空联合类型、浮点数、正则约束、复杂组合模式及自定义序列化目前不在支持范围。即便文档省略了 `additionalProperties`，运行时也要求返回字段与投影完全一致。该模式与原有 `import` 和 REA 接口相互独立。

执行 `npm run build` 和 `node --test test/spec.test.mjs` 可以复现[离线导入、真实本机 MCP 调用和拒绝路径测试](../../test/spec.test.mjs)。实现依据 [OpenAPI 3.0.3](https://spec.openapis.org/oas/v3.0.3.html)、[OpenAPI 3.1.0](https://spec.openapis.org/oas/v3.1.0.html) 及 [FastAPI 路径参数验证说明](https://fastapi.tiangolo.com/tutorial/path-params-numeric-validations/)。
