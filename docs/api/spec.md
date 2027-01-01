# 从 OpenAPI 文档导入本机查询工具

`import-spec` 将本地 OpenAPI 3.0 或 3.1 JSON 文档中的 GET 操作编译为 MCP 工具。只接入已审核、明确获准、已知只读且无需认证的本机服务。GET 声明本身无法保证实现没有外部影响。

| 要查询什么 | 导入选项 | 何时请求服务 |
| --- | --- | --- |
| 单个对象 | 默认检查全部操作，可重复指定 `--operation` 缩小范围 | 调用时 |
| [数组中的一条记录](#数组按键查询) | 一个 `--operation` 和一个 `--lookup-key` | 调用时读取整个数组 |
| [用示范确定接口、键和返回列](spec-examples.md) | `--examples`、`--name`、逐项 `--candidate`、`--confirm-read` | 导入和调用时都读取整个数组 |

## 先跑一个例子

在已安装依赖的仓库根目录运行 `npm run build && node examples/spec/demo.mjs`。[演示](../../examples/spec/demo.mjs)把 [FastAPI 应用](../../examples/spec/app.py)生成的[接口文档](../../examples/spec/fastapi.json)导入临时目录，使用 [Node 本机服务](../../examples/spec/catalogue.mjs)验证 MCP 调用和跨工具传递。无需 Python，退出时清理临时清单。

| 操作 | 默认导入 | 参数 |
| --- | --- | --- |
| `exhibit_info` | 通过 | 路径参数 `number` 为 1 至 3 的整数，查询参数 `language` 取 `en` 或 `zh` |
| `find_label` | 通过 | 查询参数 `term` 为 1 至 32 个字符 |
| `recent_exhibits` | 根响应是数组，需另行指定键 | 查询参数 `limit` 为 1 至 3 的整数 |

输入 `{"number":"3","language":"zh"}` 会产生 `GET /exhibits/3?language=zh`。工具把嵌套字段 `gallery.name` 和 `gallery.level` 展开，将整数和布尔值转换为字符串，得到 `{"title":"盛夏","gallery_name":"东馆","gallery_level":"3","on_view":"false"}`。把 `gallery_name` 交给 `find_label.term` 可得到 `{"name":"东馆","level":"2"}`。

## 数组按键查询

要按展品名查找，指定 `--operation recent_exhibits --lookup-key title`。调用时用字符串参数 `key` 传入展品名。服务只收到原有 HTTP 参数，工具在本地核对**全部记录**并匹配一行。请确认整份响应都获准读取。结果不含键列，其他字段按对象模式展开。

在仓库根目录运行 `node examples/spec-lookup/demo.mjs`。[演示](../../examples/spec-lookup/demo.mjs)使用[合成服务](../../examples/spec-lookup/catalogue.mjs)，断言两次导入均未发起请求，再通过 MCP 把第一项返回的楼层传给第二项。

| 操作与匹配列 | MCP 输入 | 服务收到的请求 | 返回值 |
| --- | --- | --- | --- |
| [OpenAPI 3.1](../../examples/spec/fastapi.json) 的 `recent_exhibits`，按 `title` | `{"limit":"3","key":"Cloud study"}` | `GET /recent?limit=3` | `{"gallery_name":"East","gallery_level":"2","on_view":"true"}` |
| [OpenAPI 3.0.3](../../examples/spec-lookup/floors.json) 的 `floor_wing`，按整数 `level` | `{"key":"2"}` | `GET /floors` | `{"wing":"绘画厅"}` |

查询仅覆盖当前 GET 返回的数组。`limit` 改为 `1` 时无法查到 `Cloud study`，工具不会扩大范围或跟随分页链接。没有分页提示也不能说明记录齐全。

### 接受范围和失败提示

- 选择顶层必填字符串或整数属性。可选 `title`，不能选嵌套的 `gallery.name` 或展开名 `gallery_name`。原 HTTP 参数名不能与 `key` 重名，忽略大小写。新参数继承键列的类型、范围和枚举。
- 键按原文精确匹配，保留大小写和字符串编号 `001`。拒绝空键、首尾空白、控制字符和格式控制字符。整列按 Unicode NFC 规范化后必须唯一。[JSON Schema 的 uniqueItems](https://json-schema.org/draft/2020-12/json-schema-validation#section-6.4)只约束整行。数组中的数值必须是规范十进制安全整数，拒绝前导零、小数、指数和 `-0`。
- 根数组须含 1 至 256 条同构对象，可声明更严格的范围。省略上限时仍限 256，声明的 `maxItems` 更大或约束无法满足时拒绝导入。每行含键在内最多 16 个标量，去掉键后至少保留一个输出。
- 每行都须通过[通用响应检查](#支持范围)。拒绝声明 401、403、407 的数组操作，以及带有 `WWW-Authenticate`、`Proxy-Authenticate`、`Set-Cookie`、`Link` 或 `Content-Range` 响应头的结果。重复键、空结果、未命中或任一记录异常都不会返回部分结果。

| 错误或报告原因 | 优先核对 |
| --- | --- |
| `SPEC_LOOKUP_OPERATION` | 是否恰好指定一项操作 |
| `EXPECTED_ARRAY_RESPONSE`、`UNSUPPORTED_ARRAY` | 根响应结构、数组约束和条数 |
| `INVALID_LOOKUP_KEY`、`LOOKUP_PARAMETER_COLLISION`、`NO_LOOKUP_OUTPUT` | 键是否为顶层必填属性，是否与参数冲突，移除键后是否还有输出 |
| `SPEC_FAILED` | MCP 隐藏原始响应。先检查输入和筛选范围，再核对完整数组的字段和键唯一性 |

## 用真实 FastAPI 服务验证

安装 uv 并准备好 Python 3.12 后，可运行 `npm run benchmark:api`。首次运行可能下载依赖。[实验脚本](../../scripts/benchmark-api.py)绑定随机本机端口，核对导出的文档、六组路径与语言组合和一次跨工具传递。它还用三组预期记录对 `/recent` 运行 [learn-json](json.md)，验证整组记录的返回，结束后关闭服务并清理清单。

要手动验证对象和按键查询，可在 macOS 或 Linux 上按下面两步共用一个服务。在仓库根目录启动第一个终端，确保端口 8432 空闲。

```sh
work=$(mktemp -d)
python3.12 -m venv "$work/venv"
"$work/venv/bin/python" -m pip install fastapi==0.115.12 pydantic==2.11.5 uvicorn==0.34.2
"$work/venv/bin/python" -B -m uvicorn examples.spec.app:app \
  --host 127.0.0.1 --port 8432 --no-access-log
```

第二个终端也从仓库根目录开始。先用演示验证服务，再导出文档并只导入两项对象查询。

```sh
npm run build
base=http://127.0.0.1:8432
node examples/spec/demo.mjs "$base"
work=$(mktemp -d)
tools="$work/tools"
curl --fail --silent --show-error "$base/openapi.json" --output "$work/openapi.json"
node dist/cli.js import-spec "$work/openapi.json" --origin "$base" \
  --operation exhibit_info --operation find_label --tools "$tools"
node dist/cli.js call exhibit_info '{"number":"2","language":"en"}' \
  --tools "$tools" --allow-origin "$base" --only exhibit_info
node dist/cli.js pipe exhibit_info.gallery_name find_label.term '{"number":"3","language":"zh"}' \
  --tools "$tools" --allow-origin "$base" --only exhibit_info --only find_label
```

`call` 返回 `Cloud study` 所在的 `East` 展馆，`pipe` 返回 `{"name":"东馆","level":"2"}`。在同一终端继续，从仓库中的离线文档导入数组查询，复用已有的 `find_label`。

```sh
node dist/cli.js import-spec examples/spec/fastapi.json --origin "$base" \
  --operation recent_exhibits --lookup-key title --tools "$tools"
node dist/cli.js call recent_exhibits '{"limit":"3","key":"Cloud study"}' \
  --tools "$tools" --allow-origin "$base" --only recent_exhibits
node dist/cli.js pipe recent_exhibits.gallery_name find_label.term \
  '{"limit":"3","key":"Cloud study"}' --tools "$tools" \
  --allow-origin "$base" --only recent_exhibits --only find_label
```

末行应返回 `{"name":"East","level":"2"}`。上述版本的服务导出的文档与仓库样本按 JSON 内容一致，已验证 `limit` 为 1、2、3 的查询和跨工具传递。结束后在第一个终端按 Ctrl+C 停止服务。

## 如何审核导入结果

- `report.summary` 统计 `accepted`、`rejected` 和 `skipped`。未选操作时逐项检查并列出拒绝原因。指定不存在的操作会报错。全部拒绝时输出报告，返回非零退出码且不生成工具。已有同名清单不会被覆盖。
- `contract.source` 包含规范版本、按对象键排序后的文档摘要 `documentDigest` 和 GET 位置 `pointer`。`contract.parameters` 只记录真实 HTTP 参数及其约束。`contract.projection` 保留核验整条记录所需的路径与类型。工具说明不写入文档自由文本或真实响应样例。
- 查表另有 `contract.lookup`，记录键名和生效的 `minItems`、`maxItems`。[项目来源](../workflows/generate.md)的 `kind: "spec"` 可用 `lookupKey: "title"`，发布仍需独立业务示范。更换查找规则会改变指纹，差异报告用 `check.lookupDigest` 标记。普通对象工具的类型、名称、报告和指纹保持兼容。
- 清单顶层 `path` 是内部标识。请求只使用 `contract.route` 的固定模板和声明参数。导入报告为 `authorization: "none"`，运行时单独批准 `--allow-origin`，建议用 `--only` 限定工具。导入只验证声明，每次调用再核对实际响应。

## 支持范围

| 项目 | 约束 |
| --- | --- |
| 文档 | OpenAPI 3.0 或 3.1 JSON，规范化后不超过 2 MiB，最多 256 个路径条目。只解析同一文档中 `components.schemas`、`components.parameters` 和 `components.responses` 的直接命名引用，每条链最多 8 次 |
| 目标 | 显式指定 `http://127.0.0.1:端口`，端口至少 1024。拒绝服务器覆盖、认证要求、请求体、Cookie 与请求头参数、回调和可重叠的动态路径 |
| 参数 | 对象查询需 1 至 16 个必填路径或查询参数，按键查询允许 0 至 15 个。支持字符串长度、整数上下界、布尔值和至多 32 项的短枚举。参数名、属性名和 operationId 须为有效项目标识符 |
| 路径 | 首段固定，占位符独占整段。路径值限字母、数字、下划线及连字符，最多 128 个 UTF-16 代码单元。查询值用 URLSearchParams 编码，完整 URL 最多 8192 个字符 |
| 标量 | 调用方统一传字符串。整数采用无前导零的十进制安全整数，布尔值用 `true` 和 `false`。字符串拒绝控制字符，最小长度按 Unicode 码点检查，最大长度还受 UTF-16 限制，最长 4096 |
| 响应 | HTTP 200、UTF-8 `application/json`，限时 5 秒，最多 512 KiB，不跟随重定向。支持最多 6 层属性路径、16 个必填标量，嵌套名以下划线连接。拒绝展开名冲突、重复或缺失字段、类型变化和额外属性，即使省略 `additionalProperties` 也须完全匹配 |

不支持可选参数、其他数组、可空联合类型、浮点数、正则约束、复杂组合模式和自定义序列化。`import-spec` 与 `import` 和 [REA](rea.md) 相互独立。数量上限由项目设定。规范参考 [OpenAPI 3.0.3](https://spec.openapis.org/oas/v3.0.3.html#schema-object)、[OpenAPI 3.1.0](https://spec.openapis.org/oas/v3.1.0.html#schema-object)、[RFC 8259 对象成员](https://www.rfc-editor.org/rfc/rfc8259.html#section-4)和 [FastAPI 路径验证](https://fastapi.tiangolo.com/tutorial/path-params-numeric-validations/)。

运行 `npm run build && node --test --test-concurrency=1 test/spec.test.mjs test/spec-lookup.test.mjs` 可复现[对象导入与 MCP 调用](../../test/spec.test.mjs)和[查表、授权、异常响应与换版检查](../../test/spec-lookup.test.mjs)。
