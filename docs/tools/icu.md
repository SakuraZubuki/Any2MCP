# 从本机 ICU 发现文本转换工具

`discover-icu` 读取已安装的 `uconv` 版本和公开转换器列表，从[预先审核的 45 个标识符](../../src/icu/catalog.ts)中筛选本机实际可用的操作。每个通过验证的操作生成一个独立的只读 MCP 工具，只接收 `{"text":"..."}`，也只返回一个 `text` 字段。

例如，汉字转写可以把“北京大学”变成 `běi jīng dà xué`。再把声调符号转为数字，得到 `bei3 jing1 da4 xue2`。这种做法适合编目、索引和辅助检索。根据 [ICU 关于跨文字转写的说明](https://unicode-org.github.io/icu/userguide/transforms/general/)，文字转写不会翻译词义。具体拼法可能不同于当地惯例，姓名、多音字、缺省元音和简繁转换都需要人工复核。请另行保留原文。

## 复现真实调用

在项目根目录运行 `npm run build && node examples/icu/demo.mjs`。[演示](../../examples/icu/demo.mjs)在临时目录执行发现，用真实 stdio MCP 客户端对每个已生成工具运行一条[额外的回归样例](../../examples/icu/validation.mjs)。若本机两项拼音能力都通过检查，演示还会用[任务样例](../../examples/icu/task.json)自动推断两步工作流，检查留出结果，并通过新服务查询“北京大学”。

本机一次测试使用 `uconv v2.1 ICU 79.1`，列出 758 个标识符，审核范围内的 45 项都通过了发现时的三组检查，另有 45 项回归样例通过。列表中的别名、反向规则和其他未审核项目不自动生成工具。不同安装版本的数量与输出可能不同。

单独试用时，先查看 `report.checks`，选择状态为 `verified` 的工具。以下例子仅授权汉字转写。

```sh
npm run build
work="$(mktemp -d)"
node dist/cli.js discover-icu --tools "$work/tools"
node dist/cli.js call icu_han_latin '{"text":"北京大学"}' \
  --tools "$work/tools" --allow-icu --only icu_han_latin
```

如果第二个转换也可用，可以生成组合工具。

```sh
node dist/cli.js generate examples/icu/task.json --out "$work/bundle" \
  --tools "$work/tools" --confirm-samples --allow-icu \
  --only icu_han_latin --only icu_pinyin_numeric
```

批量学习其他本机工具时可运行 `node dist/cli.js learn-kit --with-icu --out "$work/kit"`。目录生成不会自动授予调用权限。原有的 `--allow-pack uconv` 提供部分相同功能，如 Unicode 规范化、大小写、宽窄和简繁转换，采用单独的工具名称与权限。使用 `--allow-icu` 时建议用 `--only` 缩小范围，避免同类操作造成推断歧义。

## 已审核的操作

下表列出工具名中 `icu_` 后面的部分。每个转换的准确 ICU 标识符与输入输出样例见[代码清单](../../src/icu/catalog.ts)。

| 用途                             | 操作                                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Unicode 规范化                   | `nfc`、`nfd`、`nfkc`、`nfkd`                                                                                                               |
| 拉丁字符近似、大小写、排版标点   | `latin_ascii`、`lower`、`upper`、`title`、`publishing`                                                                                     |
| 宽窄转换与字符检查               | `fullwidth_halfwidth`、`halfwidth_fullwidth`、`unicode_names`、`unicode_points`                                                            |
| 简繁、汉字转拼音、声调与注音     | `traditional_simplified`、`simplified_traditional`、`han_latin`、`pinyin_numeric`、`numeric_pinyin`、`bopomofo_latin`、`latin_bopomofo`    |
| 假名与韩文                       | `hiragana_katakana`、`katakana_hiragana`、`hiragana_latin`、`katakana_latin`、`latin_katakana`、`latin_hiragana`、`hangul_latin`           |
| 希腊、西里尔及高加索地区文字转写 | `greek_latin`、`cyrillic_latin`、`ukrainian_latin`、`georgian_latin`、`armenian_latin`                                                     |
| 希伯来文、阿拉伯文与泰文转写     | `hebrew_latin`、`arabic_latin`、`thai_latin`                                                                                               |
| 南亚文字转写                     | `devanagari_latin`、`bengali_latin`、`tamil_latin`、`gujarati_latin`、`kannada_latin`、`malayalam_latin`、`gurmukhi_latin`、`telugu_latin` |
| 音标表示转换                     | `ipa_xsampa`、`xsampa_ipa`                                                                                                                 |

根据 [Unicode 标准附录 15](https://www.unicode.org/reports/tr15/)，NFC 和 NFD 使用规范等价关系，NFKC 和 NFKD 还会处理兼容等价字符。后两种可能丢失有意义的形态区别，例如将圈号数字 ① 转成 1。四种规范化操作均使用 Node 的 `String.normalize` 交叉检查实际结果。

## 怎样判断能不能调用

1. 只从项目认可的系统安装路径定位 `uconv`。程序不从当前工作目录、调用者的 `PATH` 或清单中选择命令。使用前应确认本机程序及其依赖可信。
2. 读取 `-V` 和 `-L`，只接受精确列出的审核标识符。按 [ICU 官方 uconv 手册](https://github.com/unicode-org/icu/blob/main/icu4c/source/extra/uconv/uconv.1.in)，`-x` 还能接受复合转换或自定义规则。插件只会从内置清单取出单个固定 ID。用户文本只进标准输入，不能指定规则、参数、编码或文件路径。
3. 每个 ID 先跑两组固定样本，再单独校验第三组。任一结果不匹配都跳过该项。报告用 `not-listed`、`mismatch`、`holdout-mismatch` 或 `failed` 标明原因。通过的清单固定程序和样例摘要、版本，以及排序后的完整标识符集合摘要。顺序变化不影响摘要。
4. 发现前后和实际调用前后均核对环境。实际转换用户输入之前再跑第三组检查。即使版本相同，列表增删或检查样例输出改变也会阻止使用旧清单。请在新目录重新发现、审阅并验证。样例检查不能覆盖所有动态库或数据表变化。

缺少系统程序时报告 `missing`。无法检查环境或没有任何转换通过时报告 `unavailable`，发现期间环境发生变化时报告 `changed`。以上情况均无可发布工具，单独运行的 `discover-icu` 会以非零状态退出。部分通过时报告 `partial`，仅保存通过的条目。

输入限 1 到 4,096 个 UTF-16 代码单元，输出最多 4,096 个。拒绝 NUL 和无效 Unicode 文本，转换造成的扩张超限时不会截断结果。每个进程最多运行 2 秒，标准输出和标准错误各受 96 KiB 限制。发现及单次调用分别为启动子进程预留 20 秒和 6 秒的总预算。只在本机运行固定转换，无需联网。
