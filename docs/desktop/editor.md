# 从本机 VS Code 的实际编辑结果学习工具

这个实验使用标准版 macOS Visual Studio Code 的[官方扩展测试流程](https://code.visualstudio.com/api/working-with-extensions/testing-extension)。无需修改编辑器源码，也不用往用户配置里安装扩展。给出几组纯文本的输入和期望输出，学习器从受支持的内置编辑动作中挑出唯一匹配项。后续 MCP 调用在另一个临时测试实例里执行该动作。

**每次学习和每次调用都会短暂打开一个测试窗口。** 处理的文字可能出现在屏幕上，请勿使用机密资料。需要 macOS 图形会话，以及安装在 `/Applications/Visual Studio Code.app` 的可信正式版 VS Code。暂不支持 Insiders、远程实例、网页版、其他安装路径和无图形会话环境。

默认 `--max-steps 1` 只学习一个动作。改为 [`--max-steps 2`](#两步编辑) 可以让学习器尝试两个连续动作。两种模式共用示范格式和授权。

## 试用删除重复行

安装项目依赖后，在仓库根目录运行 `npm run build && node examples/editor/demo.mjs`。这个[演示](../../examples/editor/demo.mjs)会在临时目录里学习、通过 MCP 调用、检查结果并清除工具清单。想要保留工具时，改用新的工具目录执行以下命令。

```sh
npm run build
node dist/cli.js learn-editor --name keep_distinct_lines --examples examples/editor/lines.json --confirm-editor --tools .any2mcp/editor
node dist/cli.js inspect --tools .any2mcp/editor
node dist/cli.js call keep_distinct_lines '{"text":"Lake\nForest\nForest\nCloud"}' --tools .any2mcp/editor --allow-editor --only keep_distinct_lines
```

本机 VS Code 1.151.0 实测识别出 11 个候选，经两条训练样例唯一选中 `editor.action.removeDuplicateLines`。独立验证通过后，用上述未参与学习的文本调用，结果如下。

```json
{ "text": "Lake\nForest\nCloud" }
```

`--confirm-editor` 仅确认此次学习。工具清单本身不包含启动权限。调用时用 `--allow-editor` 授予这个提供方的权限，建议同时用 `--only` 选定已审阅的工具。

## 给出自己的示范

示范文件使用 JSON 数组。每个对象只有 `input` 和 `output` 两个字符串。下面是[示例文件](../../examples/editor/lines.json)的内容。

```json
[
  { "input": "north\nsouth\nsouth\neast", "output": "north\nsouth\neast" },
  { "input": "007\n007\n005\n002\n002", "output": "007\n005\n002" },
  { "input": "甲\n乙\n乙\n丙", "output": "甲\n乙\n丙" }
]
```

- 准备 3 至 8 条样例，输入互不重复。前面的训练样例至少要有两种输出，且至少一次实际改变输入。最后一条保留作独立复验。
- 输入非空，输出允许为空。每个字符串最多 4,096 个 UTF-16 码元，使用 LF 换行，不能包含回车、空字符或未配对的代理码元。
- 在固定候选中选择全大写、全小写、标题式、蛇形、驼峰、短横线或 Pascal 大小写变换，或行升序、行降序、去重、反转。只有当前实例实际提供的动作才会参与。精确行为以安装版本为准。
- 若两个动作都能处理简单样例，请在最后一条之前补充能区分它们的输入。例如对恰好已升序的行做反转可能和降序排列结果一致，可以加入乱序行。复验样例不能用来消除歧义。

## 两步编辑

要把 `deliveryZone` 转成 `DELIVERY_ZONE`，只需提供[几组字段名和期望结果](../../examples/editor-chain/labels.json)，例如 `boxWidthCm` 对应 `BOX_WIDTH_CM`。运行 `node examples/editor-chain/demo.mjs` 可在临时目录完成[学习和 MCP 验证](../../examples/editor-chain/demo.mjs)。要保留工具，请从仓库根目录运行以下命令，输出到新目录。学习和调用各会打开一个临时 VS Code 窗口。

```sh
npm run build
node dist/cli.js learn-editor --name normalize_label \
  --examples examples/editor-chain/labels.json --max-steps 2 \
  --confirm-editor --tools .any2mcp/editor-chain
node dist/cli.js inspect --tools .any2mcp/editor-chain
node dist/cli.js call normalize_label '{"text":"deliveryZone"}' \
  --tools .any2mcp/editor-chain --allow-editor --only normalize_label
```

本机 VS Code 1.151.0 的 11 个动作共得到 132 条候选路径，包括 11 条单步和 121 条两步路径。前两组示范唯一匹配 `editor.action.transformToSnakecase` → `editor.action.transformToUppercase`，第三组独立验收。调用 `normalize_label` 返回 `{"text":"DELIVERY_ZONE"}`。有缩写、连字符或非英文字符时，请另加示范核对命名规则。

[`--max-steps` 的选择规则](../../src/editor/search.ts)是先试单步。只有单步全部不符时，才尝试两步，允许重复动作。单步唯一匹配就沿用单步清单和桥接摘要。最短路径不唯一或最后一组验收失败都会停止。训练只在本次实例内复用相同动作对相同输入的计算结果，最多试算 384 次，单次实例限时 25 秒。

中间文本必须非空，长度和字符限制与输入相同。两步清单另外保存第二个动作和固定校验文本的 `chain.witnessDigest`。调用前会重新执行校验，核对动作顺序、中间值及最终结果。校验只能发现这组文本覆盖的行为变化。

## 隔离和验证

启动器为每次操作创建私有临时工作区和不同的用户数据、扩展、HOME 目录，使用 [VS Code 官方命令行参数](https://code.visualstudio.com/docs/configure/command-line)和[扩展测试启动选项](https://github.com/microsoft/vscode-test/blob/main/lib/runTest.ts)。它关闭设置同步、更新、用户扩展和遥测，保留工作区信任保护及系统沙箱。桥接程序检查当前工作区路径，要求处于受限模式。它只操作自己创建的未保存纯文本文档，不打开用户文件，不操作系统剪贴板。

[测试桥](../../src/editor/bridge.ts)读取当前编辑器的可用命令，与内置固定清单取交集。每次尝试都重置并核对文档内容，选中全文，通过 [VS Code 命令 API](https://code.visualstudio.com/api/references/vscode-api#commands) 执行候选动作，再读取编辑器的实际结果。训练完成只剩一个候选后，才处理最后一条输入。最后一条期望值留在 Any2MCP 进程中，不传入 VS Code。文档失去焦点、被替换或切换语言时，操作会失败。

输入和部分期望值会短暂写入私有测试目录。操作结束时会清理临时目录。工具清单只保存工具名称、字段约束、所选动作、候选可用情况、示范数量、版本和摘要。安装摘要覆盖应用启动文件和产品元数据，未覆盖全部共享库与应用资源。每次调用复核安装、桥接代码和候选集合。动作参数仅来自固定允许列表，不能通过 MCP 输入选择文件、扩展、目录或执行其他命令。

## 错误和测试

| 错误 | 处理方法 |
| --- | --- |
| `EDITOR_UNAVAILABLE`、`EDITOR_START`、`EDITOR_EXIT` | 检查本机标准安装和图形会话 |
| `EDITOR_EXAMPLES`、`EDITOR_INPUT` | 检查样例、字段、长度和换行 |
| `EDITOR_NO_MATCH`、`EDITOR_AMBIGUOUS` | 核对候选范围，增加可区分动作的训练样例 |
| `EDITOR_HOLDOUT_FAILED` | 训练通过，但唯一候选没有通过独立复验 |
| `EDITOR_DOCUMENT`、`EDITOR_RESPONSE`、`EDITOR_TIMEOUT` 及其阶段后缀 | 检查临时工作区、文档状态、输出长度及实例是否按时退出 |
| `EDITOR_SEARCH_LIMIT` | 试算超出预算，将更有区分度的示范放到训练集前面 |
| `EDITOR_INTERMEDIATE`、`EDITOR_OUTPUT` | 检查中间结果是否为空、各步结果是否超出文本限制 |
| `EDITOR_CHANGED`、`EDITOR_CONTRACT`、`EDITOR_WITNESS_CHANGED` | 检查版本、清单和可用动作，在新目录重新学习并[审阅差异](../maintenance/maintenance.md) |

已有构建上运行 `node --test --test-concurrency=1 test/editor*.test.mjs` 可做无窗口检查。需要验证真实 CLI 学习和 MCP 调用时，选择对应的命令。每条命令都会启动两个临时测试窗口。

```sh
ANY2MCP_EDITOR_TEST=1 node --test test/editor.test.mjs
ANY2MCP_EDITOR_CHAIN_TEST=1 node --test test/editor-chain.test.mjs
```
