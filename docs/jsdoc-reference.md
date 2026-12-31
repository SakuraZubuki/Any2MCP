# 核对 README 和源码示例

`compare-jsdoc` 可在选择方法之前找出文档间的分歧。命令只读取明确指定的两个本地文件，不加载库、不执行示范、不跟随链接、不创建工具，也不改变授权。比较结果无法判定某个答案在运行时是否正确。

## 复现 Inflection 的两处分歧

安装项目开发依赖并构建后，运行以下命令。

```sh
node dist/cli.js compare-jsdoc node_modules/inflection/lib/inflection.js \
  --reference node_modules/inflection/README.md
```

在项目锁定的 Inflection 3.0.2 中，源码有 32 条可解析示范，README 有 35 条。28 对结果一致、2 对冲突，另有 2 条仅在源码出现、5 条仅在 README 出现。默认输出隐藏参数和答案，保留原始文件的 SHA-256 摘要、方法名、调用和答案的行号。

下表展示了为这份公开测试数据加上 `--show-examples` 后可查到的值。扩展报告包含所有解析成功的样例值，分享前请先检查内容。

| 方法与参数              | 源码行号 | 源码答案    | README 行号 | README 答案 |
| ----------------------- | -------: | ----------- | ----------: | ----------- |
| `pluralize('octopus')`  |      609 | `octopuses` |          76 | `octopi`    |
| `inflect('octopus', 2)` |      650 | `octopuses` |         140 | `octopi`    |

两边确实给出了不同答案。选择候选方法时应先核对软件版本和业务需求，再准备独立的验证样例。诊断不会替换任何一方的值。

## 读取报告

- `sourceDigest` 和 `referenceDigest` 对应本次读取的原始文件字节。报告固定返回 `authorization: "none"`。
- `sourceExamples`、`referenceExamples` 统计两边通过静态解析的条数。按方法名、参数数量和参数的顺序、类型、值配对。别名可以不同，数字 `1` 和字符串 `"1"` 分属不同输入。
- `matches` 和 `conflicts` 逐对列出相同输入的相同和不同答案。重复输入会检查所有组合，防止最后一条覆盖其他答案。因此配对总数可能超过示范数。`sourceOnly` 和 `referenceOnly` 分别列出在对方找不到相同输入的条目。
- `sourceLine`、`sourceAnswerLine`、`referenceLine`、`referenceAnswerLine` 从 1 开始。扩展报告还含 `args`、`sourceExpected`、`referenceExpected`。单侧条目只展示对应一方的证据。
- `rejected.source` 和 `rejected.reference` 只列出行号与原因码。缩进的安装命令、参数说明、初始化代码和不支持的多行表达式也可能被计入拒绝数。两边共享[单行示范语法](jsdoc-parse.md)。

## 识别范围与限制

参考文件须为非空、无 NUL 字符、最多 512 KiB 的 UTF-8 普通 `.md` 文件，拒绝符号链接文件。只扫描以下两种顶层代码区域。

- 文档开头或空行后出现的四空格或制表符缩进，连续缩进行属于同一区域。
- 以至少三个反引号或波浪号围起来的代码，开头语言名须为 `js` 或 `javascript`，忽略大小写。结尾围栏须用同一字符且长度不短于开头。未闭合的 JS 围栏按 `UNCLOSED` 拒绝。

解析器不渲染 Markdown，不解析嵌套列表、引用或 HTML 结构。调用和答案不能跨代码区域。参考文件最多检查 4096 个非空代码行。两侧匹配和单侧证据合计最多 8192 条，证据条目的紧凑 JSON 字节合计最多 4 MiB。读取参考文件失败时报告 `JSDOC_REFERENCE`，超出比较预算时报告 `JSDOC_LIMIT`，不会输出部分结果。

```sh
node --test test/jsdoc-parse.test.mjs test/jsdoc-reference.test.mjs
```
