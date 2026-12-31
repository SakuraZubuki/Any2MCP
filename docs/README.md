# Any2MCP 文档索引

## 接入桌面软件

- macOS 应用　[从窗口生成 MCP](desktop/desktop-live.md) · [应用声明与脚本](desktop/desktop.md) · [AppKit 控件示范](desktop/native.md) · [两款开源应用实测](desktop/desktop-sources.md)
- 本机使用　[安装包](installation.md) · [连接本机模型](desktop/live-agent.md) · [跨窗口操作](desktop/live.md) · [中文试用客户端](desktop/trial.md)
- VS Code　[连续操作](desktop/live-code.md) · [学习编辑动作](desktop/editor.md) · [两步编辑](desktop/editor-chain.md) · [语言服务器](desktop/lsp.md)
- Vim　[学习文本操作](desktop/vim.md) · [组合两步编辑](desktop/vim-chain.md)

## 让 AI 操作网页

- 生成服务　[探索陌生网页](web/explore.md) · [操作待办清单](web/live-web.md) · [跨页面导航](web/navigation.md) · [列表和表格](web/collections.md) · [对话框](web/dialogs.md)
- 笔记应用　[重连后继续工作](web/persistence.md) · [切换与编辑文档](web/documents.md) · [QuickNotes 实测](web/persistence-sources.md) · [Scribble 实测](web/document-sources.md)
- 验收用例　[第三方网页](web/explore-sources.md) · [多页站点](web/navigation-sources.md) · [同名按钮](web/collection-sources.md) · [确认和取消](web/dialog-sources.md)

## 用示范生成任务

- 更换来源　[复用同一份示范](workflows/adapt.md) · [三种文件](workflows/adapt-desk.md) · [本机网页](workflows/adapt-web.md) · [排练室报价](workflows/adapt-demo.md)
- 教学入口　[中文工作台](workflows/teacher-ui.md) · [录制真实调用](workflows/teacher.md) · [通过 MCP 教学](workflows/studio.md) · [输入与答案示范](workflows/lesson.md)
- 工作流　[手动编排](workflows/workflows.md) · [按目标推荐](workflows/suggest.md) · [文本操作合成](workflows/synthesis.md) · [跨工具推断](workflows/generate.md) · [合并查询](workflows/branches.md)
- 自动发现　[线性查找](workflows/discover.md) · [多输入和分支](workflows/graph-discovery.md) · [候选工具目录](workflows/discover-pool.md) · [用新输入消歧](workflows/challenge.md)
- 协作范围　[限制参数来源](workflows/generate-bindings.md) · [跨软件传值策略](workflows/flow-policy.md) · [多智能体分工](workflows/teams.md) · [多任务共用工具](workflows/portfolio.md)
- 实例　[跨软件比价](workflows/quotes.md) · [票价差异消歧](workflows/observe-graph.md) · [货单运费](workflows/warehouse.md) · [周转箱调度](workflows/dispatch-graph.md) · [展牌参数核验](workflows/scoped-graph.md)

## 接入程序和已有 MCP 服务

- 工具目录　[批量发现与选择](tools/kit.md) · [从工具库学习任务](tools/library.md) · [本机命令行工具包](tools/toolpacks.md)
- 命令行　[读取帮助](tools/help.md) · [学习标准输入输出](tools/filter.md) · [ICU 文本转换](tools/icu.md) · [单位换算](tools/units.md)
- Python　[接入函数](tools/python.md) · [教学窗口](tools/python-desk.md) · [标准库批量学习](tools/python-library.md) · [工位费用试算](tools/python-demo.md) · [计算引擎](tools/python-engine.md)
- JavaScript　[从 JSDoc 生成工具](tools/jsdoc.md) · [教学窗口](tools/jsdoc-desk.md) · [双库实测](tools/jsdoc-demo.md) · [静态解析](tools/jsdoc-parse.md) · [核对文档与源码](tools/jsdoc-reference.md)
- 模块与服务　[WebAssembly 计算](tools/wasm.md) · [接入只读 MCP](tools/peer.md) · [升级 MCP 插件](tools/peer-upgrade.md)

## 处理办公文件与图片

- LibreOffice　[文本与表格](files/office.md) · [Calc 固定运算](files/calc.md) · [学习 XLSX 公式](files/sheet.md) · [模板教学窗口](files/sheet-desk.md) · [静态读取公式](files/sheet-read.md)
- 模板应用　[考务排班](files/sheet-demo.md) · [网页登记到排班](files/sheet-web.md) · [工具库试算](files/sheet-library.md)
- 文件查表　[支持的格式](files/dataset.md) · [用示例选列](files/dataset-examples.md) · [查找可连接的列](files/dataset-relations.md)
- 单表查询　[XLSX](files/xlsx.md) · [ODS](files/ods.md) · [SQLite 快照](files/sqlite.md)
- PNG 图片　[从示范学习](files/raster.md) · [尺寸教学窗口](files/image-desk.md) · [数字标签查档](files/raster-demo.md) · [本机读取器](files/raster-engine.md)

## 把网页操作学成固定工具

- 结构化查询　[站点发现](web/site.md) · [表格查行](web/table.md) · [卡片查找](web/cards.md) · [示范选列](web/table-examples.md) · [表格关系](web/table-relations.md)
- 表单　[跨页只读查询](web/search.md) · [单页多步提交](web/flows.md) · [跨页确认提交](web/journey.md)
- 计算器　[手动示范](web/show.md) · [从样例推断](web/widget.md) · [重新定位控件](web/relocate.md)
- 多步计算　[推断页面操作](web/wizard.md) · [教学窗口](web/wizard-desk.md) · [控件约定](web/wizard-dom.md) · [印刷报价](web/wizard-demo.md)

## 接入查询接口

- OpenAPI　[导入文档](api/spec.md) · [示范选接口与字段](api/spec-examples.md) · [数组按键查找](api/spec-lookup.md) · [查询关系](api/spec-relations.md) · [导入 REA 声明](api/rea.md)
- 其他来源　[JSON 查询示例](api/json.md) · [OpenRPC 文档](api/rpc.md) · [GraphQL 模式](api/graphql.md)

## 发布、维护与开发

- 核验　[只读回归测试](maintenance/verification.md) · [写入前后独立回读](maintenance/readback.md) · [识别重复写入请求](maintenance/journal.md)
- 版本变化　[比较工具清单](maintenance/maintenance.md) · [定位失效步骤](maintenance/refresh.md) · [修复网页读取](maintenance/repair.md) · [录制任务回退](maintenance/recorded.md)
- 项目资料　[架构设计](design.md) · [调研与选型](research.md) · [目标与验收](roadmap.md) · [验证记录](validation.md)
