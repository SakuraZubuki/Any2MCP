# 清单版本维护

软件升级或界面变动后，先把重新学习的工具放在独立目录，核对变化，再为选定的版本生成 MCP 客户端配置。比较和发布仅处理本机文件，不会运行目标程序、访问站点或改变现有客户端授权。

**候选目录代表完整的新版本。** 旧目录里有而候选目录缺少的工具会显示为移除。工具改名会表现为一项移除和一项新增。准备候选版时，一并保留仍需使用的其他工具清单。

## 离线复现

以下例子为同一份接口文档补充 REA 引用。端口只用作来源标识，不需要启动服务器。先在仓库根目录完成构建，使用尚不存在的版本目录。实际维护时可换成软件升级前后各自的 `learn-packs`、`learn-desktop` 或示范产物。重新示范会真实执行目标操作，请先确认测试环境。

```sh
npm run build
node dist/cli.js import examples/titles.openapi.json --origin http://127.0.0.1:8011 --tools .any2mcp/v1
node dist/cli.js import examples/titles.openapi.json --origin http://127.0.0.1:8011 --rea test/fixtures/rea-declaration.projected.json --tools .any2mcp/candidate
node dist/cli.js diff .any2mcp/candidate --tools .any2mcp/v1
```

预期 `make_title` 报告 `REA_REFERENCE_CHANGED`。核实来源与语义后，将输出中的 64 位 `review` 值填入下方引号。审核摘要同时绑定旧版和候选版，和具体目录路径无关。它只识别内容变化，无法验证审核人的身份。

```sh
REVIEW='填入人工核对过的 review'
node dist/cli.js promote .any2mcp/candidate --tools .any2mcp/v1 --review "$REVIEW" --out .any2mcp/v2
node dist/cli.js list --tools .any2mcp/v2 --allow-origin http://127.0.0.1:8011 --only make_title
```

发布不改变任何原有路径。新目录包含完整候选清单和以下两个维护对象。

- `.any2mcp-release/receipt.json` 记录审核摘要、发布时间、两个版本的摘要、变更数量和回滚位置。
- `.any2mcp-release/previous/` 保留发布前一版的已校验工具清单副本。不会递归保存更早历史，也不复制环境文件、目录外配置或授权参数。

切换前请对新目录执行真实回归测试，并通过 `--only` 限制具体工具。若复用宽泛的来源授权，新增的同源工具也可能可见。新目录不会自动注册到运行中的客户端。确认后才使用 `config` 生成包含新目录的配置并在客户端显式切换。

## 报告的含义

- `current` 与 `candidate` 是已校验清单的摘要。忽略学习时间、JSON 空白及对象键顺序。真实动作顺序、证据备注和来源引用参与审核。
- `tools` 逐项列出状态、读写类型、提供方、来源、证据和字段变化。参数名称、范围与枚举数量可直接检查。界面文案、选项原文、路由路径、帮助来源和证据说明以摘要表示，必要时在本地检查原始清单。报告仍含工具名、参数名和软件标识，请按项目数据管理。
- `breaking` 提示接口不兼容、工具移除、目标或读写语义改变。`review` 提示需重新审查，例如工具新增、二进制或选择器变化、写操作或结果检查变弱。`schema-compatible` 仅表示字段级约束仍接受旧输入且输出仍在旧范围内，不能保证业务含义一致。`unchanged` 仅代表已记录的信息没有实质变化。
- 比较复用运行时的清单校验。清单损坏、配方在当前版本不再受支持或目录没有任何有效工具时会停止。必要时在原有运行时查看旧版并重新学习。

## 失败与回滚

发布先检查审核摘要，再从已校验的内存快照生成暂存目录，复核候选、回滚副本和两端源目录，通过后才发布。输出父目录必须已存在且可写。输出路径必须全新，不能是旧目录或候选目录的子路径。并发发布到同一路径时只允许一方成功。请选择自己控制的本地文件系统，不依赖第三方同步盘的重命名行为。

出现 `STALE_REVIEW` 或 `PROMOTION_FAILED` 时，检查源文件与输出路径，重新执行比较。未完成的目标目录不能当作已发布版本。需要恢复时优先切回旧目录。若旧目录已移走，可用下列命令核对保留副本，确认候选摘要与收据中旧版摘要相同后，再指定该副本或重新发布到另一全新目录。

```sh
node dist/cli.js diff .any2mcp/v2/.any2mcp-release/previous --tools .any2mcp/v2
```

回滚恢复的是工具声明。不会降级应用、撤销已经发生的写入或修复目标环境。已更新的二进制可能无法匹配旧清单，需要配合相应的软件版本使用。

测试入口为 `node --test test/maintenance.test.mjs`，覆盖双向版本校验、发布中变更、并发发布、可见性边界、旧版副本回滚和 CLI 操作。
