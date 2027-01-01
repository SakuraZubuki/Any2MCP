# 让 AI 自主使用软件

[从原生软件的窗口生成服务](desktop-live.md) · [从未知网页的控件生成服务](../web/explore.md) · [真实网页演示](../web/explore-sources.md) · [本机模型与多窗口操作](live-agent.md)

给模型一句话。

> 读取 VS Code 里的清单，每一行对应一项待办。把它们按原顺序添加到网页中，只勾选第二项，告诉我还有几项未完成。

目标里没有任何任务名称。AI 连接两个独立的 stdio MCP 服务，读取它们各自的工具列表，自己选择操作和参数。程序把结果交还给模型。每次操作都留在同一个编辑器窗口或浏览器页面里，直到连接结束。模型给出答复后，客户端另行读取应用状态并保存证据。

## 先接入已有 AI 客户端

可以只使用生成器。安装依赖并运行 `npm run build`。准备允许交给 AI 的纯文本文件，或审核一份本机待办应用，然后任选入口。

```sh
node dist/cli.js live-code ./notes.txt --confirm-open --confirm-edit --out .any2mcp/code-session
node dist/cli.js live-web http://127.0.0.1:8787/ --confirm-open --confirm-edit --visible --out .any2mcp/board
```

将输出目录中 `mcp.json` 的 `mcpServers` 条目加入支持 stdio 的客户端。两个服务的名称分别是 `any2mcp_code` 和 `any2mcp_web`。需要协作时，核对两个来源是否允许共享内容，再把两项配置交给同一客户端。第三方客户端无需安装本项目演示用的模型。不要将含本机路径的配置直接分享给别人。

- [编辑器](live-code.md) 使用 macOS 标准安装的 VS Code，在隔离实例里打开一份未保存的纯文本副本。生成时检查本机存在的编辑命令，逐个试用并核对结果。默认可读，加 `--confirm-edit` 后才能让模型编辑副本。可按需选行、改写、排序、去重、转换大小写和撤销。
- [网页](../web/live-web.md) 支持结构符合要求的本机空白清单应用。生成器先把页面与已声明资源绑定到内存副本，在隔离页面试用输入、添加、逐行勾选和筛选，再开干净页面交给客户端。它在 TodoMVC 和文案、顺序、控件不同的页面上经过验证。可传本机 URL，或 `live-web ./index.html --asset app.js --asset style.css`。
- 两个命令都要求 `--confirm-open`。生成阶段会在隔离副本试用控件，`--confirm-edit` 只控制发布给客户端的可修改工具。可重复传入 `--only 操作名` 进一步缩减可调用范围，保留读取状态的工具。服务在实际 MCP 客户端完成列举与回读后才发布。
- 服务目录由 `live.json`、`report.json`、`mcp.json` 组成。分别包含动作描述与证据、授权范围和审核摘要、标准启动参数。应用版本、内容或动作证据不符时停止。复核后重新生成。复用的是服务配置，每次新连接都会打开全新的临时会话。选择[保留本机应用数据](../web/persistence.md)后，可在新会话恢复该服务的数据。

## 我想在本机直接跑通

本次完整复验使用 macOS、Node.js 20.20.2、稳定版 VS Code、Chrome、llama.cpp 的 llama-server 和 [Qwen3-4B 官方量化模型](https://huggingface.co/Qwen/Qwen3-4B-GGUF)。只试网页可以省略 VS Code，单独试编辑器可以省略 Chrome 和网页资源。

```sh
npm ci --ignore-scripts
npm run benchmark:web
```

第二条命令首次运行会下载并核对 [TodoMVC](https://demo.playwright.dev/todomvc/) 的 HTML、JS 与 CSS，文件仅缓存在 `.any2mcp/todomvc`。检查本机开发依赖和软件后，可以选择以下两种模型启动方式。

**使用已有模型服务**　按[本机模型说明](live-agent.md)启动兼容的 llama-server，再执行下列命令。默认模型别名是 `local-operator`，可用 `--model` 更改。

```sh
npm run live -- --endpoint http://127.0.0.1:18742 --out .any2mcp/first --visible
```

**使用固定的本机模型**　需要 PATH 中有 `llama-server`。将[指定版本的 GGUF](https://huggingface.co/Qwen/Qwen3-4B-GGUF/tree/bc640142c66e1fdd12af0bd68f40445458f3869b) 放到 `.any2mcp/models/Qwen3-4B-Q4_K_M.gguf`。约 2.50 GB，SHA-256 为 `7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5`。启动器在本机核对摘要、临时启动模型并在任务结束后关闭。模型和网页资源都不随仓库分发。

```sh
npm run live:local -- --out .any2mcp/first-local --visible
```

两种方式均可添加以下参数。每次使用全新输出目录。

| 模式 | 可用软件 | 默认任务 |
| --- | --- | --- |
| `--mode transfer` | VS Code 只读，网页可修改 | 从文档获得待办项，勾选第二项 |
| `--mode edit` | VS Code 可编辑副本 | 保留首尾，整理中间行 |
| `--mode web` | TodoMVC | 新增两项，只完成一项 |
| `--mode all` | 以上三组 | 分别验证三项任务的实际结果 |

在前三种模式中，可以用 `--goal '你的新目标'` 替换示例任务。对于含编辑器的模式，还可配合 `--file ./notes.txt` 传入新的文本。自定义任务不会套用内置示例的验收答案。

```sh
npm run live:local -- --mode transfer --file ./notes.txt --visible \
  --goal '先读取 VS Code 里的清单。把每行逐条录入网页，勾选第一项和最后一项。' \
  --out .any2mcp/my-session
```

## 复用两个已经生成的服务

一次生成后，可反复下达新目标，无需每次重新教学。`live-agent` 只使用内置服务启动代码和经过摘要校验的描述，不会从配置中执行任意外部命令。下面使用 `first` 中的两个服务，模型服务须已启动。

```sh
node dist/cli.js live-agent .any2mcp/first/board --pin BOARD_PIN \
  --with .any2mcp/first/list --with-pin LIST_PIN --confirm-share \
  --confirm-open --confirm-edit --endpoint http://127.0.0.1:18742 \
  --model local-operator --trace --goal '读取 VS Code 中的第一行，只把这一行加入网页。' \
  --out .any2mcp/new-request
```

把两个摘要替换为各自 `report.json` 里审核过的 `pin`。模型能看到所连接服务的返回值，`--confirm-share` 明确允许在两款应用间使用这些值。即使网页有编辑权限，只读的 VS Code 服务仍然只有读取工具。

## 看真实结果

`session.json` 的 `steps` 记录模型实际选的工具、参数和软件观察。`final` 是主服务最后一次独立读取，`other` 是第二个服务的独立读取。`page.png` 来自同一个网页会话，`result.txt` 来自 VS Code 回读。使用演示命令时这些文件按任务名放入子目录。客户端断开后应用副本关闭，不写回原文档或真实网站。

动作执行失败时不会盲目重试。模型可能误解要求、提前结束或报错数量，应核对实际结果。这里只支持经过测试的应用类型，无法打开任意桌面窗口、操作登录账户或接收任意网页脚本。请只使用经授权、可交给本机模型的非敏感材料。
