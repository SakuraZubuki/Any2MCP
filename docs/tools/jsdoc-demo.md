# 从两个库的 JSDoc 示例学出 32 个工具

[这个实验](../../examples/jsdoc/demo.mjs)读取仓库依赖中的 `lodash/lodash.js` 和 `inflection/lib/inflection.js`。学习器从原始 `@example` 注释中提取调用和预期答案，逐组运行实际导出函数。最后只选两个已验收的工具，把表单里的英文单数名称变成集合标识。例如 `--OrderEntry--` 应得到 `order-entries`。

## 运行实验

需要项目依赖和一个尚不存在的输出目录。在仓库根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm run jsdoc -- --out .any2mcp/jsdoc-test
```

已构建时可以直接运行 `node examples/jsdoc/demo.mjs --out .any2mcp/jsdoc-test2`。验证独立安装包时，保留仓库依赖，进入已安装 `node_modules/any2mcp` 的测试目录，再执行以下命令。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/jsdoc/demo.mjs" --installed --out ./jsdoc-installed
```

两种模式均从仓库根目录解析两个样例库。脚本核对已审阅版本的源文件 SHA-256，复制到输出目录，仅授权这两个副本。版本或内容变化会使验收停止。请先重新审阅文件、导出函数与校验答案，再决定是否更新样例。

## 学习计划从哪里来

`inspect-jsdoc` 静态读取示例。它能处理 Lodash 的下一行 `// =>` 和 inflection 的行末 `// ===`。只接受可单独解析的调用和标量字面量。注释内的变量声明、函数体和其他语句都不会交给执行器运行。预览中的拒绝记录按源码行定位，可能包含一个示例块里的多行。

[验收清单](../../examples/jsdoc/checks.mjs)固定已审阅方法，并用独立样例的参数类型和返回类型选择预览中的唯一分组。每个选中组至少需要两条不同输入的可用文档示例。输入和答案均为手工给定，脚本不会把待测函数的返回值写成预期答案。

| 固定依赖         | 示例块 | 用于训练的文档调用 | 不同导出方法 | MCP 工具 |
| ---------------- | -----: | -----------------: | -----------: | -------: |
| lodash 4.18.1    |    306 |                 67 |           25 |       26 |
| inflection 3.0.2 |     16 |                 16 |            6 |        6 |

例如，Lodash 的 `inRange` 有两种参数形式，分别学成 `js_in_range` 和 `js_in_range_between`。二者共享同一个导出名，单工具配置另外用 `--only` 指定被授权的工具。字符串补齐类方法保留输出两端的空格。inflection 的部分 `inflect` 示例缺少参数分隔符，这些行直接排除。只有一个匹配示例的方法也不会进入该批次。

`learn-jsdoc` 需要显式确认执行模块、固定源文件摘要、逐项授权导出名。它运行实际模块代码，请仅用于可信、已审阅、独立且无副作用的 CommonJS 文件。文件初始化本身也会执行，单独工作线程不能保证未知代码安全。实验中没有动态下载或安装其他包的步骤。

## 分开检验教学和使用

每个工具有两条独立新样例。第一条进入学习计划的 `checks`，保留原生类型，例如 `{"args":["chairs",1],"expected":"chair"}`。第二条只在生成配置后由 MCP SDK 通过 stdio 调用。工具参数名依次为 `arg1`、`arg2`、`arg3`，参数和结果均使用字符串。例如调用 `js_inflect` 时传 `{"arg1":"book","arg2":"3"}`，应得到 `{"result":"books"}`。

- `*-preview.json`、`*-plan.json` 和 `*-learned.json` 可追溯分组标识、文档行号、独立答案和学习结果。
- `profiles/index.json` 索引 32 份独立启动配置。脚本逐一检查每份配置只授予一个文件、一个方法、一个工具和相应的版本指纹。所有 SDK 调用实测结果保存在 `trials.json`。
- `bundle/mcp.json` 只公开组合工具 `collection_slug`。把它加载到本机 stdio 客户端，传入 `{"label":"TeamReport"}`，应得到 `{"slug":"team-reports"}`。保留整个输出目录和相应的运行环境。

也可以在仓库根目录用命令行复查一份配置。下面的指纹来自刚才在本机生成的 `js_inflect` 配置，适用于这一轮结果。

