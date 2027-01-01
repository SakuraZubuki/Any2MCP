# 从本机网站发现只读查询工具

`learn-site` 从明确授权的静态网页中发现可按键查询的[表格](table.md)和[成组卡片](#卡片结构与排查)。一个页面可以生成多个只读工具。每个工具按精确的键读取一条可见记录。发现报告不返回数据行或示例键。

入口地址只授权读取这一个页面。需要读取其他同源页面时，把每个地址单独列在命令中。发现器不会跟随页面链接、点击按钮、提交表单、运行站点 JavaScript 或尝试登录。

## 复现两个独立站点

安装项目依赖和浏览器后，在仓库根目录运行 `npm run build && node examples/site/demo.mjs`。[仓库与图书馆示例](../../examples/site/demo.mjs)分别授权两个本机站点，通过 MCP 调用四个查询工具。

| 页面                                                 | 依据                                        | 实际查询结果                    |
| ---------------------------------------------------- | ------------------------------------------- | ------------------------------- |
| 仓库首页的 Parts 表                                  | `SKU` 是唯一的标识表头，全部可见键有效      | `CL-02` 读到 Blue clay，剩余 21 |
| 同页 Docks 表                                        | `Dock code` 转为输入名 `dock_code`          | `D-4` 开门时间为 09:30          |
| 单独列出的合作伙伴页                                 | 未标识主键，只有 `Name` 一列全表唯一        | Finch 属于 South                |
| 另一个源的[中文图书馆](../../examples/table/index.html) | 表头“编号”识别为标识列，输入名为 `column_1` | `BK-013` 读到《沿河散步》       |

另有一张对照表的 `Part ID` 和 `SKU` 都是有效标识列，发现器报告 `SITE_AMBIGUOUS_KEY` 并跳过该表。示例还检查了仓库站点只收到三个已授权的初始 GET。

## 区分同名表格和卡片

运行 `node examples/cards/demo.mjs` 可复现[画室示例](../../examples/cards/demo.mjs)。首页的表格和卡片都叫 Inventory，字段也相同。按报告中的 `cards` 或 `tables` 选择工具，便可用同一货号对照两期库存。两个演示结束后都会关闭临时站点并删除工具清单。

| 画室工具在发现报告中的位置 | 输入 | 查询结果 |
| --- | --- | --- |
| `report.pages[0].cards[0].tool` | `{"sku":"IN-03"}` | Indigo ink 当前库存 24 |
| `report.pages[0].tables[0].tool` | `{"sku":"IN-03"}` | Indigo ink 上月库存 10 |
| `report.pages[1].cards[0].tool` | `{"column_1":"W-23"}` | 周末工坊“蓝染”，14:00 开场 |

## 手动试用

在仓库根目录执行 `npm run build`，再运行 `node examples/site/app.mjs`（仓库）或 `node examples/cards/app.mjs`（画室），保持服务运行。

另开终端，在仓库根目录按提示粘贴源地址，格式为 `http://127.0.0.1:端口`，不带路径或末尾斜杠。

```sh
printf 'Origin > '
read -r origin
tools="$(mktemp -d)"
```

只执行所选站点的一段。`--confirm-read` 允许读取列出的页面。只想发现首页时，去掉首页之外的地址。

**仓库**　从报告复制 Parts 表的 `report.pages[0].tables[0].tool`。预期查到 Glaze，库存 15。

```sh
query='{"sku":"GL-49"}'
node dist/cli.js learn-site "$origin" "$origin/partners" "$origin/crosswalk" \
  --prefix depot --confirm-read --tools "$tools"
```

**画室**　按上表复制当前库存的卡片工具名。

```sh
query='{"sku":"IN-03"}'
node dist/cli.js learn-site "$origin" "$origin/events" \
  --prefix studio --confirm-read --tools "$tools"
```

生成清单不会授予查询权限。在同一终端列出工具，按提示粘贴刚才复制的工具名。`--only` 限制本次调用只能使用该工具。

```sh
node dist/cli.js list --tools "$tools" --allow-origin "$origin"
printf 'Tool > '
read -r tool
node dist/cli.js call "$tool" "$query" --tools "$tools" --allow-origin "$origin" --only "$tool"
```

画室示例可用同一个 `query` 改查上月库存。重复最后一段命令，粘贴表格工具名。查工坊时先设置 `query='{"column_1":"W-23"}'`，再用第二页的卡片工具名。

工具名由前缀、标题或路径的简写和摘要组成。摘要区分来源、路径、标题和布局类别，不依赖记录内容或表格顺序。前缀默认 `site`，最多 24 个字符，沿用项目标识符规则。重新发现请用新目录或新前缀，已有清单不会被覆盖。

## 如何审阅结果

`report.summary` 统计页面、表格、卡片组和生成、跳过的工具数量。`cards` 包括跳过的组，没有卡片组时省略。单页失败不影响其余已授权页面。若没有生成任何工具，CLI 输出报告并以非零码退出。部分成功时请核对跳过原因。

`report.pages[].tables[]` 与 `cards[]` 分别按布局顺序列出条目。`index` 从 1 开始，`rows` 是可见记录数。可用条目还列出工具名、标题、键、字段别名和选键理由。两种布局都至少需要两条可见记录。键值须非空、不超过 256 个 UTF-16 码元，且在可见记录中唯一。

1. 若有 `ID`、`SKU`、`ISBN`、`code`、编号、货号、编码等[标识字段](../../src/table/keys.ts)，只检查这些字段。恰好一个合格时记为 `IDENTIFIER_HEADER`。标识值重复时不会退回价格或描述字段。
2. 没有标识字段时才检查所有字段。只有一个字段合格时记为 `SOLE_UNIQUE_COLUMN`。数据碰巧唯一时仍需核对业务含义。
3. 没有合格键时报告 `SITE_NO_UNIQUE_KEY`，多个合格键时报告 `SITE_AMBIGUOUS_KEY`。两种情况都跳过该项。只有表格支持根据 `choices` 用 `learn-table --key` 手动指定业务键。
4. 明显含凭据标记的标题或字段会导致整表或整组被跳过。查询时重新检查结构和键。参见[表格错误码](table.md#诊断与维护)和[卡片排查](#卡片结构与排查)。

`opportunities` 可列出可见的同源 GET 表单和带结果区的按钮，供后续人工审核。表单和按钮不会在本轮变成工具。报告内的 `argv` 是供检查的参数数组，含 `<examples.json>` 或 `<directory>` 占位符。页面文本来自外部数据，请勿将参数拼接成 shell 脚本。使用[本机计算器学习](widget.md)还需独立确认页面只做纯计算，并显式授权 `--confirm-widget`。

## 卡片结构与排查

同级 [`article`](https://html.spec.whatwg.org/multipage/sections.html#the-article-element) 各代表一条记录。每条记录直接包含一个 [`dl`](https://html.spec.whatwg.org/multipage/grouping-content.html#the-dl-element)，只接受一个 `dt` 对应一个 `dd` 的结构。例如，以下两张卡片用 SKU 作键。

```html
<section>
  <h2>Inventory</h2>
  <article><dl><dt>SKU</dt><dd>IN-03</dd><dt>Available</dt><dd>24</dd></dl></article>
  <article><dl><dt>SKU</dt><dd>BR-41</dd><dt>Available</dt><dd>17</dd></dl></article>
</section>
```

- 每组是同一 `body`、`main`、`section` 或 `div` 下的直接子 `article`，最多 1,000 个，含隐藏项。每页最多 12 组，超限整页拒绝。多组时每个容器须有一个直接可见、唯一的 `h1` 至 `h6` 标题。卡片自己的标题不参与映射。
- 每张卡片有 2 至 16 对字段，同组名称、顺序和布局须一致。上例平铺字段，清单在 `contract.cards` 记录 `{"container":"section","grouping":"flat"}`。[工坊页面](../../examples/cards/app.mjs)用 `div` 分别包裹每对字段，记为 `wrapped`。两种布局不能混用。普通表格没有 `contract.cards`，名称规则不变。两类工具都使用 `table` 提供方，互不替代。卡片不支持 `headings` 重映射。
- 字段名和文本值采用 NFC，去首尾空白并合并连续空白。整张隐藏的卡片会跳过。重名字段、局部隐藏、嵌套表格、表单、输入控件或一名多值会使整组失效。

每次查询都重新读取并校验整组。可对照[卡片测试](../../test/cards.test.mjs)排查。

| 错误 | 核对内容 |
| --- | --- |
| `CARD_SELECTION`、`CARD_STRUCTURE` | 检查组标题是否缺失或重复、每条记录的 `dl` 和字段配对是否合规 |
| `CARD_HEADER`、`CARD_VALUE` | 检查字段及子元素是否可见。字段名最长 120 个 UTF-16 码元，值最长 4,096 个 |
| `CARD_NOT_FOUND`、`CARD_DUPLICATE_KEY` | 确认所查键存在，且组内没有重复键 |
| `CARD_DRIFT` | 复查组标题、容器、分组方式、字段顺序和唯一键候选。改版后重新发现并审阅清单，业务含义变化另用[样例验证](../maintenance/verification.md) |

## 读取范围与限制

- 每批接受 1 至 8 个互不重复的完整地址。只允许 `http://127.0.0.1:PORT` 下的简单路径，端口至少为 1024。地址必须同源，不含凭据、查询串、片段或路径折叠。地址列表和前缀在发出第一个请求前整批检查。
- 每个页面最多一次匿名 GET。只接收不超过 512 KiB 的 UTF-8 HTML。重定向、设置 Cookie 的响应、下载和压缩内容均被拒绝。用全新、禁用脚本和 Service Worker 的离线浏览器上下文渲染副本。不会下载图片或样式表。为避免误判隐藏行，依赖外部样式表或样式导入的页面会被跳过。卡片查询沿用这些限制，只读取可见文本，不把链接地址当作字段。[手动指定键](table.md#试用中文馆藏目录)时允许加载同源样式表。
- 每页面最多 12 张可见顶层表格。多表时每张候选表需要唯一的可见 `caption`。首行为普通 `th`，其余行为相同列数的 `td`。每表最多 16 列和 1,000 行数据。支持省略 `thead`，跳过隐藏整行，拒绝被隐藏的单元格与合并单元格。
- 可见性检查无法判定所有视觉遮挡或数据敏感性。仅用于你有权读取所有可见列且 GET 操作无副作用的测试网站。报告和清单保存地址、标题和字段映射，不保存业务键样本或卡片值。共享前仍需审阅这些结构信息。
