# 从 JSDoc 生成可核对的 MCP 工具

下面把 Inflection 3.0.2 的英文复数函数变成 `item_plural`。先从源码提取示例，和 README 对照，再用独立输入验收。命令行无需浏览器。也可以直接试[教学窗口](jsdoc-demo.md#教学窗口)或[双库实验](jsdoc-demo.md#双库实验)。

## 检查示例

需要 Node.js 20.19+ 和 npm。在仓库根目录运行。

```sh
npm ci --ignore-scripts
npm run build
LIB=node_modules/inflection/lib/inflection.js
node dist/cli.js inspect-jsdoc "$LIB"
node dist/cli.js compare-jsdoc "$LIB" --reference node_modules/inflection/README.md
```

两条检查命令只读本地文件，不导入模块、不执行示例、不跟随链接，报告中的 `authorization` 为 `none`。默认隐藏参数和答案。使用非敏感资料并确认可以显示值后，才加 `--show-examples`。

1. 在 `groups` 里找 `method` 为 `pluralize`、`types` 为 `["string"]` 的分组。调用和答案都在源码第 608 至 610 行。记录文件摘要 `sourceDigest` 和该组的 `id`。
2. 查看 `conflicts`。这个版本的源码和 README 对 `octopus` 有[两处不同答案](#文档对照)。若业务要求与实现不符，请换用其他实现，或用独立验收明确要求，让不符合要求的工具停止发布。

## 审阅并学习

**学习会执行模块的顶层代码和获准函数。** 只使用已审阅、可信、获准运行的自包含 CommonJS 模块，直接导出同步、无副作用的纯函数。[运行器](../../src/jsdoc/worker.ts)每次计算都会新建上下文并重新加载模块，不提供依赖加载器。函数不能依赖外部包、文件、网络或运行时状态。Worker 和 [Node VM](https://nodejs.org/docs/latest-v20.x/api/vm.html) 无法隔离不可信代码。

确认上一步的文件摘要与 `PIN`、分组 `id` 与 `group` 分别相同。使用新目录，给出文档中没有的验收输入 `child` 和预期答案 `children`。

```sh
OUT=.any2mcp/words
mkdir -p .any2mcp && mkdir "$OUT"
PIN=5c3ad07e7a516ee7a18fd830ff648278f888e746d02c1390ad5c8aa15af45da5
cat > "$OUT/plan.json" <<'JSON'
{
  "version": 1,
  "tools": [{
    "name": "item_plural",
    "group": "172f0075a63d2b7f8882387826e68c0ee542e0fd8214e43a001ab09afbf46a42",
    "checks": [{"args":["child"],"expected":"children"}]
  }]
}
JSON
node dist/cli.js learn-jsdoc "$LIB" --plan "$OUT/plan.json" \
  --pin "$PIN" --confirm-jsdoc --allow-export pluralize --tools "$OUT/tools"
```

- 每个分组需要 2 至 32 条不同输入的文档示例，再加 1 至 3 条互不重复的新验收。计划使用原生类型，参数类型序列和返回类型须与分组一致。
- 每批最多 48 个工具，分组和工具名均须唯一，工具名忽略大小写。文档和验收合计最多 256 条。逐个传入 `--allow-export`，恰好覆盖所选导出名。
- 程序依次核对全部文档、独立验收，再在新 Worker 中逆序重放验收。任一组失败，整批不发布。

## 调用和授权

```sh
node dist/cli.js call item_plural '{"arg1":"category"}' --tools "$OUT/tools" \
  --allow-jsdoc "$LIB" --allow-export pluralize --only item_plural
node dist/cli.js config --tools "$OUT/tools" --allow-jsdoc "$LIB" \
  --allow-export pluralize --only item_plural > "$OUT/mcp.json"
```

调用应返回 `{"result":"categories"}`。MCP 端的 1 至 3 个位置参数 `arg1` 至 `arg3` 和单个 `result` 都用字符串传输。

| 原生类型 | 输入与返回值限制 |
| --- | --- |
| 字符串 | 1 至 1024 个 UTF-16 码元，无 NUL 和未配对代理项。保留首尾空格 |
| 数字 | 绝对值不超过 100000，最多六位小数。用规范十进制形式，如 `"3.5"`。拒绝负零、前导零和多余的尾零 |
| 布尔 | 只用 `"true"` 或 `"false"` |

运行时同时要求文件和导出名授权，默认无写权限。批量授权按文件集合、方法集合分别核对。同名导出或一个导出有多种签名时，用 `--only` 限制工具。单项配置只授权一个文件和一个方法。

每次调用都会核对 Node 版本、执行脚本和来源摘要、分组及签名，重跑文档示例，检查新结果类型，最后复查源文件。工具清单只保留类型、行号、数量和摘要等证据。计划含验收原值，配置含本机绝对路径，请在本机妥善保管。文件或版本变化后需重新审阅，在新目录学习并替换客户端配置。

## 静态解析

[解析器](../../src/jsdoc/parse.ts)用 [Acorn](https://github.com/acornjs/acorn/blob/master/acorn/README.md) 的 `onComment` 区分文档注释、普通注释、字符串和模板。按 [JSDoc 规范](https://jsdoc.app/tags-example)，一条注释可以有多个 `@example`。本项目要求调用和答案能按以下形式单独读出。

```js
/**
 * @example
 * units.double(4)
 * // => 8
 * @example
 * units.double(-1.5); // === -3
 */
```

- 行首 `@example` 到下一行首标签或注释结尾为一段，调用可紧跟标记。单行只能有一条完整的 `alias.method(...)`，可带结尾分号。答案用 `// =>` 或 `// ===` 写在行尾或紧邻下一行，不得隔空行。连续多个答案即使相同也拒绝。
- 别名允许 `_`、`$` 等 ASCII 标识符，最多 63 字符，不解析变量绑定。[方法名](../../src/primitives.ts)以英文字母开头，其后只用英文字母、数字或下划线，总长最多 63 字符。拒绝原型保留名和转义名称。
- 1 至 3 个参数和单个答案仅接受字符串、有限数值或布尔字面量。负号须紧贴非零数字。保留字符串解码后的值。拒绝模板、变量、拼接、回调、数组、对象、正则、可选链、计算属性和多条语句。

`parseExamples(source)` 返回段数 `blocks` 和按原序保留重复项的 `examples`。每条含 `method`、`args`、`expected`、`line` 和 `answerLine`，行号从 1 开始。CLI 的 `inspect-jsdoc` 另按方法和参数类型序列分组。相同输入只算一次，同一输入有不同答案或组内返回类型不一都会使整组无效。

`rejected` 只含 `line` 和 `reason`。准备语句和多行代码可能逐行计数，不能把条数当作方法数。

| 原因码 | 判定 |
| --- | --- |
| `SYNTAX`、`CALL`、`METHOD` | 语法、直接调用形式或名称有误 |
| `ARITY`、`ARGUMENT`、`ANSWER` | 参数数量、参数或答案字面量不受支持 |
| `MISSING`、`ORPHAN`、`EMPTY`、`AMBIGUOUS` | 缺答案、孤立答案、空示例段或多个答案 |
| `LIMIT` | 单行或语句超过解析上限 |
| `DOMAIN`、`DUPLICATE` | 值超出运行范围或输入重复 |
| `CONFLICT`、`INSUFFICIENT`、`ROW_LIMIT` | 组内冲突或不同输入条数不在 2 至 32 之间 |

源码限非空、无 NUL 的 UTF-8 普通 `.js` 或 `.cjs` 文件，最多 1 MiB，拒绝符号链接。整份源码最多 120000 个词法单元、96 层括号、2048 条含示例的注释、2048 个示例段，段内非空行合计最多 4096 行（含答案）。源码读取或语法失败为 `JSDOC_SOURCE`，整份解析超限为 `JSDOC_LIMIT`。单行最多 20480 个 UTF-16 码元，单条语句最多 64 个词法单元和 8 层括号。字符串解码后最多 4096 个 UTF-16 码元，实际学习另受[运行范围](#调用和授权)限制。

## 文档对照

`compare-jsdoc` 按方法名和参数的个数、顺序、类型、值配对。别名可以不同，数字 `1` 与字符串 `"1"` 分开。重复项检查所有组合，配对总数可能超过示例条数。结果只说明两处记载是否一致，不会自动更改学习计划。

锁定的 Inflection 3.0.2 有 32 条源码示例和 35 条 README 示例。28 对一致，2 对冲突，另有 2 条仅见于源码、5 条仅见于 README。运行下列命令可核对这两处差异。

```sh
node dist/cli.js compare-jsdoc node_modules/inflection/lib/inflection.js \
  --reference node_modules/inflection/README.md --show-examples
```

| 调用 | 源码行 | 源码答案 | README 行 | README 答案 |
| --- | ---: | --- | ---: | --- |
| `pluralize('octopus')` | 609 | `octopuses` | 76 | `octopi` |
| `inflect('octopus', 2)` | 650 | `octopuses` | 140 | `octopi` |

- `sourceDigest` 和 `referenceDigest` 为原始文件的 SHA-256 摘要。`sourceExamples`、`referenceExamples` 是可解析条数。`matches`、`conflicts`、`sourceOnly`、`referenceOnly` 分列一致、冲突和单侧条目。
- `sourceLine`、`sourceAnswerLine`、`referenceLine`、`referenceAnswerLine` 分别定位调用和答案。扩展报告另含 `args`、`sourceExpected`、`referenceExpected`。单侧条目只展示对应一方，`rejected.source` 和 `rejected.reference` 列出拒绝位置和原因。

参考文件限非空、无 NUL 的 UTF-8 普通 `.md` 文件，最多 512 KiB，拒绝符号链接。只取文档开头或空行后的连续四空格或制表符缩进代码，以及顶层 `js` 或 `javascript` 围栏（忽略大小写）。围栏用至少三个反引号或波浪号，同字符且长度不短于开头方可闭合，未闭合记为 `UNCLOSED`。不渲染 Markdown，不解析嵌套列表、引用或 HTML。调用和答案不得跨代码区域。

参考文件最多扫描 4096 个非空代码行。全部配对和单侧证据合计最多 8192 条，紧凑 JSON 合计最多 4 MiB。读取失败报 `JSDOC_REFERENCE`，比较超限报 `JSDOC_LIMIT`，不输出部分结果。

## 复核解析结果

```sh
node --test test/jsdoc-parse.test.mjs test/jsdoc-reference.test.mjs
```

| 固定依赖 | 示例段 | 可解析示例 | 不同方法名 |
| --- | ---: | ---: | ---: |
| Lodash 4.18.1 的 `lodash.js` | 306 | 131 | 65 |
| Inflection 3.0.2 的 `lib/inflection.js` | 16 | 32 | 14 |

Lodash 的 `kebabCase` 调用在第 14400、14403、14406 行，答案均在下一行。Inflection 第 644 至 646 行的 `inflect` 示例缺少逗号，逐行记为 `SYNTAX`。第 862、863 行的 `foreign_key` 保留原拼写，不自动替换导出名。
