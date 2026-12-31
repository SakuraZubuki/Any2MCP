# 从可见卡片生成 MCP 查询

`learn-site` 可以在同一次读取中识别[表格](table.md)与成组的商品、活动卡片。每组生成一个只读工具，调用者提供一个精确的键，获得一条记录。只适用于用户明确授权、无需登录、GET 无副作用的本机静态测试页。

在仓库根目录运行 `npm run cards`。[演示](../../examples/cards/demo.mjs)启动一个临时站点，读取两个明确指定的页面，生成工具清单并通过真实的 MCP 客户端查询。完成后会关闭服务、删除临时清单。

| 页面内容                      | 输入                  | 返回数据               |
| ----------------------------- | --------------------- | ---------------------- |
| 画室首页的 Inventory 商品卡片 | `{"sku":"IN-03"}`     | Indigo ink 当前库存 24 |
| 同页同名同字段的库存表格      | `{"sku":"IN-03"}`     | Indigo ink 上月库存 10 |
| 另行指定的周末工坊页          | `{"column_1":"W-23"}` | 蓝染，14:00 开场       |

## 手动复现

运行 `npm run build` 和 `node examples/cards/app.mjs`。在另一个终端执行以下命令，按提示粘贴服务打印的源地址，形如 `http://127.0.0.1:端口`。

```sh
printf 'Origin > '
read -r origin
tools="$(mktemp -d)"
node dist/cli.js learn-site "$origin" "$origin/events" \
  --prefix studio --confirm-read --tools "$tools"
node dist/cli.js list --tools "$tools" --allow-origin "$origin"
```

从 `report.pages[0].cards[0].tool` 复制卡片工具名。发现命令不会自动授予查询权限。以下命令单独授权对应的源和工具。

```sh
printf 'Inventory card tool > '
read -r tool
node dist/cli.js call "$tool" '{"sku":"IN-03"}' \
  --tools "$tools" --allow-origin "$origin" --only "$tool"
```

`report.summary.cards` 统计已发现的卡片组，包括跳过的组。每组的 `rows` 是可见卡片数。没有卡片时，报告省略相应的 `cards` 属性。报告和工具清单包含组标题、字段名、别名、地址等结构信息，不保存业务键样本和卡片值。

## 可识别的 HTML

[WHATWG 对 article 的定义](https://html.spec.whatwg.org/multipage/sections.html#the-article-element)适合描述可独立使用的条目。[WHATWG 对 dl 的定义](https://html.spec.whatwg.org/multipage/grouping-content.html#the-dl-element)允许一组中有多个名称或多个值，也允许用 `div` 包裹各组。这里选取每个名称恰好对应一个值的子集，便于确定一条记录中每个 MCP 输出字段的含义。

```html
<section>
  <h2>Inventory</h2>
  <article>
    <dl>
      <dt>SKU</dt>
      <dd>IN-03</dd>
      <dt>Available</dt>
      <dd>24</dd>
    </dl>
  </article>
  <article>
    <dl>
      <dt>SKU</dt>
      <dd>BR-41</dd>
      <dt>Available</dt>
      <dd>17</dd>
    </dl>
  </article>
</section>
```

- 每组由同一个 `body`、`main`、`section` 或 `div` 下的直接子元素 `article` 组成。至少两条可见记录，每组最多 1,000 个直接子 `article`，每页最多 12 组。多组时，每个要生成工具的容器都需要一个唯一、直接可见的 `h1` 至 `h6` 标题。组内记录自己的标题不参与字段映射。
- 每个可见条目直接包含一个 `dl`，其中有 2 至 16 对 `dt` 和 `dd`。同组所有条目采用相同字段顺序和布局。可像上例一样平铺，也可以将每对分别包为 `<div><dt>活动编号</dt><dd>W-23</dd></div>`，参见[中文示例](../../examples/cards/app.mjs)。
- 整张隐藏的卡片会跳过。可见卡片中若字段或其子元素被隐藏，或存在重复字段名、嵌套表格、表单、输入控件、多个值等情况，将拒绝整组。明显含凭据标记的组标题和字段也会被拒绝。
- 字段名和文本值采用 NFC，去首尾空白并合并连续空白。优先从 `SKU`、`ID`、编号等标识字段中选出唯一合格的键。只有完全没有标识字段时才在所有字段中寻找唯一合格的列。键必须非空、不超过 256 个字符且在可见记录间唯一。没有合格键会报告 `SITE_NO_UNIQUE_KEY`，多个候选会报告 `SITE_AMBIGUOUS_KEY`，两者都不会生成工具。数据碰巧唯一时仍需核对业务含义。

## 查询与变化

卡片沿用 `table` 提供方。清单内的 `contract.cards` 保存容器类型和分组方式，例如 `{"container":"section","grouping":"flat"}`。按对包裹时 `grouping` 为 `wrapped`。旧表格清单不含这个字段，名称生成规则保持原样。卡片名称摘要额外区分布局类别，两个模式互不回退。卡片不接受 `headings` 重映射。

每次查询重新读取目标页面，核对组标题、容器、分组方式、字段顺序和键的唯一性，检查整组后才返回一条匹配记录。键不存在时返回 `CARD_NOT_FOUND`。重复键、部分隐藏、意外的新唯一候选或模式变化会使查询失败。改版后应重新发现并审阅新清单。相同结构下的业务含义变化需要另行[验证样例](../maintenance/verification.md)。

发现和卡片运行时都对每个指定地址仅发起一次匿名 GET。沿用[本机站点约束](site.md)，仅接受最多 512 KiB 的 UTF-8 HTML。离线渲染禁用站点脚本和 Service Worker，不跟随链接、加载外部样式、读取链接属性或提交表单。依赖外部样式、跳转、设置 Cookie 等会被拒绝。可见性检查无法识别所有视觉遮挡或敏感数据，使用前应确认整页内容适合授权读取。
