# 让 AI 在同一个 VS Code 窗口中连续操作

`live-code` 为本机 VS Code 生成 MCP 配置。连接期间，AI 可以查看文档、选择几行、调用编辑命令，再根据编辑器返回的全文决定下一步。无需预先给出输入输出示范或指定操作顺序。所有变更都留在一个未保存的临时纯文本文档中，原文件保持不变。

需要 macOS 图形会话和安装在 `/Applications/Visual Studio Code.app` 的可信稳定版 VS Code。生成配置和启动服务时都会看到独立的测试窗口，文字可能出现在屏幕和客户端会话中。请仅使用已授权、非敏感的资料，避免手动操作测试窗口。

## 把一份名单交给 AI

在已安装依赖的项目目录执行。示例使用全新工作目录，首次生成会打开临时 VS Code，发现并验证工具，再启动另一个独立实例，用真实 MCP 客户端检查工具目录和读取能力。

```sh
npm run build
work="$(mktemp -d)"
printf 'Roster\npear\napple\npear\nTail\n' > "$work/roster.txt"
node dist/cli.js live-code "$work/roster.txt" \
  --confirm-open --confirm-edit --out "$work/editor" \
  --only code_select --only code_sort_ascending --only code_remove_duplicates \
  --only code_uppercase --only code_undo
```

`--confirm-open` 允许打开隔离实例。只提供该选项时仅开放 `code_read`。`--confirm-edit` 允许编辑副本和改变选区。重复 `--only` 可进一步缩小范围，系统始终保留 `code_read`。如果选定动作在当前实例验证失败，生成会停止。

查看 `$work/editor/report.json` 中的工具名、版本、命令可用性与审核摘要。核对 `$work/editor/mcp.json` 后，可以把 `mcpServers.any2mcp_code` 这一项加入支持标准输入输出的 MCP 客户端，发出任务请求。

> 保留第一行 Roster 和最后一行 Tail，把中间的名字去重、按升序排列并改成大写，保留末尾换行。读回最后的完整名单。

保持客户端连接，直到任务结束。成功结果应为 `"Roster\nAPPLE\nPEAR\nTail\n"`。`code_read` 返回的 `text` 是完整结果。重新连接会从原文件副本开始，撤销栈也会重置。

### 使用已运行的本机模型

若本机已启动与项目兼容的 llama-server，以下示例让模型自己从工具目录和实际回读中选择下一步。将示例端口和模型名换成本机服务的值。模型需要能够处理结构化输出。任务描述、选中内容及全文会发送给指定的本机模型。不要在不可信的服务上运行。

```sh
pin="$(node -p 'require(process.argv[1]).pin' "$work/editor/report.json")"
node dist/cli.js live-agent "$work/editor" --pin "$pin" \
  --confirm-open --confirm-edit --endpoint http://127.0.0.1:18742 \
  --model local-operator --goal '保留首行 Roster、末行 Tail 和末尾换行，只将中间名单按升序排序、去重并改为大写。读回确认。' \
  --out "$work/run"
cat "$work/run/result.txt"
```

运行成功后，`result.txt` 保存最终从编辑器读取的文本，`session.json` 保存任务和会话记录。`--trace` 会把模型动作与实际结果额外打印到标准错误。请核对最终内容，模型可能选择错误的行或过早结束任务。再次执行时使用全新的输出目录。

## 动作和回读

启动时，桥接程序使用 [VS Code 扩展测试流程](https://code.visualstudio.com/api/working-with-extensions/testing-extension)打开一个独立实例，通过[官方 API](https://code.visualstudio.com/api/references/vscode-api)取回命令列表。它只尝试固定的 11 个文本变换命令，并对合成选区执行每项变换。变换结果必须精确匹配，两端的保护行也必须保持不变。工具清单只保留实测通过且已授权的动作。原生撤销也先做独立验证。

| 操作                                                                                                                          | 参数及行为                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `code_read`                                                                                                                   | `{}`。读取当前全文、行数、选区、选区内容和能否撤销。                                                                |
| `code_select`                                                                                                                 | `{"startLine":2,"endLine":4}`。从 1 开始，包含首尾两行。                                                            |
| `code_select_all`                                                                                                             | `{}`。选中全文，包含可能存在的末尾空行。这也是新会话的初始选区。                                                    |
| `code_sort_ascending`、`code_sort_descending`、`code_reverse_lines`、`code_remove_duplicates`                                 | `{}`。对选区执行编辑器的行操作。                                                                                    |
| `code_uppercase`、`code_lowercase`、`code_titlecase`、`code_snakecase`、`code_camelcase`、`code_kebabcase`、`code_pascalcase` | `{}`。按 VS Code 实际规则转换选区文本。                                                                             |
| `code_replace_selection`                                                                                                      | `{"text":"第一段\n第二段"}`。用字面文本替换选中行，选区外的邻接换行保留。可在空行插入文字。需要在生成时授权此工具。 |
| `code_undo`                                                                                                                   | `{}`。当 `canUndo` 为真时，撤销最近一次修改并恢复选区，最多保留 64 个编辑步骤。                                     |

例如选中第 2 至 4 行，排序后调用 `code_remove_duplicates`。去重减少了一行，选区会自动缩为第 2 至 3 行，后续转大写无需重新选择。

```json
{
  "text": "Roster\napple\npear\nTail\n",
  "lineCount": 5,
  "selection": { "startLine": 2, "endLine": 3 },
  "selectedText": "apple\npear",
  "changed": true,
  "canUndo": true
}
```

`changed` 仅表示本次调用是否改变了文字。读取或调整选区时为 `false`。每条结果来自当前的未命名文档。启动器会再次核对行数、选区、边界及文字变化。

## 隔离和限制

- 初始文件为非空 UTF-8 文本，LF 换行，最多 4,096 个 UTF-16 码元。替换后的全文也有同样上限。拒绝回车、NUL 和未配对的代理码元。超限的替换会在执行前被拒绝。若原生变换产生超限文本，会话将停止。
- 独立用户数据、扩展目录和空工作区均设在私有临时目录，沿用[编辑器启动器](editor.md)。不连接现有会话，不加载用户扩展，保留受限工作区模式。禁用更新、同步、遥测和自动保存。VS Code 只收到内容副本，不接收原文件路径。
- 运行清单保存原文件路径、文件摘要和启动范围。软件身份记录 VS Code 版本、启动程序和产品元数据摘要、桥接脚本摘要及命令验证结果，不含初始文本。软件摘要未覆盖应用的全部共享库。更换文件或软件后请重新生成并审核。
- [桥接程序](../../src/live/code-bridge.ts)在本机私有 Unix 套接字上与宿主通信。每次只处理一个请求。命令来自固定列表，不接受用户传入的命令 ID、路径、脚本或剪贴板操作。选区之外的正文变化、文档切换或手动编辑造成版本不一致会阻止继续使用该会话。
- 启动等待最多 30 秒，单次操作最多 10 秒。空闲 15 分钟后实例会退出。正常关闭时丢弃临时副本并清除临时目录。需要保存结果时，在断开前调用 `code_read` 或使用 `live-agent`。

## 测试

```sh
node --test test/live-code.test.mjs
ANY2MCP_EDITOR_TEST=1 node --test test/live-code.test.mjs
```

第一条只执行无窗口检查。第二条额外打开两个独立的 VS Code 实例，验证实际编辑结果、连续撤销、边界保护、连接关闭和不同初始文本下的软件身份一致性。
