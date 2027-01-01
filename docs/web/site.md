# 从本机网站发现只读查询工具

`learn-site` 从明确授权的静态网页中发现可按键查询的[表格](table.md)和[成组卡片](cards.md)。一个页面可以生成多个只读工具。每个工具按精确的键读取一条可见记录。发现报告不返回数据行或示例键。

入口地址只授权读取这一个页面。需要读取其他同源页面时，把每个地址单独列在命令中。发现器不会跟随页面链接、点击按钮、提交表单、运行站点 JavaScript 或尝试登录。

## 复现两个独立站点

在已经安装项目依赖和浏览器的仓库根目录运行 `npm run site`。[演示](../../examples/site/demo.mjs)启动两个临时本机服务，分别授权发现，再通过一个真实的 MCP 客户端调用四个生成的工具。

| 页面                                                 | 依据                                        | 实际查询结果                    |
| ---------------------------------------------------- | ------------------------------------------- | ------------------------------- |
| 仓库首页的 Parts 表                                  | `SKU` 是唯一的标识表头，全部可见键有效      | `CL-02` 读到 Blue clay，剩余 21 |
| 同页 Docks 表                                        | `Dock code` 转为输入名 `dock_code`          | `D-4` 开门时间为 09:30          |
| 单独列出的合作伙伴页                                 | 未标识主键，只有 `Name` 一列全表唯一        | Finch 属于 South                |
| 另一个源的[中文图书馆](../../examples/table/index.html) | 表头“编号”识别为标识列，输入名为 `column_1` | `BK-013` 读到《沿河散步》       |

另有一张对照表的 `Part ID` 和 `SKU` 都是有效标识列，发现器报告 `SITE_AMBIGUOUS_KEY` 并跳过该表。示例还检查了仓库站点只收到三个已授权的初始 GET。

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

**画室**　从报告复制 Inventory 卡片的 `report.pages[0].cards[0].tool`。预期查到 Indigo ink，库存 24。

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

工具名由前缀、标题或路径的简写和摘要组成。摘要区分来源、路径、标题和布局类别，不依赖记录内容或表格顺序。前缀默认 `site`，最多 24 个字符，沿用项目标识符规则。重新发现请用新目录或新前缀，已有清单不会被覆盖。

## 如何审阅结果

`report.summary` 统计请求、检查和拒绝的页面数，发现的表格和卡片组数，以及生成和跳过的工具数。一个页面失败不妨碍检查其他已授权页面。没有生成任何工具时，CLI 仍输出报告并以非零码退出。部分成功时请核对所有跳过原因。

`report.pages[].tables[]` 和 `cards[]` 分别按可见表格与卡片组的顺序编号，`index` 从 1 开始。可用条目列出工具名、标题、可见记录数、键、字段别名和选键理由。两类布局都要求至少两条可见记录。键值须非空、不超过 256 个 UTF-16 码元，在可见记录中唯一。

1. 若有 `ID`、`SKU`、`ISBN`、`code`、编号、货号、编码等[标识字段](../../src/table/keys.ts)，只检查这些字段。恰好一个合格时记为 `IDENTIFIER_HEADER`。标识值重复时不会退回价格或描述字段。
2. 没有标识字段时才检查所有字段。只有一个字段合格时记为 `SOLE_UNIQUE_COLUMN`。数据碰巧唯一时仍需核对业务含义。
3. 没有合格键时报告 `SITE_NO_UNIQUE_KEY`，多个合格键时报告 `SITE_AMBIGUOUS_KEY`。两种情况都跳过该项。只有表格支持根据 `choices` 用 `learn-table --key` 手动指定业务键。
4. 明显含凭据标记的标题或字段会导致整表或整组被跳过。查询时重新检查结构和键。参见[表格错误码](table.md)和[卡片变化检查](cards.md#查询与变化)。

`opportunities` 可列出可见的同源 GET 表单和带结果区的按钮，供后续人工审核。表单和按钮不会在本轮变成工具。报告内的 `argv` 是供检查的参数数组，含 `<examples.json>` 或 `<directory>` 占位符。页面文本来自外部数据，请勿将参数拼接成 shell 脚本。使用[本机计算器学习](widget.md)还需独立确认页面只做纯计算，并显式授权 `--confirm-widget`。

## 读取范围与限制

- 每批接受 1 至 8 个互不重复的完整地址。只允许 `http://127.0.0.1:PORT` 下的简单路径，端口至少为 1024。地址必须同源，不含凭据、查询串、片段或路径折叠。地址列表和前缀在发出第一个请求前整批检查。
- 每个页面最多一次匿名 GET。只接收不超过 512 KiB 的 UTF-8 HTML。重定向、设置 Cookie 的响应、下载和压缩内容均被拒绝。用全新、禁用脚本和 Service Worker 的离线浏览器上下文渲染副本。不会下载图片或样式表。为避免误判隐藏行，依赖外部样式表或样式导入的页面会被跳过。卡片查询沿用这些限制。[表格查询](table.md)允许加载同源样式表。
- 每页面最多 12 张可见顶层表格。多表时每张候选表需要唯一的可见 `caption`。首行为普通 `th`，其余行为相同列数的 `td`。每表最多 16 列和 1,000 行数据。支持省略 `thead`，跳过隐藏整行，拒绝被隐藏的单元格与合并单元格。
- 可见性检查无法判定所有视觉遮挡或数据敏感性。仅用于你有权读取所有可见列且 GET 操作无副作用的测试网站。清单会保存地址、表标题和表头映射，请审阅这些结构信息后再共享。
