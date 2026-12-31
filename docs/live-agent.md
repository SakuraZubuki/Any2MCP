# 让本机语言模型操作 Live MCP 应用

给 `live-agent` 一句话，例如“在待办列表中新建「检查文档」和「整理截图」，只勾选完成「检查文档」，最后查看全部任务。”模型从本次 MCP 服务列出的工具中选择下一步，读取应用返回的真实状态，再决定是否继续。可以用最终截图检查两条任务是否都存在、是否只有第一条被勾选。

客户端没有内置这段任务的动作顺序。网页工具和 VS Code 工具都走[同一个决策循环](../src/live/agent.ts)。当前可执行范围由先前生成的 Live 服务、版本指纹和本次授权决定。

## 1. 启动本机模型

准备一个已审阅的本机 GGUF 模型和支持结构化输出的 `llama-server`。以下命令假定当前目录已有 `Qwen3-4B-Q4_K_M.gguf`，端口 18742 空闲。

```sh
llama-server --model ./Qwen3-4B-Q4_K_M.gguf \
  --alias local-operator --host 127.0.0.1 --port 18742 \
  --reasoning off --parallel 1 -c 16384
```

保持服务运行。模型别名需要与下文的 `--model` 一致。接口和启动参数可查阅 [llama.cpp 服务端说明](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)。客户端使用 `/v1/chat/completions`、`response_format.json_schema` 和 `chat_template_kwargs.enable_thinking=false`。

## 2. 选择应用并检查工具

已有 Live 目录时，可直接查看其中的 `report.json` 并跳到下一步。首次运行请在仓库根目录安装项目依赖并构建。下面以本机 Chrome 和项目的 TodoMVC 缓存为例。缓存缺失时，[网页基准脚本](../examples/todomvc.mjs)会下载指定的公开示例文件并校验摘要，请仅在允许访问该站点时执行。

```sh
npm ci --ignore-scripts
npm run benchmark:web
node dist/cli.js live-web .any2mcp/todomvc/index.html \
  --asset index.css --asset base.css \
  --asset js/director.js --asset js/bundle.js \
  --confirm-open --confirm-edit --visible --out .any2mcp/todo-live
```

使用新的输出目录。检查命令列出的 `actions` 和应用信息，确认它们符合预期。可以在创建服务时重复使用 `--only <动作名>` 缩小可用工具集。保留创建时的文件，服务启动会检查应用身份。

## 3. 给出目标并观察运行

在第二个终端从仓库根目录运行。已有其他 Live 目录时，替换 `bundle` 和目标内容。请使用已审核的版本指纹。示例从刚检查过的本地报告中读取指纹。

```sh
bundle=.any2mcp/todo-live
pin=$(node -p "require('./$bundle/report.json').pin")
node dist/cli.js live-agent "$bundle" \
  --pin "$pin" --confirm-open --confirm-edit \
  --goal '在待办列表中新建「检查文档」和「整理截图」，只勾选完成「检查文档」，最后查看全部任务。' \
  --endpoint http://127.0.0.1:18742 --model local-operator \
  --max-steps 12 --trace --out .any2mcp/todo-run
```

`--confirm-open` 允许启动获准的应用会话。包含编辑工具的服务还需要 `--confirm-edit`，编辑只作用于本次隔离会话。只读服务可省略编辑授权。`--trace` 在标准错误流中输出动作及返回值，能看到哪一步调用了哪个实际工具。模型可以选择不同顺序，完成情况请以应用读回为准。

成功后检查新目录中的文件。

| 文件           | 要核对的内容                                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `session.json` | `goal` 是原始请求，`steps` 记录模型发起的工具调用、输入和观察，`answer` 是模型给出的答复，`final` 是命令结束前另行读取的应用状态。 |
| `page.png`     | 网页会话的最后一张截图。与 `final` 核对任务标题、勾选状态和筛选视图。                                                              |
| `result.txt`   | VS Code 会话读回的最终文档。网页会话没有这个文件。                                                                                 |

## 调用边界与故障处理

- [模型连接](../src/live/agent-model.ts)只接受 `http://127.0.0.1:端口`，端口范围 1 至 65535。地址不含凭证、接口路径、查询参数或片段。客户端不发送凭证，也不跟随重定向。仅使用自己启动、可核实的本机服务。
- 本机模型会收到目标、工具描述、参数和应用返回的数据。会话文件、终端输出和截图也可能含实际文本。请使用允许交给该服务处理的材料，并妥善保存输出目录。模型的独立推理字段和前置思考标签不会加入动作记录。
- [llama.cpp 的 JSON Schema 支持](https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md)覆盖一部分约束。客户端从 MCP 清单生成候选动作格式，并在调用前用原工具参数模式再次校验。它不会执行模型返回的命令行、脚本或动态地址。
- 模型决定格式有误、工具名不存在或参数越界时，整个会话最多再问模型两次。若实际 MCP 调用失败或确认丢失，会话停止，已经派发的操作不会自动重试。遇到 `LIVE_AGENT_TOOL_FAILED` 时先检查会话状态和已打印的动作。
- `--max-steps` 默认 12，允许 1 至 32 次模型发起的工具调用。达到上限后只接受最终答复。若模型一次工具也没有调用，CLI 会报 `LIVE_AGENT_NO_CALLS`。即使模型给出了答复，也应独立检查最终结果。

## 本地回归

构建后运行 `node --test test/live-agent.test.mjs`。[测试](../test/live-agent.test.mjs)使用可控的仿真模型与真实 MCP SDK 客户端和服务端，涵盖跨步传递随机标识、参数纠错、调用预算、响应过大、禁止重定向和丢确认时停止。它验证通信及执行行为，模型理解具体目标的能力仍需用实际应用和模型复验。
