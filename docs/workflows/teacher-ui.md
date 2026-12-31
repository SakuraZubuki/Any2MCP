# 用中文教学工作台录制任务

`teacher-ui` 在独立浏览器窗口里打开教学工作台。你可以直接输入示例、点选字段和执行工具，最后把经过独立验证的流程发布到本地工作区。无需手写工作流或 JSON 参数。

## 用展馆目录试一次

在仓库根目录安装依赖并准备好项目支持的 Chrome 或 Chromium。下面的命令只授权一个工具，读取仓库中的[合成展馆目录](../../examples/dataset/halls.tsv)。工具目录和发布工作区相互独立。

```sh
npm run build
work=$(mktemp -d)
node dist/cli.js learn-dataset examples/dataset/halls.tsv --name lookup_hall \
  --column 馆名 --tools "$work/tools"
node dist/cli.js teacher-ui --tools "$work/tools" --workspace "$work/published" \
  --allow-dataset examples/dataset/halls.tsv --only lookup_hall --confirm-samples
```

1. 在第一轮输入中，把字段名填成 `code`，示例值填成 `H-10`，点击“开始本轮”。
2. 核对工具 `lookup_hall` 和参数 `key`。只有一个合适的来源时，页面会预选 `code`。点击“执行这一步”，确认结果为“东馆”。把本轮最终输出的字段名改成 `hall`，点击“完成本轮”。
3. 下一轮输入 `H-20`，按相同顺序操作，确认结果为“西馆”。页面会保留字段名、工具顺序和上一轮的连接关系，清空示例值。参数来源可以在执行前手动调整。
4. 点击“预览流程”，确认 `input.code` 会传给第一步的 `key`，`step1.value` 会成为 `hall`。把新工具名填成 `find_hall`。用未录制过的 `H-30` 作为独立验证输入，预期答案填“北馆”。
5. 点击“验证并发布”。成功后可试运行 `H-10`，也可从 `$work/published/find_hall/mcp.json` 使用新工具。退出工作台不会删除已经发布的工具。

## 怎样连接多个工具

首轮完成一步后，可通过“使用工具”继续追加步骤。先选中目标参数，再点“可用字段”里的一项，或者在下拉框直接选择来源。参数可使用本轮输入、之前步骤的结果及工具声明的固定枚举。最终输出只能取自实际执行结果，可以组合不同步骤的字段。“添加输入”和“添加输出”各支持最多 8 个字段。

每轮最多 8 步，共需 2 至 11 轮训练，另加 1 组验证。每个输入和最终输出在训练中都应出现不同的值。若两个字段碰巧始终相等，系统很难判断实际来源。再演示一轮让它们的值不同，并在执行前核对自动选中的来源。若首轮的工具顺序本身选错了，可确认“清空记录”后重新开始。只需重做未完成的这一轮时，选择“丢弃本轮”。

## 数据和验证

如果日后需要复验，可选在启动时传入 `--keep-examples`。发布成功后，界面列出复验文件路径。该文件在任务目录外，含明文输入和答案，请保存在本机并单独管理。默认不开启，详见[维护与回退](../maintenance/recorded.md)。

工作台页面离线运行，通过本机桥接调用已授权工具。每次执行和发布复测都会进行真实调用，所选工具会收到相应的示例和中间结果。请只使用非敏感数据及已审核的只读工具。关闭工作台后未发布的教学记录无法恢复。发布不会覆盖已有同名目录。

可运行 `npm run build && node --test test/trace-page.test.mjs test/trace-live.test.mjs`。前者使用合成响应测试桌面和小屏交互，后者在无头浏览器中连接真实的本地 SDK 会话并验证[库存示例](../../examples/teacher/inventory.mjs)。