```sh
d=.any2mcp/jsdoc-test
pin=$(node -p "require('./$d/profiles/index.json').records.find(r => r.name === 'js_inflect').pin")
node dist/cli.js call js_inflect '{"arg1":"book","arg2":"3"}' \
  --tools "$d/tools" --only js_inflect --pin "$pin" \
  --allow-jsdoc "$d/inflection.js" --allow-export inflect
```

## 让数据决定跨库顺序

[项目文件](../../examples/jsdoc/project.json)只给两个候选工具和初始输入、最终答案，没有中间值或手写参数映射。脚本先运行一份有歧义的训练集。`Print Job` 和 `Customer Note` 无论先转连字符还是先转复数，都能得到相同答案。能区分顺序的 `__MeetingRoom__` 属于独立验收，因此必须报告 `GENERATE_AMBIGUOUS`。

第二次学习在训练集中加入 `__SalesCategory__`。先执行 Lodash 的 `kebabCase` 得到 `sales-category`，再执行 inflection 的 `pluralize` 得到 `sales-categories`。反过来会得到 `sales-category-s`。选定顺序后用 `PurchaseOrder` 独立验收，结果和调用图见 `generated.json`。这一规则只在示例覆盖的英文命名形式上验证，无法保证所有专有名词或不规则复数都符合预期。

`checks.json` 汇总拒绝检查、实际调用和重启结果。脚本测试错误摘要、授权方法不符、独立答案错误、缺少文件或方法授权、调用内部工具和多余参数。它还向输出目录中的 inflection 副本追加一行注释，确认当前连接立即拒绝调用。恢复原始字节后，在新客户端进程中验证另一条输入，最后用原项目和指纹执行 `refresh`，预期状态为 `healthy`。

## 给两个库再接一份 CSV

[装箱标签实验](../../examples/jsdoc/labels.mjs)用一份合成 CSV 保存五个货号的英文名与数量上下限。它在新的输出目录里重新学习两个库，另生成 `packing_label(item, amount)`。在仓库根目录执行以下命令。

```sh
npm run build
node examples/jsdoc/labels.mjs --out .any2mcp/packing
```

这里有四个候选操作。我们明确指定可传递的字段范围，货号只交给查表工具，两列数字都可用作数量上限或下限。两段训练示范还提供了查到的最低数量和调整后的数量。系统要决定数字列的顺序、哪一个函数能给出调整后的数量，以及应该将哪个值用于单复数。第三条记录只用于验收。

[搜索](../workflows/generate.md)实际调用 9 次，学到三步。先查 CSV，再用 Lodash 的 `clamp` 限定数量，最后让 Inflection 的 `inflect` 用调整后的值决定单复数。只会返回布尔值的 `inRange` 没有进入最终配置。可在 `generated.json` 核对每个角色收到的字段和最终连线。

| 新货号 | 输入数量 | 应返回 |
| --- | --- | --- |
| `D4` | `10` | `4 categories` |
| `E5` | `0` | `1 child` |
| 重启后再次使用 `E5` | `3` | `3 children` |

输出为 `count` 和 `word` 两个字符串。脚本另验证找不到货号、非规范数字 `01` 和 CSV 内容变化都会令调用失败。只演示合成的英文标签，使用整数输入。执行器沿用一般数字契约，实际库存业务所需的整数校验须另行配置。它不会操作库存或打印机。

## 加入综合工具目录

已具备[综合目录示例](../../examples/library/demo.mjs)所需的本机工具时，可用 `--with-jsdoc` 加入同一批 32 个签名。两个程序共享教学和校验清单。单独体验上述两库时只需运行 `npm run jsdoc`。

```sh
npm run library -- --with-jsdoc --out .any2mcp/library-jsdoc
```

目录首页按“JavaScript 函数”分组，可通过库名或中文用途搜索。每份独立配置只保留对应源文件、导出名和工具的权限。运费示例最终发布的服务不保留 JavaScript 库的权限。重新打开本机试用窗口时，传入本次验收输出的目录指纹，并保持与生成时相同的选项。

```sh
npm run try-library -- --library .any2mcp/library-jsdoc --with-jsdoc --pin "$PIN"
```
