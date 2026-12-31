# 从三屏印刷估价器学出工单报价

输入工单号 `P-104`，只读 MCP 工具 `job_quote` 返回 `{"cents":"984"}`。它先查 [CSV 工单表](../../examples/wizard/jobs.csv)，再操作[本机估价页面](../../examples/wizard/print.html)。页面按纸张、页数、份数分三屏收集信息，第二屏确认后约 40 毫秒才显示下一屏。第三屏可以选单面或双面，结果页同时显示用纸量和总价。示例要学会双面总价。

## 一次运行

在仓库根目录准备好项目依赖和 Chrome，选择一个尚不存在的输出目录。

```sh
npm ci --ignore-scripts
npm run wizard -- --out .any2mcp/print-test
```

已构建时可直接执行 `node examples/wizard/demo.mjs --out .any2mcp/print-test2`。验证安装包时，保留仓库依赖，在另一个已安装 `node_modules/any2mcp` 的测试目录执行如下命令。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/wizard/demo.mjs" --installed --out ./print-installed
```

[脚本](../../examples/wizard/demo.mjs)只启动自己的临时 `127.0.0.1` 页面，使用合成工单和整数分计算报价。页面无需登录，所有按钮只在本页切屏或计算。学习会尝试多条操作路径，包含最终未被选中的按钮。请仅对已审阅、无副作用的自有本机测试页使用 `--confirm-wizard`。示例不会发送印刷任务。

## 第一次学习，选择屏幕、按钮和输出

[网页示范](../../examples/wizard/lesson.json)只给出输入和预期总价。角色相近的页数和份数可互换，末屏有两个按钮，每个结果页又有两个候选数字，共八种组合。第一条恰好是三页三份，无法区分页数和份数。第二条改成八页两份，选出唯一顺序。

| 阶段     | 纸张   | 每份页数 | 份数 | 预期总价（分） | 剩余候选数 |
| -------- | ------ | -------: | ---: | -------------: | ---------: |
| 训练     | 普通纸 |        3 |    3 |            171 |          2 |
| 训练     | 哑粉纸 |        8 |    2 |            162 |          1 |
| 训练     | 厚纸   |       11 |    4 |            468 |          1 |
| 独立复验 | 哑粉纸 |        9 |    5 |            450 |   已选路线 |

`learned.json` 应记录 `survivors: [2, 1, 1]`。每屏的控件从零编号，顺序为 `paper`、`pages`、`copies`，按钮依次为 0、0、1，输出位置为 1。三组训练需要唯一选出路线，独立复验只检查该路线。单独学习后，计算器工具 `duplex_price` 仍要显式授予页面来源才能调用。

若要逐步查看这一阶段，可在第一个终端启动样例页面，并在第二个终端从仓库根目录运行后两条命令。请确认第一个终端打印了预期的本机地址。

```sh
node examples/wizard/app.mjs 43179
```

```sh
node dist/cli.js learn-wizard http://127.0.0.1:43179/print \
  --confirm-wizard --name duplex_price --examples examples/wizard/lesson.json \
  --tools .any2mcp/print-tools
node dist/cli.js call duplex_price '{"paper":"Heavy","pages":"15","copies":"2"}' \
  --allow-origin http://127.0.0.1:43179 --only duplex_price --tools .any2mcp/print-tools
```

预期返回 `{"result":"282"}`。两份各需 8 张厚纸，每张 12 分，每份装订 45 分。手动操作完按 Ctrl+C 关闭样例页面。

## 第二次学习，把工单列交给估价器

自动脚本用 `learn-dataset` 按 `job` 建立只读查询，再把两个已学习的工具作为目录来源交给 `generate`。[组合项目](../../examples/wizard/project.json)明确限制可传递的字段。工单号只给 CSV 查询，纸张来自第一列返回值，两个数字参数均允许使用第二或第三列返回值。两条工单和总价示例用来确定数字列的用途，第三条独立复验。

从 `generated.json` 可检查实际选中的顺序。CSV 返回的第二个字段 `orders.value_2` 是份数，第三个字段 `orders.value_3` 是每份页数。发布配置只授权该 CSV、页面来源和两个内部工具，MCP 客户端只看到 `job_quote`，输入只接受字符串字段 `job`。

| 独立工单 | 双面计价过程                                         | 实际测试点                      |
| -------- | ---------------------------------------------------- | ------------------------------- |
| P-104    | 每份 25 页用 13 张普通纸，8 × (13 × 6 + 45) = 984 分 | 新输入                          |
| P-105    | 每份 11 页用 6 张哑粉纸，7 × (6 × 9 + 45) = 693 分   | 重启页面及 stdio 服务后的新输入 |

## 查看拒绝证据和重启

`checks.json` 汇总实测结果。缺少页面授权、未知工单、多余输入和直接调用隐藏工具均须在读取网页前失败。脚本还会临时将内存页面的装订费由每份 45 分改为 55 分。此时仍在运行的 MCP 服务必须拒绝原工单，不能返回旧价或新价。恢复页面后脚本重启页面服务和 MCP 进程并执行 `refresh`，预期 `refresh.json` 中的状态为 `healthy`。页面服务统计到的请求仅应包含不带身份信息的 `GET /print`。

自动验收结束会关闭页面。若要复用发布结果，保留原目录和运行环境，在仓库根目录用原端口重启页面。

```sh
port=$(node -p "require('./.any2mcp/print-test/checks.json').port")
node examples/wizard/app.mjs "$port"
```

将 `.any2mcp/print-test/bundle/mcp.json` 加载到本机 stdio 客户端，调用 `job_quote` 并传入 `{"job":"P-105"}`。原端口已被占用或页面文件发生变化时，先排查原因，必要时在新目录重新学习并验证。
