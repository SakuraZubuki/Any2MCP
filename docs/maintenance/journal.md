# 让同一次写入在重试时可识别

当 MCP 客户端断开连接，目标应用可能已经保存了数据。为此，服务支持在执行网页写入之前记录请求，成功时记录已观察到回显。多个进程使用同一个本地目录和同一个请求编号时，共用这份记录。该功能默认关闭，原有工具签名保持兼容。

## 运行一次含重试的工作流

```sh
npm run build
node examples/library.mjs
```

[演示程序](../../examples/library.mjs)用真实浏览器学习[图书表格](../web/table.md)和笔记表单，通过 MCP 校验一组已知数据，再依据[编排请求](../../examples/suggestions/book.json)完成工作流。客户端输入图书编号和 `requestId`。流程读取书名后调用笔记保存。每次调用都会重启 MCP 服务。

| 调用 | 请求编号 | 返回的 delivery | 在应用中新建 |
| --- | --- | --- | --- |
| 保存 BK-013 | A | `submitted` | 沿河散步 |
| 重试 BK-013 | A | `prior_confirmation` | 无 |
| 保存 BK-051 | B | `submitted` | 城市里的种子 |

A 和 B 在演示中使用不同的随机 UUID。脚本最后独立读回全部笔记。临时运行目录和日志随实验结束清理。

## 亲自示范一次

在第一个终端运行 `node examples/lab.mjs` 并保持它开启。它会生成包含实际端口和目录的命令。在仓库根目录打开第二个终端，按需使用这些命令。

1. 执行 `import`，从 [OpenAPI 示例](../../examples/titles.openapi.json) 读取 `make_title` 的参数和响应契约。
2. 执行 `teach`。看到终端的 Ready 后，在 Chrome 窗口输入测试标题，点击一次 **Save note**。示范会实际新增一条测试记录。工具名取自表单名称，确认字段取自提交后唯一与输出匹配的输入。可用 `--name` 和 `--match` 显式指定。
3. 执行 `inspect` 审查两份 JSON 声明。检查目标、字段、来源、结果条件和已知限制。示范输入不会写到声明中。
4. 执行 `pipe`。它先调用 `make_title`，将返回的 `title` 传入 `save_note`。打开第一个终端打印的笔记地址即可看见记录。
5. 用 `config` 输出带绝对路径的 `mcpServers` 配置。支持该格式的客户端可以使用这个条目。其他客户端可使用同样的 `command`、`args` 和可选的 `env`。客户端会自行启动 `serve`，直接运行 `serve` 会等待标准输入。

实验数据保存在内存中。停止实验后数据消失，下次启动可能会换端口，需要生成相应配置。工具清单保留在本地的 `.any2mcp/`，同名文件不会被覆盖。

## 在自己的测试应用中使用

在[笔记实验](#亲自示范一次)中，先按提示完成学习。将打印的目录和笔记应用来源分别设为 `TOOLS` 和 `NOTES`。以下命令会实际提交一条测试笔记。确实要保存一条新笔记时才生成新的请求编号。

```sh
JOURNAL=.any2mcp/requests
ID=$(node -e 'console.log(require("node:crypto").randomUUID())')
PAYLOAD=$(node -e 'console.log(JSON.stringify({requestId:process.argv[1],title:"星图"}))' "$ID")
node dist/cli.js call save_note "$PAYLOAD" --tools "$TOOLS" \
  --allow-origin "$NOTES" --allow-write save_note --write-journal "$JOURNAL"
node dist/cli.js receipt "$ID" --write-journal "$JOURNAL"
```

收到 `submitted` 代表这次调用观察到与预期一致的页面反馈。如果重复上面的 `call` 命令，必须沿用同一个 `ID` 和相同参数，已确认请求会收到 `prior_confirmation`。这个结果来自之前那次调用，不能用来判断目前的数据是否仍存在。

`config`、`serve`、`suggest`、`list` 和 `run` 也接受 `--write-journal`。启用后，网页写入的输入多一个必填的 `requestId` 字符串，长度为 16 到 128，不可包含首尾空白或控制字符。输出多一个 `delivery` 字段。已经使用同名业务字段的写入工具无法启用这个选项。`pipe` 仅适合单个目标参数。有多个参数时请重新生成或调整工作流，为最终写入传入 `input.requestId`，并在工作流输出中保留 `delivery`。同一份工作流在生成、检查和运行时需要相同的日志选项。

## 如何处理异常

| receipt 状态 | 意义与下一步 |
| --- | --- |
| `absent` | 在所选目录未找到记录。先确认目录、请求编号和客户端启动配置，不能据此断定目标从未执行 |
| `unresolved` | 正在执行、进程中断或确认丢失。服务拒绝重复写入，先独立核对目标应用 |
| `confirmed` | 本地已有页面确认。相同请求直接返回历史结果 |
| `stopped` | 首次调用在提交前被拒绝。检查原因并确认业务状态后，再决定是否使用新编号 |

同一目录里的编号跨工具共享。编号已被占用后，参数或工具指纹不同会收到 `REQUEST_CONFLICT`。损坏的记录或不可用的目录会阻止调用。流程对末步写入失败统一报告 `OUTCOME_UNKNOWN`，请用 `receipt` 进一步核对。

## 适用边界

- 日志仅保护启用了该选项的网页写入。学习示范仍是实际操作。重试组合工具时，上游读取仍会再次运行，读取值变化可能触发冲突。
- 目录中仅保存请求编号的摘要、绑定工具版本和参数的摘要及状态文件。摘要不是加密。将目录保存在用户独占的本机文件系统上，避免使用同步盘。命令行历史、输入文件仍可能包含业务值。
- 编号不会自动过期。删除或替换目录、换编号、改用未启用日志的服务，都会失去这次重复保护。发布新工具版本时应保留原有日志目录，不要将它当作工具清单的一部分。
- 本地记录与应用数据库不共享事务。主机故障、磁盘损坏、服务端重复执行及其他写入路径超出保证范围。涉及重要数据时需要应用本身提供幂等接口和独立读回。
- [回归用例](../../test/journal.test.mjs)覆盖并发 MCP 进程、重启、相同编号不同参数、版本变化、缺失标记、确认丢失和组合工具重试。
