# 用第三方原版网页验收通用探索器

这里使用两个独立上游项目的四个网页。前三个是日常实用工具，第四个是 MDN 的 IndexedDB 教学应用。四个页面均保持上游原始字节，按同一条 `live-explore` 命令探索。仓库只包含[可选获取脚本](../../examples/explore/fetch.mjs)和操作说明。

## 固定来源与许可

| 页面                                                                                                   | 本地入口                | 来源和许可                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [比较文本](https://tools.simonwillison.net/text-diff)                                                  | `text-diff.html`        | Simon Willison 的 [原始 HTML](https://github.com/simonw/tools/blob/d1d2f4265983fe761bfacbbbd808e1bbb8b1fc47/text-diff.html)，[Apache-2.0](https://github.com/simonw/tools/blob/d1d2f4265983fe761bfacbbbd808e1bbb8b1fc47/LICENSE)                                                 |
| [整理文本缩进](https://tools.simonwillison.net/text-indentation)                                       | `text-indentation.html` | 同一项目的 [原始 HTML](https://github.com/simonw/tools/blob/d1d2f4265983fe761bfacbbbd808e1bbb8b1fc47/text-indentation.html)，[Apache-2.0](https://github.com/simonw/tools/blob/d1d2f4265983fe761bfacbbbd808e1bbb8b1fc47/LICENSE)                                                 |
| [估算传输时间](https://tools.simonwillison.net/transfer-time)                                          | `transfer-time.html`    | 同一项目的 [原始 HTML](https://github.com/simonw/tools/blob/d1d2f4265983fe761bfacbbbd808e1bbb8b1fc47/transfer-time.html)，[Apache-2.0](https://github.com/simonw/tools/blob/d1d2f4265983fe761bfacbbbd808e1bbb8b1fc47/LICENSE)                                                    |
| [浏览器笔记](https://mdn.github.io/learning-area/javascript/apis/client-side-storage/indexeddb/notes/) | `mdn/index.html`        | MDN Web Docs 的 [HTML、JS 和 CSS](https://github.com/mdn/learning-area/tree/21973263ba859ff3477919087b488157f9d618a6/javascript/apis/client-side-storage/indexeddb/notes)，[CC0-1.0](https://github.com/mdn/learning-area/blob/21973263ba859ff3477919087b488157f9d618a6/LICENSE) |

## 准备共用网页样本

本页和[跨页导航](navigation.md)、[弹窗](dialogs.md)、[列表](collections.md)的专用样本沿用同一套[获取与校验规则](../../examples/walkthrough/sources.mjs)。首次用本机 `curl` 从固定 HTTPS 地址下载，校验全部 SHA-256 后才写入新目录。`--verify` 只核对本地文件。两步都不运行网页代码。

六组实验共用 `.any2mcp/explore/pages`。专用样本的路径和命令见各自指南。已有对应目录时跳过下载，直接离线复核。

```sh
node examples/explore/fetch.mjs --out .any2mcp/explore/pages
```

本页的八个文件来自 `raw.githubusercontent.com`，两份许可保存在 `LICENSE` 和 `mdn/LICENSE`。

```sh
node examples/explore/fetch.mjs --out .any2mcp/explore/pages --verify
```

复核通过并审阅原件后，可以回到原实验继续。若摘要不匹配，请先核实来源，必要时换新目录重新获取。自定义样本目录时，给 [探索器](explore.md)演示传 `--apps 目录`，给[桌面协作](../desktop/desktop-live.md)、[跨页导航](navigation.md)、[弹窗](dialogs.md)、[列表](collections.md)和[跨连接保存](persistence.md)演示传 `--pages 目录`。

## 生成与连接

若要单独生成服务，安装项目依赖和 Chrome，审阅并信任来源后再运行以下命令。`--confirm-open` 允许打开指定页面，`--confirm-edit` 允许探索器在临时离线副本中填写、点击和观察变化。为每个结果指定新的输出目录。前三个工具的脚本和样式均已内嵌。笔记页需要明确列出两个相对文件名。

```sh
npm run build
root=.any2mcp/explore
node dist/cli.js live-explore "$root/pages/text-diff.html" \
  --confirm-open --confirm-edit --out "$root/diff"
node dist/cli.js live-explore "$root/pages/text-indentation.html" \
  --confirm-open --confirm-edit --out "$root/indent"
node dist/cli.js live-explore "$root/pages/transfer-time.html" \
  --confirm-open --confirm-edit --out "$root/time"
node dist/cli.js live-explore "$root/pages/mdn/index.html" \
  --asset style.css --asset index.js --confirm-open --confirm-edit --out "$root/notes"
```

每个目录的 `report.json` 记录实际发现的工具和证据。审核对应的 `mcp.json` 后，将该配置接入支持标准输入输出的 MCP 客户端。保持同一连接完成一次任务。先用 `web_read` 查看可用控件，再按返回的 `tool` 和输入结构调用。每一步都可以重新读取可见状态。页面截图资源为 `live://session/view`。生成目录和源文件需要保留在原位置。

## 四项可复现实验

### 1. 比较两段文本

要求 AI 比较 `Gate A` 与 `Gate B`。输入框分别带有 `Original text` 和 `Modified text` 标签。先填写两个输入框，再按 `Compare texts`。结果区域出现 `Difference view`。在截图中，旧字符 A 标红并带删除线，新字符 B 标绿。纯文本回读会把两者连写成 `Gate AB`，应结合原始输入或截图判断增加和删除的方向。避免在两框均空时点击，原网页会尝试弹窗。

### 2. 先整理缩进，再添加引用

输入两行文本，第一行有两个前导空格，第二行有四个。要求 AI 清理行首空白，再将每一行处理为引用。可在 MCP 客户端独立核对以下调用。

| 工具                               | 参数                              | 观察点                                                            |
| ---------------------------------- | --------------------------------- | ----------------------------------------------------------------- |
| `web_set_paste_your_text_here`     | `{"value":"  Aurora\n    Night"}` | 文本框保留原缩进                                                  |
| `web_press_remove_all_indentation` | `{}`                              | 两行前导空格均消失                                                |
| `web_press_quote`                  | `{}`                              | 文本框变为 `"> Aurora\n> Night"`，出现 `Unquote`                  |
| `web_read`                         | `{}`                              | 查看 `controls` 中的文本框 `value` 和新可用的 `web_press_unquote` |

这里的结果保存在文本框里。`Copy to clipboard` 按钮可见，但其操作会被隔离层拦截，不应成为可调用工具。

### 3. 估算传输时间

要求 AI 估算用 128 Mbps 传输 15 GB 的时间。向 `File size` 和 `Transfer speed` 分别输入数字 `15` 和 `128`，保留默认单位 GB 和 Mbps。网页自动计算，应显示 `16.0 minutes`。这个页面按 1 GB 等于 1,024 MB 计算。其他单位使用普通元素呈现，本次验收只覆盖默认单位下的数值输入。

### 4. 建立和删除笔记

填写标题 `Sky Watch` 和正文 `Bring the telescope`，点击 `Create new note`。笔记区应出现标题、正文和新的 `Delete` 按钮，输入框应清空。在同一会话删除这条笔记后，页面恢复 `No notes stored.`。这是 [MDN 客户端存储示例](https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Client-side_APIs/Client-side_storage)，表单由页面的 JavaScript 阻止默认导航并写入临时上下文的 IndexedDB。关闭会话后，下一次连接会从独立的空上下文开始。

这些实验只验证所列的输入、可见操作和状态变化。浏览器禁用外部网络和剪贴板，探索器也可能跳过不稳定、无效果或无法区分的控件。请勿把任意来源的未审阅网页交给它运行。
