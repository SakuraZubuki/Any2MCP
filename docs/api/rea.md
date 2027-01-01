# 从 REA 导入接口声明证据

本项目用 [REA 的离线 API 契约分析器](https://github.com/morluto/rea/blob/main/docs/api-contracts.md)读取自己提供的本地 OpenAPI 文档。REA 列出声明过的操作。Any2MCP 将清单与原文逐项核对，从原文提取参数和返回契约，并在调用时验证真实响应。整个导入过程无需请求目标服务。

## 先看完整演示

仓库提供一份[去除本机上下文的证据样本](../../test/fixtures/rea-declaration.projected.json)。安装项目依赖并准备 Chrome 后即可运行，不必安装 REA。

```sh
npm run build
node examples/lifecycle.mjs
```

[实验](../../examples/lifecycle.mjs)会完成以下检查。

1. 在临时笔记应用示范一次提交，建立基础工具目录。为同一份 [OpenAPI 文档](../../examples/titles.openapi.json)补充 REA 声明证据。
2. 确认新旧目录的两项工具只有一项改变。生成一份新目录和旧版回滚副本。实验仅在这个临时环境中自动接受预期的差异。
3. 依据[目标和输入](../../examples/suggestions/note.json)自动为 `save_note` 找到 `make_title`，检查规划过程中两个业务工具都没有被调用。
4. 启动独立 MCP 服务，客户端只能看到 `reading_note`。发送三个不同主题，检查标题服务被调用三次，独立读回三条新增笔记。

## 用真实 REA 重新生成证据

项目依赖不包含 REA。以下命令在仓库根目录操作，使用独立目录及兼容 `rea-agents@7.2.0` 的 Node.js。本次生成证据使用 Node 24.24.0，Any2MCP 的运行测试使用 Node 20.20.2。第一次安装需要访问 npm。

```sh
mkdir -p .any2mcp/rea
npm install --prefix .any2mcp/rea --no-save --ignore-scripts --no-fund --no-audit rea-agents@7.2.0
node .any2mcp/rea/node_modules/rea-agents/scripts/rea.mjs inspect-api-contract "$PWD/examples/titles.openapi.json" --detail complete --json > .any2mcp/rea/declared.json
node examples/lifecycle.mjs .any2mcp/rea/declared.json
```

要单独核对和查看清单，可运行以下命令。此处端口仅作来源标识，执行时需换成已授权的真实本机服务地址。

```sh
node dist/cli.js import examples/titles.openapi.json --origin http://127.0.0.1:8011 \
  --rea .any2mcp/rea/declared.json --tools .any2mcp/verified
node dist/cli.js catalog 'read topic' --tools .any2mcp/verified
```

## 导入的边界

- [适配器](../../src/rea/index.ts)读取 REA Evidence v2，提供方为 `rea-api-contract` 版本 1，操作为 `inspect_api_contract`。可以传入单条记录，或将同一条记录放入 `structuredContent`。本机实际验证使用 CLI 输出。相关上游说明见 [REA MCP 契约](https://github.com/morluto/rea/blob/main/docs/reference/mcp-contracts.md)。
- 只接受完整、没有未知项、诊断或路径引用的操作清单。校验原文 SHA-256、长度、文档标识、覆盖数量、操作唯一性及每项的方法、路径、名称与 JSON Pointer。原文的换行或缩进变化也需要重新导出证据。
- 仅支持项目已有的 OpenAPI 3.1 JSON GET 子集。运行地址由 `--origin` 独立指定，必须显式授予 `--allow-origin` 才能运行。记录中的任意文本和地址不能定义可执行命令。
- `contract.rea` 仅保存证据标识、文档摘要、操作标识、操作键与指针。这些字段参与工具指纹和[版本比较](../maintenance/maintenance.md)。原始记录可能包含本机绝对路径，建议留在被忽略的目录中。仓库样本保留了来源标识，删去了机器上下文，因此不能用样本重新计算完整记录的标识。
- 对照原文能发现证据错配，无法认证记录作者、证明接口已部署或确认业务含义。执行时仍需信任所选服务，并独立检验关键业务结果。
