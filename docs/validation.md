# v0.1 验证记录

2026-12-30 UTC，在 macOS arm64、Node 20.20.2、npm 10.8.2、Chrome 159.0.8154.113 与 Pandoc 3.10.1 上运行。项目使用锁文件中的 Playwright Core 1.66.1 和 MCP TypeScript SDK 1.32.3。

## 实测结果

| 检查 | 本机结果 | 证据 |
| --- | --- | --- |
| 格式检查、编译与演示 | 通过，示范后独立读回恰好一条新增笔记 | [demo.mjs](../examples/demo.mjs) |
| Node 测试运行器 | 21 项通过，0 项失败，0 项跳过，计数含父测试 | [test](../test) |
| 新输入连续调用 | 20/20 组逐次核对完整笔记列表，0 漏写，0 重复，0 内容不符。本次循环约 4.54 秒 | [workflow.test.mjs](../test/workflow.test.mjs) |
| 模拟变化 | 无关标题变化仍能提交。最大长度、标签、目标地址或控件类型变化后停止 | [teaching.test.mjs](../test/teaching.test.mjs) |
| 模拟确认丢失 | 后端实际写入一次，工具报告 OUTCOME_UNKNOWN，没有自动再写 | [workflow.test.mjs](../test/workflow.test.mjs) |
| 启动配置 | 用新工作目录启动独立 MCP 客户端，成功列举和调用已授权工具 | [workflow.test.mjs](../test/workflow.test.mjs) |
| 真实 CLI | 本机四种输入格式通过试转，GFM 的输出通过 MCP 传给笔记网页，独立读回 Hello MCP | [pandoc.test.mjs](../test/pandoc.test.mjs) |
| 权限与契约 | 未授权写入工具不可见。额外参数、未识别约束、错误响应与改动后的声明均被拒绝 | [contract.test.mjs](../test/contract.test.mjs) |

## 复现

在全新检出目录先安装依赖。机器需要有 Chrome，完整复现实验还需要 PATH 中的 Pandoc。

```sh
npm ci --ignore-scripts
npm run check
npm run demo
npm test
```

测试使用本地随机端口、临时目录和一次性浏览器上下文。演示步骤由 Playwright 自动完成。人工示范耗时、其他操作系统、外部 SaaS、桌面软件控制、通用界面变更修复与多人并发均未验证。

20 次运行在同一组示例应用上完成。耗时来自一次本机运行，包含 MCP 往返、浏览器操作和状态检查。该结果不能外推到任意软件，也不能证明写操作在任意网络故障下恰好执行一次。
