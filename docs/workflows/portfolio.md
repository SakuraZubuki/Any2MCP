# 让多项任务共用学习结果

仓库能把 2 至 16 项只读任务生成一个可独立复验的包。任务之间可以共用同一项能力。每项任务的输入、数据传递范围、复验样例与运行授权分别检查。示范、试算和回归只应使用已审阅的非敏感数据。

## 先试用六项本机任务

在源码仓库运行以下命令。需要 Node 20.19+、可信的 `cut`、`sort`、`wc`、`uconv`、[兼容的系统 Vim](../desktop/vim-chain.md) 和[支持内存反序列化的 Python 与 SQLite](../files/sqlite.md)。本例会探测[固定的本地工具包](../tools/toolpacks.md)，实际任务只会使用筛选后的操作。系统程序缺失时请改用下文的简化示例。

```sh
npm ci --ignore-scripts
npm run workbench -- --out .any2mcp/workbench
```

在生成命令末尾加 `--live` 即可在验收后打开[只读试用窗口](../desktop/trial.md)，切换六项任务并输入新参数。需要已安装 Chrome 或 Playwright Chromium。

打开 `.any2mcp/workbench/index.html`，可以逐项查看推断出的参数映射、任务指纹、共用的步骤和 60 条真实调用的回放。页面离线呈现，浏览页面不会执行 MCP 工具。省略 `--out` 会在临时目录运行并清理。指定输出时需要全新目录，构建中断时应检查该目录并重新选择输出位置。

| 公开任务 | 示例参数 | 输出 |
| --- | --- | --- |
| `locate_book` | `{"id":"004"}` | 从 SQLite 获取书名和展厅编号，再从 TSV 获取馆名。结果为图册 4、东馆 |
| `book_title` | `{"id":"005"}` | 复用同一 SQLite 读取能力，只返回图册 5 |
| `review_list` | `{"items":"b\na\nb"}` | 去重排序后统计行数与 UTF-8 字节数，得到 2 行、4 字节 |
| `part_codes` | `{"text":"Kit-2\nA\nkit-2"}` | Vim 将文本转小写、排序、去重，返回 `a\nkit-2` |
| `rank_scores` | `{"records":"A\t11\nB\t2"}` | 提取第二列，按数值升序输出 `2\n11\n` |
| `simplify_chinese` | `{"text":"資料庫"}` | 返回“资料库”。不做地区用语替换，歧义字词需要核对 |

[示例程序](../../examples/workbench/demo.mjs)将三条样例交给每项任务。通过统一入口在同一客户端内交替调用六项任务，用[独立输入与预期](../../examples/workbench/cases.mjs)核对结果，再复验生成时的 18 条任务样例。书籍、馆名和编号为合成数据，支持编号 001 至 013。其他四项任务可以处理符合输入约束的新文本。

## 一个入口或逐项接入

每个任务子目录都有自己的流程、工具清单、`mcp.json` 和 `report.json`。包的根目录默认另有三个文件。为具有相同样例的多个任务显式设置 [`--agree-as`](quotes.md) 还会生成 `agreement.json`。

| 根目录文件 | 用途 |
| --- | --- |
| `gateway.json` | 一项 `mcpServers.any2mcp` 配置，列出全部公开任务。每个调用启动独立的限权工作进程，最多 4 项不同任务同时执行，同项重入会返回 `BATCH_BUSY` |
| `mcp.json` | 每项任务分别一个服务，适合只选其中几项或需要减少重复启动开销的场合 |
| `report.json` | 每项任务的指纹、流程、复验计数和整包摘要。`dependencies` 按能力指纹标明使用该版本的任务 |

接入上述演示时，这些文件位于 `.any2mcp/workbench/bundle/` 下。核对路径、授权、任务和程序来源后，在兼容客户端选用一种配置。保留本机绝对路径。用户设置不会被自动修改。请将审阅过的摘要单独保存，摘要可以发现内容变化，无法证明来源身份。

