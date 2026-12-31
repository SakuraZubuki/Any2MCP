# 用 QuickNotes 验证重连后能否接着编辑

[QuickNotes](https://github.com/shaheldev-arch/Markdown-Note-Taking-Live-Previewer/tree/155813b8691977e5451120f6858cba56dbda6a28) 是 Shahel-Dev 的单文件笔记应用，采用 [MIT 许可](https://github.com/shaheldev-arch/Markdown-Note-Taking-Live-Previewer/blob/155813b8691977e5451120f6858cba56dbda6a28/LICENSE)。[上游原始页面](https://github.com/shaheldev-arch/Markdown-Note-Taking-Live-Previewer/blob/155813b8691977e5451120f6858cba56dbda6a28/index.html) 内嵌脚本和样式，编辑时自动将笔记写入 `localStorage` 的 `quicknotes_data`，无须点击保存。关闭再打开时，页面选中列表中的第一条笔记。

在已构建的项目根目录运行。[获取脚本](../../examples/persistence/fetch.mjs) 通过本机 `curl` 下载固定版本的 HTML 和许可，校验 SHA-256 后原样写入新目录。`--verify` 仅复核本地文件。两步均不执行网页代码。

```sh
root=.any2mcp/persistence
node examples/persistence/fetch.mjs --out "$root/pages"
node examples/persistence/fetch.mjs --out "$root/pages" --verify
```

审阅页面后，允许探索器在离线副本里试用控件。`--confirm-store` 允许生成的服务将应用数据保存在 `$root/tools/data.json` 中，供后续连接恢复。文件包含明文笔记，请使用合成数据并保留目录私密性。

```sh
node dist/cli.js live-explore "$root/pages/index.html" \
  --confirm-open --confirm-edit --confirm-store --out "$root/tools"
```

检查 `report.json`，通过 `$root/tools/mcp.json` 连接本机 MCP 客户端。每行结束时关闭服务进程，再用同一份配置重新启动。按以下顺序实测，`web_read` 的 `controls` 中可以按工具名核对标题和正文的 `value`。

| 连接 | 操作                                                                                                                                                                  | 读数                                        |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 1    | 调用 `web_press_new_note({})`，再用 `web_set_note_title` 和 `web_set_start_typing_your_note` 分别传入 `{"value":"Field trip"}` 和 `{"value":"Bring spare batteries"}` | 三次编辑后 `appData.revision` 从 0 增至 3。 |
| 2    | 先 `web_read({})` 核对标题和正文，再用正文工具传入 `{"value":"Bring spare batteries\nMeet at 07:30"}`                                                                 | 读回版本 3，更新后为 4。                    |
| 3    | 读回两行正文，确认当前是刚创建的测试笔记，再调用 `web_press_delete({})`                                                                                               | 删除后为版本 5。                            |
| 4    | `web_read({})`                                                                                                                                                        | 仍为版本 5，页面只剩新建按钮。              |

本次覆盖新建、修改和删除当前笔记。这个实验只用一条笔记。侧栏条目由另一组[多文档实验](documents.md)覆盖。
