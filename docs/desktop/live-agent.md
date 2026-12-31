# 让本机语言模型操作 Live MCP 应用

给 `live-agent` 一句话，例如“在待办列表中新建「检查文档」和「整理截图」，只勾选完成「检查文档」，最后查看全部任务。”模型从本次 MCP 服务列出的工具中选择下一步，读取应用返回的真实状态，再决定是否继续。可以用最终截图检查两条任务是否都存在、是否只有第一条被勾选。

客户端没有内置这段任务的动作顺序。[原生窗口工具](desktop-live.md)、网页工具和 VS Code 工具都走[同一个决策循环](../../src/live/agent.ts)。当前可执行范围由先前生成的 Live 服务、版本指纹和本次授权决定。

## 1. 启动本机模型

准备一个已审阅的本机 GGUF 模型和支持结构化输出的 `llama-server`。以下命令假定当前目录已有 `Qwen3-4B-Q4_K_M.gguf`，端口 18742 空闲。

```sh
llama-server --model ./Qwen3-4B-Q4_K_M.gguf \
  --alias local-operator --host 127.0.0.1 --port 18742 \
  --reasoning off --parallel 1 -c 16384
```

保持服务运行。模型别名需要与下文的 `--model` 一致。接口和启动参数可查阅 [llama.cpp 服务端说明](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)。客户端使用 `/v1/chat/completions`、`response_format.json_schema` 和 `chat_template_kwargs.enable_thinking=false`。

## 2. 选择应用并检查工具

已有 Live 目录时，可直接查看其中的 `report.json` 并跳到下一步。首次运行请在仓库根目录安装项目依赖并构建。下面以本机 Chrome 和项目的 TodoMVC 缓存为例。缓存缺失时，[网页基准脚本](../../examples/todomvc.mjs)会下载指定的公开示例文件并校验摘要，请仅在允许访问该站点时执行。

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

在第二个终端从仓库根目录运行。已有其他服务时，替换 `bundle`、目标和输出目录。镜像内的桌面服务还要加上生成时的 `--linux-image "$IMG"`。请使用已审核的版本指纹。示例从刚检查过的本地报告中读取指纹。

```sh
bundle=.any2mcp/todo-live
pin=$(node -p "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8')).pin" "$bundle/report.json")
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
| `session.json` | `goal` 是原始请求，`steps` 记录工具调用、输入和观察，`answer` 是模型答复或[两步传值](desktop-live.md#跨窗口原样传值)的最终原文，`final` 是命令结束前另行读取的应用状态。 |
| `page.png`     | 网页会话的最后一张截图。与 `final` 核对任务标题、勾选状态和筛选视图。                                                              |
| `result.txt`   | VS Code 会话读回的最终文档。网页会话没有这个文件。                                                                                 |

对于 `live-explore`，客户端会先读取每个页面，把初始观察记入 `initial`。模型每轮只能选当前可用的动作，完整清单仍可通过 MCP 客户端查看。客户端会将同一按钮的重复描述压缩后发送给模型。每步的原始回读保留在记录中。如果填写后有唯一可用的提交动作，而模型提前给出答复，客户端会提示它按原始请求检查一次。复核没有自动提交权限。模型可以保留未提交状态，记录中会出现 `pendingForms`。需要从权限上阻止提交时，在生成服务时只授权所需的录入工具。

## 4. 让模型在两个网页之间传值

以下示例只需要本机 Chrome、已构建的 CLI 和第 1 节的模型，无需下载 TodoMVC。创建两个合成网页，分别代表发货单和收货单。先从发货单生成只读服务，再为收货单生成可填写的服务。页面文件要保留到运行结束。

```sh
work=$(mktemp -d)
printf '%s\n' '<!doctype html><title>Shipping</title><h1>Shipping</h1><label>Parcel<input type="text" value="PK-7426"></label>' > "$work/from.html"
printf '%s\n' '<!doctype html><title>Receiving</title><h1>Receiving</h1><label>Parcel<input type="text"></label>' > "$work/to.html"
node dist/cli.js live-explore "$work/from.html" --confirm-open --visible --out "$work/from"
node dist/cli.js live-explore "$work/to.html" --confirm-open --confirm-edit --visible --out "$work/to"
```

核对两份报告中的动作与指纹。第一份只应包含 `web_read`，第二份还应包含 `web_set_parcel`。只有允许模型将两边数据放进同一段对话时，才使用 `--confirm-share`。

```sh
pin=$(node -p "require(process.argv[1]).pin" "$work/from/report.json")
other=$(node -p "require(process.argv[1]).pin" "$work/to/report.json")
node dist/cli.js live-agent "$work/from" --pin "$pin" \
  --with "$work/to" --with-pin "$other" --confirm-share \
  --confirm-open --confirm-edit --endpoint http://127.0.0.1:18742 --model local-operator \
  --goal '读取第一个窗口发货单的 Parcel 值，原样填入第二个窗口收货单的 Parcel 字段，最后核对两边。' \
  --trace --out "$work/run"
