# 从文本示范学习两步 VS Code 操作

例如，把查表得到的驼峰字段名 `deliveryZone` 转成常量名 `DELIVERY_ZONE`。给出几对输入输出，Any2MCP 在本机 VS Code 里尝试内置编辑动作，学习后只发布一个 `normalize_label` 工具。调用者只传 `text`，不能选命令或文件。

需要安装在 `/Applications/Visual Studio Code.app` 的可信标准版 VS Code 及 macOS 图形会话。**学习和调用分别短暂打开一个独立测试窗口，文字可能出现在屏幕上。** 只使用已审核、无敏感信息的合成样例。环境限制见[编辑器提供方](editor.md)。

## 复现

安装仓库依赖后，运行 `npm run editor-chain`。该[演示](../../examples/editor-chain/demo.mjs)执行 CLI 学习，确认清单本身不授予启动权限，再通过独立的 stdio MCP 客户端调用并清理临时目录。

[示范文件](../../examples/editor-chain/labels.json)里只有普通文本。

```json
[
  { "input": "stockCount", "output": "STOCK_COUNT" },
  { "input": "boxWidthCm", "output": "BOX_WIDTH_CM" },
  { "input": "parcelWeight", "output": "PARCEL_WEIGHT" }
]
```

要保留工具，使用新的目录分别执行以下命令。

```sh
npm run build
node dist/cli.js learn-editor --name normalize_label \
  --examples examples/editor-chain/labels.json --max-steps 2 \
  --confirm-editor --tools .any2mcp/editor-chain
node dist/cli.js inspect --tools .any2mcp/editor-chain
node dist/cli.js call normalize_label '{"text":"deliveryZone"}' \
  --tools .any2mcp/editor-chain --allow-editor --only normalize_label
```

实测 VS Code 1.151.0 可用 11 个候选动作。前两组训练从 132 条候选路径中唯一选出 `editor.action.transformToSnakecase` 和 `editor.action.transformToUppercase`，第三组单独验收。新输入返回 `{"text":"DELIVERY_ZONE"}`。请按安装版本和业务数据复验缩写、连字符及非英文字符的处理，不能从这三条样例推出所有命名规则。

## 如何选择与复验

- `--max-steps` 默认为 1，只允许 1 或 2。传 2 时先筛选单步。唯一成功就保留原单步契约和桥接摘要。多个最短解会报告 `EDITOR_AMBIGUOUS`。没有匹配的单步才搜索有序动作对，包含相同动作连续执行的情况。
- 共需 3 至 8 组示范。输入互异，训练输出至少有两种，且至少一次实际改动输入。最后一组只用于验收，期望值始终留在 Any2MCP 进程中。验收失败报告 `EDITOR_HOLDOUT_FAILED`，不会改选更长路径。
- 搜索在一个[官方扩展测试实例](https://code.visualstudio.com/api/working-with-extensions/testing-extension)中执行，使用 [VS Code 命令 API](https://code.visualstudio.com/api/references/vscode-api#commands)。每次只操作本次新建、未保存的纯文本文档。按步骤重新设置并核对全文、全选、运行固定动作，读取实际结果。输入及训练期望值短暂写入私有目录。退出后清理，用户工作区、扩展、配置和剪贴板均不参与。
- `n` 个可用动作最多对应 `n + n²` 条候选路径。训练阶段仅缓存当前会话内相同动作与输入的结果，每条路径独立判断，最多执行 384 次不同的训练求值。最终验收重新运行，单次实例限时 25 秒。超过预算会失败，避免在候选尚未排除时发布结果。
- 每段文本最多 4,096 个 UTF-16 码元，使用 LF 换行。输入与中间结果不能为空，最终输出允许为空。拒绝回车、空字符和未配对代理码元。运行时中间值越界报告 `EDITOR_INTERMEDIATE`，输出越界报告 `EDITOR_OUTPUT`。
- 两步清单额外保存第二个动作及固定校验文本经过两步后的摘要。摘要绑定顺序、中间结果与最终结果。每次调用先复核程序版本、应用摘要、专用桥接脚本摘要与可用动作集合，再重新执行固定校验文本。任一步发生偏差都将报告 `EDITOR_WITNESS_CHANGED`，停止处理调用者的输入。清单不含示范值。该检查只能发现被校验样例覆盖的行为变化。

## 专项检查

已有构建可执行 `node --test --test-concurrency=1 test/editor*.test.mjs` 进行无窗口检查。真实回归需主动启用，运行以下命令会打开两个临时测试窗口。

```sh
ANY2MCP_EDITOR_CHAIN_TEST=1 node --test test/editor-chain.test.mjs
```
