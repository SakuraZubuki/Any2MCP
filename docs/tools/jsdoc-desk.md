# 让 JavaScript 文档里的示例成为 MCP 工具的测试

[文档教学窗口](../../examples/jsdoc-desk/window.mjs)静态解析源码中的 JSDoc `@example`，把调用和答案按函数及参数类型分组。选择一组后，你只需补一条独立验收记录。系统会用真实函数重现原有示例、核对新答案并重放验收，全部通过才保存工具。

## 试用 Lodash 的命名转换

在已经安装完整开发依赖和 Chrome 的源码目录中运行下列命令。每次指定一个新目录。

```sh
npm run jsdoc-desk -- --out .any2mcp/jsdoc-lesson
```

窗口使用源码目录中固定版本的 `node_modules/lodash/lodash.js`。Lodash 4.18.1 的 306 个示例区块里可以静态解析 131 条简单示例。解析数量不代表可发布工具数量。窗口只展示六个命名转换函数，切换后会显示各自的参数、文档答案以及调用和答案所在的源码行。

1. 选择 `kebabCase`，查看第 14400、14403、14406 行。三组输入各不相同，文档答案却都是 `foo-bar`。重复使用已出现过的输入会被拒绝。
2. 保留新输入 `Red Bag`，先把预期结果填成 `red_bag`。核对程序和授权，勾选确认，点击“验收并生成工具”。此答案使用了下划线，实际函数返回短横线。窗口显示“未发布”，不会生成 MCP 配置。
3. 把预期结果改为 `red-bag`，重新确认并提交。三条文档示例和独立验收均通过后，生成工具 `js_case`。直接点击“调用 MCP”，新输入 `Spring Festival` 应返回 `spring-festival`。
4. 关闭窗口后，把 `bundle/mcp.json` 中的 `mcpServers.any2mcp` 配置载入本机客户端。调用 `js_case`，传入 `{"arg1":"WestCoast"}`，应得到 `{"result":"west-coast"}`。

还可以另用新目录，选择下表中的一种转换。页面里填写的文本无需加引号。

| 函数        | 输入 `Red Bag` 的预期结果 |
| ----------- | ------------------------- |
| `kebabCase` | `red-bag`                 |
| `camelCase` | `redBag`                  |
| `snakeCase` | `red_bag`                 |
| `startCase` | `Red Bag`                 |
| `upperCase` | `RED BAG`                 |
| `lowerCase` | `red bag`                 |

## 换成自己的 CommonJS 模块

仅使用你有权运行、已完整审阅且完全信任的自包含纯计算模块。加载 CommonJS 时会执行整个模块的顶层代码。窗口本身离线运行，程序在受限工作线程中计算。该机制不能安全运行不可信程序。

把下面的合成示例保存为 `layout.cjs`。注释里的两组示例分别计算双面和单面打印的用纸张数。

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

打开窗口只会静态读取文档并在本机显示示例。选择 `sheets`，把工具名填为 `sheets_needed`。填写 `arg1` 为 `9`，`arg2` 选择 `true`，预期结果填 `5`。确认后提交，再试算 `21` 页双面打印，结果应为 `11` 张。MCP 的输入输出均为字符串，客户端传入 `{"arg1":"21","arg2":"true"}`，返回 `{"result":"11"}`。

### 适用范围

- 使用 UTF-8 的 `.js` 或 `.cjs` 文件，大小不超过 1 MiB。导出同步纯函数，不依赖外部包、文件、网络或运行时状态。
- 调用写成 `对象.方法(字面量)`，结果写在同一行末尾或紧接的下一行，用 `// =>` 或 `// ===` 标记。每条调用含 1 到 3 个简单参数，返回一个简单值。每组需要 2 至 32 个不同的文档输入，参数和结果类型一致。注释中的表达式不会作为代码执行。
- 窗口支持非空单行文本、数字和布尔值。文本最多 1024 个 UTF-16 码元。数字绝对值最多 100000，小数最多六位，使用规范的十进制写法，例如 `1.5`。布尔值为 `true` 或 `false`。
- 每次只为一个导出生成一个工具。切换函数或修改验收会清除确认。验收计划暂存在私有目录，操作完成后删除。工具清单保留来源行号、类型和版本摘要，配置含本机绝对路径。请保留对应模块和工具目录，妥善保管配置。
- 运行时重新核对模块版本并复验文档示例。源码发生变化时，旧工具停止调用。重新审阅后使用新目录教学。

## 自动验收

```sh
npm run jsdoc-desk -- --out .any2mcp/jsdoc-check --check
```

`--check` 只使用预先核对过摘要的 Lodash 4.18.1，不能和 `--module` 同用。它验证来源行号、切换函数后的授权清除、错误验收未发布、正确验收后窗口内两次试算、关闭后重启服务两次试算，以及重复示例、多余字段、错误版本和无效参数的拒绝。

输出包括 `before.png`、`refused.png`、`after.png`、`checks.json` 和 `bundle/mcp.json`。若要使用独立安装，先在源码仓库运行 `npm run build`，再在含可信 `node_modules/any2mcp/dist` 的目录执行下列命令。教学窗口和 Lodash 样例来自源码仓库，解析、验证、配置和服务使用当前目录安装的版本。

```sh
node /绝对路径/Any2MCP/examples/jsdoc-desk/window.mjs --installed --out jsdoc-installed --check
```
