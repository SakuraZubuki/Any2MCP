# 从 OpenAPI 数组中按键查询一条记录

对一个已经审核的本机 GET 接口，如果它每次返回一组同构记录，可以在导入时选择一个唯一列。生成的 MCP 工具只输出命中的那条记录，调用方通过字符串参数 `key` 传入要查找的值。服务只收到接口文档原本声明的参数，匹配工作在本地完成。

请只接入自己获准使用、无登录、已知只读的本机服务。一次调用会读取和核对本次响应的**全部记录**。仅输出一行无法代替对整份数据的访问授权。只在所有返回值都适合交给此工具时使用。

## 先看两次查表如何配合

在安装依赖后的项目根目录运行 `npm run spec-lookup`。[演示](../../examples/spec-lookup/demo.mjs)用两份 OpenAPI 文档导入不同的 GET 操作，在临时目录里启动 MCP 服务，再用真实客户端把第一项的楼层传给第二项。

| 绑定 | MCP 输入 | 本机收到的 HTTP 请求 | 返回值 |
| --- | --- | --- | --- |
| [FastAPI 导出的 OpenAPI 3.1 文档](../../examples/spec/fastapi.json)中的 `recent_exhibits`，按 `title` 匹配 | `{"limit":"3","key":"Cloud study"}` | `GET /recent?limit=3` | `{"gallery_name":"East","gallery_level":"2","on_view":"true"}` |
| [OpenAPI 3.0.3 楼层目录](../../examples/spec-lookup/floors.json)中的 `floor_wing`，按整数 `level` 匹配 | `{"key":"2"}` | `GET /floors` | `{"wing":"绘画厅"}` |

演示使用[合成本机服务](../../examples/spec-lookup/catalogue.mjs)，断言导入时请求数为零，并逐项核对整个调用期间的请求地址。将 `limit` 改为 `1` 后，第一项只能看到一条记录，无法查到 `Cloud study`。它不会自行扩大范围或跟随下一页链接。

## 用真实 FastAPI 服务复现

按[常规导入指南](spec.md#用真实-fastapi-服务验证)启动示例的 Python 服务，保留终端运行。另开终端执行以下命令。这里使用仓库内的离线文档。

```sh
npm run build
tools=$(mktemp -d)
base=http://127.0.0.1:8432
node dist/cli.js import-spec examples/spec/fastapi.json --origin "$base" \
  --operation recent_exhibits --lookup-key title --tools "$tools"
node dist/cli.js call recent_exhibits '{"limit":"3","key":"Cloud study"}' \
  --tools "$tools" --allow-origin "$base" --only recent_exhibits
node dist/cli.js import-spec examples/spec/fastapi.json --origin "$base" \
  --operation find_label --tools "$tools"
node dist/cli.js pipe recent_exhibits.gallery_name find_label.term \
  '{"limit":"3","key":"Cloud study"}' --tools "$tools" \
  --allow-origin "$base" --only recent_exhibits --only find_label
```

末行返回 `{"name":"East","level":"2"}`。在本机用 Python 3.12、FastAPI 0.115.12、Pydantic 2.11.5 和 Uvicorn 0.34.2 实测时，`limit` 分别为 1、2、3 的三个独立查询及上述字段传递全部通过。服务地址必须是操作者指定的 `http://127.0.0.1:端口`，端口至少为 1024。导入报告的 `authorization` 仍为 `none`，执行时单独批准地址和可用工具。

## 如何选键和审核证据

- 只有明确指定 `--lookup-key` 时才启用查表，且必须恰好选择一项 `--operation`。默认 [`import-spec`](spec.md) 保留对象响应的原行为。已有类型、工具名、报告结构和普通工具指纹保持兼容。
- 键必须是每条记录直接拥有的必填字符串或整数属性。示例中的 `title` 可以选，`gallery.name` 是嵌套属性，`gallery_name` 是输出别名，两者均不能选。原 HTTP 参数名不能与本地 `key` 重名，大小写变体也会被拒绝。
- 允许 0 至 15 个必填路径或查询参数。新输入 `key` 继承匹配列的类型、取值范围与枚举。字符串匹配保留大小写和原始字符，禁止空键、首尾空白、控制符及格式控制字符。字符串编号 `001` 不会转成整数。整数采用规范十进制安全整数表示，拒绝前导零、小数和指数写法。
- 首先按声明检查**每一行**的全部字段、类型、层级和约束。再确认所有行的键都唯一，检查唯一性时按 Unicode NFC 归一化。缺失、多余、重复或非法字段、重复键、空结果和未命中都不会产生部分输出。匹配键从返回值里移除，其他字段沿用下划线展开，深度最多 6 层，每条记录连键在内最多 16 个标量字段。
- 清单上的 `contract.parameters` 只记录真实 HTTP 参数。`contract.projection` 保留校验整行所需的全部路径和约束。`contract.lookup` 记录匹配列名及生效的 `minItems`、`maxItems`。`contract.source` 保留规范版本、文档摘要和 GET 位置。接口自由文本和服务返回的真实样例不会写入工具说明。
- 在项目的内嵌 `kind: "spec"` 来源中，可用 `lookupKey: "title"` 指定同一选择。发布仍需独立业务样例。改变查找规则会改变工具指纹，差异报告通过 `check.lookupDigest` 标记变化。文档导入只证明声明可编译，运行时才验证实际返回值。

## 接受范围和失败提示

响应须为 HTTP 200 的 UTF-8 JSON 根数组，最多 512 KiB，等待上限 5 秒。数组中必须有 1 至 256 条对象记录。文档省略上限时本地仍限制为 256，声明的 `maxItems` 大于 256 或无法满足时拒绝导入。允许更严格的范围。数组的 `uniqueItems` 约束针对整行，工具会另行检查选定列。

只解析同一文档中的受支持引用。拒绝外部引用、请求体、需要认证的操作、重定向、额外登录或 Cookie 提示、链接和分段响应头。接口没有分页提示也无法证明本次响应覆盖了所有历史记录。查询范围始终限于本次 GET 返回的数组。

| 错误或报告原因 | 优先核对 |
| --- | --- |
| `SPEC_LOOKUP_OPERATION` | 是否明确选择了一项操作 |
| `EXPECTED_ARRAY_RESPONSE`、`UNSUPPORTED_ARRAY` | 根响应结构、数组约束和条数 |
| `INVALID_LOOKUP_KEY`、`LOOKUP_PARAMETER_COLLISION`、`NO_LOOKUP_OUTPUT` | 键是否直接、必填、可唯一，是否与参数冲突，移除键后是否还有输出 |
| `SPEC_FAILED` | MCP 统一隐藏原始响应，先检查输入和筛选范围，再核对完整数组及所有记录的字段和唯一性 |

实现遵循 [OpenAPI 3.0.3 的数组与引用规则](https://spec.openapis.org/oas/v3.0.3.html#schema-object)、[OpenAPI 3.1.0 的模式定义](https://spec.openapis.org/oas/v3.1.0.html#schema-object)、[JSON Schema 的数组校验](https://json-schema.org/draft/2020-12/json-schema-validation#section-6.4)和 [RFC 8259 的 JSON 对象成员说明](https://www.rfc-editor.org/rfc/rfc8259.html#section-4)。上面的条数和字段限制是本项目的约束。

运行 `npm run build && node --test --test-concurrency=1 test/spec.test.mjs test/spec-lookup.test.mjs` 可复现[既有导入测试](../../test/spec.test.mjs)及[查表、授权、异常响应与换版检查](../../test/spec-lookup.test.mjs)。