```

两份目录的指纹和权限在打开窗口前分别检查。重复目录、指向同一目录的链接、指纹相同的副本都会被拒绝。两个独立的 MCP 服务各自维持会话状态，本次允许编辑收货单不会给发货单增加写权限。

第一个窗口对应位置参数，第二个对应 `--with`。当目录中有任意重名工具时，模型看到的整份工具清单和控件提示都加上窗口前缀。这里可调用 `first_web_read`、`second_web_read` 和 `second_web_set_parcel`。工具名完全不重叠的组合（例如 VS Code 和网页）保留原名。工具描述中也标明窗口次序。

核对 `$work/run/session.json` 中的 `steps`，确认第二站填入的值来自第一站的观察。`final` 和 `other` 分别由两个原始客户端独立读回，控件提示保留各自服务内的原名。检查 `page.png` 和 `other-page.png`，两边都应显示 `PK-7426`。两个编辑器的结果文件分别为 `result.txt` 和 `other-result.txt`。原生窗口回读保存在 `desktop.json`，第二个同类窗口使用 `other-desktop.json`。混合运行时每种应用各有一份对应文件。

## 5. 同名行操作

对于[按行名操作的工具](../web/collections.md)，MCP 输入要求 `row` 字符串。客户端用该窗口最新观察里的行标题为本轮模型决策生成可选值。工具名、窗口、禁用状态和行名一起复核。即使模型返回旧值或另一窗口的名称，也不能直接派发。

在只有一个可观察网页时，如果模型完成过编辑，用户提到了某个可用行标题，同一动作至少有两个目标，而且尚未调用任何行工具，提前作答时会让模型单独复核一次。它只可选择当前获准的行操作或回答，照常消耗工具调用预算。这项检查不能保证模型完全理解意图，仍应限定可写范围并核对实际记录。

## 调用边界与故障处理

- [模型连接](../../src/live/agent-model.ts)只接受 `http://127.0.0.1:端口`，端口范围 1 至 65535。地址不含凭证、接口路径、查询参数或片段。客户端不发送凭证，也不跟随重定向。仅使用自己启动、可核实的本机服务。
- 本机模型会收到目标、工具描述、参数和应用返回的数据。会话文件、终端输出和截图也可能含实际文本。请使用允许交给该服务处理的材料，并妥善保存输出目录。模型的独立推理字段和前置思考标签不会加入动作记录。
- [llama.cpp 的 JSON Schema 支持](https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md)覆盖一部分约束。客户端从 MCP 清单生成候选动作格式，并在调用前用原工具参数模式再次校验。它不会执行模型返回的命令行、脚本或动态地址。
- 模型决定格式有误、工具名不存在或参数越界时，整个会话最多再问模型两次。若实际 MCP 调用失败或确认丢失，会话停止，已经派发的操作不会自动重试。遇到 `LIVE_AGENT_TOOL_FAILED` 时先检查会话状态和已打印的动作。
- `--max-steps` 默认 12，允许 1 至 32 次模型发起的工具调用。达到上限后只接受最终答复。当所有服务只有读取工具且客户端已取得完整初始观察时，模型可直接作答。仍需操作却没有调用工具时会提示复核，继续空答会报 `LIVE_AGENT_NO_CALLS`。若模型操作完一个窗口就想结束，另一可编辑窗口还没有操作，客户端至多提醒一次，请模型结合原始要求判断。是否继续由模型决定。即使模型给出了答复，也应独立检查最终结果。

## 本地回归

构建后运行 `node --test test/live-agent.test.mjs`。[测试](../../test/live-agent.test.mjs)使用可控的仿真模型与真实 MCP SDK 客户端和服务端，涵盖跨步传递随机标识、参数纠错、调用预算、响应过大、禁止重定向和丢确认时停止。它验证通信及执行行为，模型理解具体目标的能力仍需用实际应用和模型复验。

`node --test test/live-combine.test.mjs` 还需要本机浏览器。[双窗口测试](../../test/live-combine.test.mjs)用两个独立的本机 HTTP 站点核对任务传递、勾选隔离、重启和权限拒绝。另一个用例以仿真模型连接两个实际生成的网页 MCP 服务，从浏览器读回随机编号，按观察到的工具名填写另一页，再核对两份终态与截图。
