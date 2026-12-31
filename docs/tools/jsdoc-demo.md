# 用 JSDoc 示例学习和组合 JavaScript 工具

想亲手核对一个函数，可用[教学窗口](#教学窗口)。要验收一批工具并学习调用顺序，可跳到[双库实验](#双库实验)，再试[生成装箱标签](#生成装箱标签)。只有窗口需要 Chrome。

请先阅读[模块要求和运行限制](jsdoc.md#审阅并学习)。这些实验会实际执行库的初始化代码和获准函数。使用 Node.js 20.19+，在仓库根目录用 `npm ci --ignore-scripts` 安装开发依赖。每次指定新输出目录，生成后保留原文件、配置和运行环境。

## 教学窗口

```sh
npm run jsdoc-desk -- --out .any2mcp/jsdoc-lesson
```

[窗口](../../examples/jsdoc-desk/window.mjs)先静态读取 Lodash 4.18.1 的示例并在本机显示。默认可以选择六种命名转换。切换函数或修改验收会清除确认，每次只生成一个工具。

1. 选 `kebabCase`。源码第 14400、14403、14406 行的输入各不相同，答案均为 `foo-bar`。已经出现过的输入不能用于独立验收。
2. 保留新输入 `Red Bag`，先把预期填成 `red_bag`。核对授权，勾选确认，点击“验收并生成工具”。预期使用了下划线，实际函数返回短横线，窗口应显示“未发布”，不生成配置。
3. 把预期改成 `red-bag`，重新确认并提交。通过后点击“调用 MCP”，用 `Spring Festival` 试算，应得到 `spring-festival`。
4. 关闭窗口，将 `bundle/mcp.json` 中的 `mcpServers.any2mcp` 载入本机客户端。向 `js_case` 传入 `{"arg1":"WestCoast"}` 应得到 `{"result":"west-coast"}`。

换一个新目录即可对比其他函数。窗口使用非空单行文本，输入时无需引号。数字和布尔值遵循[同一套类型规则](jsdoc.md#调用和授权)。验收计划暂存在私有目录，操作完成后删除。

| 函数 | 输入 `Red Bag` 的结果 |
| --- | --- |
| `kebabCase` | `red-bag` |
| `camelCase` | `redBag` |
| `snakeCase` | `red_bag` |
| `startCase` | `Red Bag` |
| `upperCase` | `RED BAG` |
| `lowerCase` | `red bag` |

### 使用自己的模块

把下面的双面打印示例保存为 `layout.cjs`。

```js
/**
 * @example
 * print.sheets(12, true); // => 6
 * print.sheets(3, false); // => 3
 */
exports.sheets = (pages, duplex) => (duplex ? Math.ceil(pages / 2) : pages)
```

```sh
npm run jsdoc-desk -- --module ./layout.cjs --out .any2mcp/print-lesson
```

选择 `sheets`，工具名填 `sheets_needed`。输入 `arg1` 为 `9`、`arg2` 为 `true`，预期填 `5`。确认后提交。再用 MCP 传入 `{"arg1":"21","arg2":"true"}`，21 页双面打印应返回 `{"result":"11"}`。

### 自动验收窗口

```sh
npm run jsdoc-desk -- --out .any2mcp/jsdoc-check --check
```

`--check` 只接受已核对摘要的 Lodash 样例，不能和 `--module` 同用。它核对示例行号、切换后的授权清除、错误答案未发布、生成后及重启后各两次调用，还检查重复示例、多余字段、错误版本和无效参数被拒绝。结果见 `before.png`、`refused.png`、`after.png`、`checks.json` 和 `bundle/mcp.json`。

## 双库实验

[实验程序](../../examples/jsdoc/demo.mjs)从仓库的开发依赖读取 `lodash/lodash.js` 和 `inflection/lib/inflection.js`，核对已审阅的 SHA-256 摘要并复制到输出目录。它只授权这两份副本。文件变化会停止验收，请先重新审阅源码、导出函数和答案。

```sh
npm run jsdoc -- --out .any2mcp/jsdoc-test
```

已构建时也可直接执行 `node examples/jsdoc/demo.mjs --out .any2mcp/jsdoc-test2`。[验收清单](../../examples/jsdoc/checks.mjs)用独立样例的参数类型和返回类型选择唯一分组。每组有两个手工编写的新样例。第一条按原生类型写入 `checks`，如 `{"args":["chairs",1],"expected":"chair"}`。第二条只在生成配置后交给 MCP SDK 通过 stdio 调用。

| 依赖 | 用于训练的文档调用 | 不同导出方法 | MCP 工具 |
| --- | ---: | ---: | ---: |
| Lodash 4.18.1 | 67 | 25 | 26 |
| Inflection 3.0.2 | 16 | 6 | 6 |

可解析的示例中只有部分进入验收，原始数量见[解析结果](jsdoc.md#复核解析结果)。例如 `inRange` 的两种签名分别生成 `js_in_range` 和 `js_in_range_between`。每份配置用 `--only` 区分签名，只授权一个文件、一个导出、一个工具和对应版本。

在 `*-preview.json`、`*-plan.json` 和 `*-learned.json` 里核对分组、行号、独立答案和学习结果。`profiles/index.json` 索引 32 份配置，`trials.json` 记录逐项调用。下面从本轮配置中取出指纹，复查 `js_inflect`，应得到 `{"result":"books"}`。

```sh
d=.any2mcp/jsdoc-test
pin=$(node -p "require('./$d/profiles/index.json').records.find(r => r.name === 'js_inflect').pin")
node dist/cli.js call js_inflect '{"arg1":"book","arg2":"3"}' \
  --tools "$d/tools" --only js_inflect --pin "$pin" \
  --allow-jsdoc "$d/inflection.js" --allow-export inflect
```

### 用示例确定调用顺序

[项目文件](../../examples/jsdoc/project.json)只给两个候选、初始输入和最终答案，由 [generate](../workflows/generate.md) 选择顺序和参数绑定。

1. 先用 `Print Job` 和 `Customer Note` 训练。先加连字符或先转复数都能得到相同答案。`__MeetingRoom__` 可以区分两种顺序，但它只用于独立验收，搜索必须报告 `GENERATE_AMBIGUOUS`。
2. 再把 `__SalesCategory__` 加入训练。先由 Lodash 的 `kebabCase` 得到 `sales-category`，再由 Inflection 的 `pluralize` 得到 `sales-categories`。倒序会得到 `sales-category-s`。程序用 `PurchaseOrder` 独立验收，调用图见 `generated.json`。

`bundle/mcp.json` 只公开 `collection_slug`。传入 `{"label":"--OrderEntry--"}` 应得到 `{"slug":"order-entries"}`。重启后用 `TeamReport` 应得到 `team-reports`。这些输入只覆盖部分英文命名形式，专有名词和不规则复数仍需另验。

`checks.json` 记录错误摘要、授权不符或缺失、错误验收答案、内部工具调用和多余参数的拒绝结果。脚本给 Inflection 副本追加一行注释，确认当前连接拒绝调用，再恢复原字节并重启。最后用原项目和指纹执行 `refresh`，预期为 `healthy`。

## 生成装箱标签

[装箱实验](../../examples/jsdoc/labels.mjs)重新学习两个库，接入一份含五个货号、英文名和数量上下限的合成 CSV，生成 `packing_label(item, amount)`。

```sh
npm run build
node examples/jsdoc/labels.mjs --out .any2mcp/packing
```

只有查表工具收到货号。两列数字均可作上下限。前两条示范还提供最低数量和调整后的数量，第三条只用于验收。实测搜索调用 9 次，在四个候选中选出三步。先查 CSV，用 Lodash 的 `clamp` 限定数量，最后由 Inflection 的 `inflect` 据此决定单复数。只返回布尔值的 `inRange` 被排除。可在 `generated.json` 复查各角色收到的字段和连线。

| 货号 | 输入数量 | 返回 `count` | 返回 `word` |
| --- | --- | --- | --- |
| `D4` | `10` | `"4"` | `"categories"` |
| `E5` | `0` | `"1"` | `"child"` |
| 重启后再次用 `E5` | `3` | `"3"` | `"children"` |

脚本还核对未知货号、非规范数字 `01` 和 CSV 内容变化都会令调用失败。示例只用整数，实际执行器允许小数。真实库存业务需要另行限制为整数。实验不操作库存或打印机。

## 从已安装的包复验

先在源码仓库保留开发依赖并运行 `npm run build`，再进入已安装可信 `node_modules/any2mcp/dist` 的目录。把 `repo` 改成仓库绝对路径。教学窗口、样例和脚本来自源码仓库，解析、验收、配置和服务使用已安装版本。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/jsdoc-desk/window.mjs" --installed --out jsdoc-desk-installed --check
node "$repo/examples/jsdoc/demo.mjs" --installed --out jsdoc-installed
```

## 加入综合目录

具备[综合工具目录](library.md)所需的本机程序后，可把相同的 32 个签名加入“JavaScript 函数”分组，按库名或中文用途搜索。运费任务最终发布的服务不保留 JavaScript 库授权。

```sh
npm run library -- --with-jsdoc --out .any2mcp/library-jsdoc
```

把 `PIN` 设为本次已核对的目录指纹，重新打开试用窗口时保持生成选项相同。

```sh
npm run try-library -- --library .any2mcp/library-jsdoc --with-jsdoc --pin "$PIN"
```