统一入口通过 `serve-batch` 从当前运行时、明确给出的任务名和固定子目录读取清单。它从各项任务的有序步骤、字段映射、角色分工和被授权能力重新计算版本。它不执行输出目录里保存的启动命令，不要求提供训练样例，不通过列举工具运行示范。执行时只把当前任务所需的授权传给工作进程，重新核对该任务的版本和公开结构。任务之间不能通过客户端请求直接调用内部工具。

## 仅用三个命令行程序复现

以下命令需要 `cut`、`sort` 和 `wc`。若前面已经安装依赖，直接运行即可。使用自有目录时，请审核所有工具声明与本机可执行程序。

```sh
npm run build
node dist/cli.js learn-packs --tools .any2mcp/commands
node dist/cli.js generate examples/generate/scores.json examples/generate/review.json \
  --tools .any2mcp/commands --allow-pack cut --allow-pack sort --allow-pack wc \
  --confirm-samples --out .any2mcp/two
```

把已审阅的生成输出顶层 `pin` 值保存在可信的位置，后续操作按提示输入该值。早期版本只有各任务自己的摘要时，可以用 `node dist/cli.js batch-pin "rank_scores=$FIRST" "review_list=$SECOND"` 从分别保存的可信版本重建整包摘要。排序不影响整包摘要，增删任务、重名或错误版本均会被拒绝。

```sh
printf 'PIN > '
read -r PIN
node dist/cli.js refresh examples/generate/scores.json examples/generate/review.json \
  --bundle .any2mcp/two --pin "$PIN" --confirm-samples \
  --allow-pack cut --allow-pack sort --allow-pack wc
```

如果输入和服务保持不变，结果为 `healthy`。若有变化，`drift` 以非零状态退出。`impact` 说明同一版本被哪些任务和输出使用，`interrupted` 列出实际中断，`mismatched` 标注哪些任务的业务结果不符。可能受影响的字段是沿依赖关系追溯的范围，不能单独证明故障根因。业务结果错误不会触发自动改写。

## 数据、接口和版本如何更新

运行 `npm run portfolio`。[三个任务](../../examples/portfolio.mjs)使用本机 JSON Server 和受控 CSV 快照。

1. `get_stock` 与 `dispatch_bin` 使用相同的库存查询示范。相同声明在同一批生成过程中只学习一次。每个使用者都自行核对字段传递限制，结果缓存不会跨任务流转。
2. 库存接口调整返回字段位置。`refresh` 用原流程复验，指出查询中断及依赖它的下游输出。提供 `--out 新目录` 和 `--confirm-read` 后，共用的查询只重学一次。任务 `find_carrier` 的摘要保持不变。若同一清单有互相冲突的示范，停止并要求审阅。
3. 显式批准新运输表。旧文件与新文件都必须在本次 `--allow-dataset` 列表里。通过 `--replace-dataset 旧摘要=新摘要` 指定对应的 `sourceDigest`，可重复传入。若没有单独记录，可对已审阅的文件执行 `shasum -a 256 文件`。两份快照格式、规范化列名顺序、按键方式与输出列映射必须一致。更新与自动重学分开进行，旧版与候选都必须通过原有样例。只有 `dispatch_bin` 和 `find_carrier` 的路由字段依赖运输表。新配置只保留新表授权。
4. 恢复历史接口后，从保留的旧目录使用旧摘要、原授权和 `--restore --out 新目录`，重新生成已经通过验证的旧版。配置指向新路径，整包摘要与原始版本相同。恢复只对工具包生效，外部应用和用户数据不会被回滚。

每次发布前，全部公开任务还需要通过独立 stdio 进程复验。任一任务失败都会丢弃暂存版本。原目录与现有客户端保持不变。数据轮换没有历史快照、列结构改变或原业务样例预期已经变化时，需要重新审阅并生成项目。所有检查仅能覆盖提供的样例。参见[升级机制](../maintenance/refresh.md)和[多任务回归](../../test/portfolio.test.mjs)。
