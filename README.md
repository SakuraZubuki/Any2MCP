# Any2MCP

从网页示范、接口文档和本机程序中学习一项操作，让 MCP 客户端可以用新参数再次执行它。

例如，先在笔记网页上提交一次标题，Any2MCP 根据表单与确认结果生成 `save_note(title)`。再接入本机 Pandoc，就能把 Markdown 标题转成纯文本并交给笔记应用。两步都由 MCP 工具实际执行，不需要模型 API 密钥。

**v0.1 私有原型**　[调研](docs/research.md) · [架构](docs/design.md) · [验证记录](docs/validation.md) · [路线图](docs/roadmap.md)

## 运行演示

需要 Node.js 20.19+、npm 和桌面版 Google Chrome。Pandoc 只在第三种接入方式中需要。

```sh
npm ci --ignore-scripts
npm run demo
```

没有本机 Chrome 时，可以在安装 npm 依赖后运行 `npx playwright-core install chromium`，然后在当前终端执行 `export ANY2MCP_BROWSER=chromium`。使用可见的示范窗口需要图形桌面。

演示启动两个本地 HTTP 服务与一个临时浏览器，自动演示一次提交，从 OpenAPI 文档导入标题工具，并用官方 SDK 客户端启动独立的 stdio MCP 服务。最后一步从笔记服务独立读回数据，确认原示范之外仅增加了指定的一条笔记。

```text
1. Learned save_note from a live form submission and make_title from OpenAPI.
2. MCP tools: make_title, save_note
3. Tool result: { confirmed: 'Reading · 分布式系统' }
4. Independently read back the demonstration and exactly one new note. PASS
```

## 亲自示范一次

在第一个终端运行 `npm run lab` 并保持它开启。它会生成包含实际端口和目录的命令。在仓库根目录打开第二个终端，按需使用这些命令。

1. 执行 `import`，从 [OpenAPI 示例](examples/titles.openapi.json) 读取 `make_title` 的参数和响应契约。
2. 执行 `teach`。看到终端的 Ready 后，在 Chrome 窗口输入测试标题，点击一次 **Save note**。示范会实际新增一条测试记录。工具名取自表单名称，确认字段取自提交后唯一与输出匹配的输入。可用 `--name` 和 `--match` 显式指定。
3. 执行 `inspect` 审查两份 JSON 声明。检查目标、字段、来源、结果条件和已知限制。示范输入不会写到声明中。
4. 执行 `pipe`。它先调用 `make_title`，将返回的 `title` 传入 `save_note`。打开第一个终端打印的笔记地址即可看见记录。
5. 用 `config` 输出带绝对路径的 `mcpServers` 配置。支持该格式的客户端可以使用这个条目。其他客户端可使用同样的 `command`、`args` 和可选的 `env`。客户端会自行启动 `serve`，直接运行 `serve` 会等待标准输入。

实验数据保存在内存中。停止实验后数据消失，下次启动可能会换端口，需要生成相应配置。工具清单保留在本地的 `.any2mcp/`，同名文件不会被覆盖。

## 接入一个真实的 CLI

已安装 Pandoc 时，从仓库根目录执行以下命令。它们只需要 Node、项目依赖和 PATH 中的 Pandoc。

```sh
npm run build
node dist/cli.js learn-pandoc --tools .any2mcp/pandoc
node dist/cli.js list --tools .any2mcp/pandoc --allow-pandoc
node dist/cli.js call pandoc_gfm_to_plain '{"text":"## Hello **MCP**"}' --tools .any2mcp/pandoc --allow-pandoc
node dist/cli.js config --tools .any2mcp/pandoc --allow-pandoc
```

本机支持并通过试转时，第三个 CLI 命令返回 `{"text":"Hello MCP"}`。如需连接网页，在实验打印的同一工具目录下执行 `learn-pandoc`，把 `pipe` 的源和目标改成 `pandoc_gfm_to_plain.text save_note.title`，输入改为 `'{"text":"## Hello **MCP**"}'`，并添加 `--allow-pandoc`。完整案例见[跨软件测试](test/pandoc.test.mjs)。

## 支持的范围

| 来源 | 当前可以学习的能力 | 约束 |
| --- | --- | --- |
| 网页示范 | 单页表单的必填文本、长度、按钮与确认字段 | 单个带 aria-label 的 form 和 output，每个文本框有 label 和 name，提交后同页 output 精确显示一个输入值 |
| OpenAPI 3.1 JSON | 有 operationId 的 GET，必填字符串查询参数和固定 JSON 对象响应 | 仅支持[示例](examples/titles.openapi.json)覆盖的严格子集，不含引用、鉴权、模板路径和嵌套响应 |
| Pandoc | 根据已安装版本列出的读写格式，逐项试转 CommonMark、GFM、Markdown 和 HTML 到纯文本 | 专用适配器，仅允许文本输入，无文件名、命令参数或自定义可执行文件 |
| 工具协作 | 一个只读工具的单个字符串输出传给另一个工具 | 目标只有一个必填字段，不做自动多步规划 |

网页和 API 仅接受自己拥有或明确获准操作的本地测试应用，地址限定为 `http://127.0.0.1:端口`，端口至少 1024。不要使用敏感数据。项目不会读取现有浏览器档案，也不支持任意网站登录、桌面软件自动控制或安装外部分析引擎。

## 权限和失败处理

- 运行时只注册明确授权的来源。网页写操作还需 `--allow-write 工具名`。授权覆盖该服务的整个生命周期，客户端调用时不会再次弹窗。只读工具也需要确认目标服务可信。
- 使用全新的浏览器上下文，限制同源请求。目标网页本身仍能执行逻辑，运行时不提供系统级沙箱。只加载自己审查过的清单，配置文件和终端历史可能含本机路径或参数。
- `PRECONDITION_FAILED` 表示执行器在尝试提交前停止。遇到 `OUTCOME_UNKNOWN` 或客户端断连，应先到目标应用核对结果。重复调用或手动重新示范可能再次写入。
- 检查表单回显只能证明页面给出了对应反馈。独立读回才能证明业务状态正确。本项目在测试应用中额外做了读回。

运行 `npm test` 执行编译与测试，运行 `npm run check` 检查格式。缺少 Pandoc 时会跳过相应集成测试。仓库保持私有，npm 包禁用发布。
