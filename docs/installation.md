# Any2MCP 本地安装包

Any2MCP 从用户授权的网页示范、接口文档和本机程序生成有明确权限范围的 MCP 工具。安装包是私有 CLI，包含编译后的运行时和 macOS 示例助手。npm 依赖、本机程序、浏览器和用户学习出的工具清单均需另行准备。源码仓库包含完整实验、测试和示例。

## 构建和安装

使用 Node.js 20.19 以上版本和 npm。在源码仓库中运行以下命令。`pack:local` 独立编译并检查打包内容，报告本机路径和 SHA-256 摘要。它不会将包上传到 npm。

```sh
npm ci --ignore-scripts
npm run pack:local
```

在要使用 CLI 的项目目录运行下列命令。将第一行的文件名换成报告中的绝对路径。安装会在当前目录写入项目依赖，首次运行需要 npm 依赖源或已填充的缓存。

```sh
npm install --ignore-scripts --no-audit --no-fund /path/to/any2mcp-version-digest.tgz
./node_modules/.bin/any2mcp --version
./node_modules/.bin/any2mcp --help
```

安装时不会启动学习、读取用户目录或修改 MCP 客户端配置。

## 首次使用

以下命令会运行受支持的本机程序，用固定样例核对输入输出，将通过检查的清单写入新目录。请先确认本机系统工具与 PATH 中的 Pandoc 来源可信。本地 CLI 功能主要针对 macOS 和 Linux，实际可用条目取决于系统版本。

```sh
CLI=./node_modules/.bin/any2mcp
"$CLI" learn-kit --out .any2mcp/kit
"$CLI" catalog 'sort read' --tools .any2mcp/kit
```

若清单中有 `sort_unique`，可以用下面的命令检验调用并生成只开放去重排序工具的客户端配置。

```sh
"$CLI" call sort_unique '{"text":"z\na\nz\n"}' --tools .any2mcp/kit --allow-pack sort --only sort_unique
"$CLI" config --tools .any2mcp/kit --allow-pack sort --only sort_unique
```

`config` 只打印 MCP 配置。请核对绝对路径和权限，再把所需设置加入对应客户端。移动或移除该项目目录会使配置里的路径失效。已加载的工具仍需显式授权。

网页功能需要 Chrome 或已安装的 Playwright Chromium。仅接入自己拥有或明确获准操作的本机测试应用。使用 `teach` 与 `teach-flow` 做示范会执行真实动作。对网页写入应使用独立的 `--allow-write` 授权，可通过 `--write-journal` 记录重试编号。不确定是否已经写入时，应先到目标应用独立核对。
