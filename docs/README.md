# Any2MCP 文档索引

## 接入桌面软件

- macOS 应用　[从窗口生成 MCP](desktop-live.md) · [应用声明与脚本](desktop.md) · [AppKit 控件示范](native.md) · [两款开源应用实测](desktop-sources.md)
- 本机使用　[安装包](installation.md) · [连接本机模型](live-agent.md) · [跨窗口操作](live.md) · [中文试用客户端](trial.md)
- VS Code　[连续操作](live-code.md) · [学习编辑动作](editor.md) · [两步编辑](editor-chain.md) · [语言服务器](lsp.md)
- Vim　[学习文本操作](vim.md) · [组合两步编辑](vim-chain.md)

## 让 AI 操作网页

- 生成服务　[探索陌生网页](explore.md) · [操作待办清单](live-web.md) · [跨页面导航](navigation.md) · [列表和表格](collections.md) · [对话框](dialogs.md)
- 笔记应用　[重连后继续工作](persistence.md) · [切换与编辑文档](documents.md) · [QuickNotes 实测](persistence-sources.md) · [Scribble 实测](document-sources.md)
- 验收用例　[第三方网页](explore-sources.md) · [多页站点](navigation-sources.md) · [同名按钮](collection-sources.md) · [确认和取消](dialog-sources.md)

## 用示范生成任务

- 更换来源　[复用同一份示范](adapt.md) · [三种文件](adapt-desk.md) · [本机网页](adapt-web.md) · [排练室报价](adapt-demo.md)
- 教学入口　[中文工作台](teacher-ui.md) · [录制真实调用](teacher.md) · [通过 MCP 教学](studio.md) · [输入与答案示范](lesson.md)
- 工作流　[手动编排](workflows.md) · [按目标推荐](suggest.md) · [文本操作合成](synthesis.md) · [跨工具推断](generate.md) · [合并查询](branches.md)
- 自动发现　[线性查找](discover.md) · [多输入和分支](graph-discovery.md) · [候选工具目录](discover-pool.md) · [用新输入消歧](challenge.md)
- 协作范围　[限制参数来源](generate-bindings.md) · [跨软件传值策略](flow-policy.md) · [多智能体分工](teams.md) · [多任务共用工具](portfolio.md)
- 实例　[跨软件比价](quotes.md) · [票价差异消歧](observe-graph.md) · [货单运费](warehouse.md) · [周转箱调度](dispatch-graph.md) · [展牌参数核验](scoped-graph.md)

## 接入程序和已有 MCP 服务

- 工具目录　[批量发现与选择](kit.md) · [从工具库学习任务](library.md) · [本机命令行工具包](toolpacks.md)
- 命令行　[读取帮助](help.md) · [学习标准输入输出](filter.md) · [ICU 文本转换](icu.md) · [单位换算](units.md)
- Python　[接入函数](python.md) · [教学窗口](python-desk.md) · [标准库批量学习](python-library.md) · [工位费用试算](python-demo.md) · [计算引擎](python-engine.md)
- JavaScript　[从 JSDoc 生成工具](jsdoc.md) · [教学窗口](jsdoc-desk.md) · [双库实测](jsdoc-demo.md) · [静态解析](jsdoc-parse.md) · [核对文档与源码](jsdoc-reference.md)
- 模块与服务　[WebAssembly 计算](wasm.md) · [接入只读 MCP](peer.md) · [升级 MCP 插件](peer-upgrade.md)

## 处理办公文件与图片

- LibreOffice　[文本与表格](office.md) · [Calc 固定运算](calc.md) · [学习 XLSX 公式](sheet.md) · [模板教学窗口](sheet-desk.md) · [静态读取公式](sheet-read.md)
- 模板应用　[考务排班](sheet-demo.md) · [网页登记到排班](sheet-web.md) · [工具库试算](sheet-library.md)
- 文件查表　[支持的格式](dataset.md) · [用示例选列](dataset-examples.md) · [查找可连接的列](dataset-relations.md)
- 单表查询　[XLSX](xlsx.md) · [ODS](ods.md) · [SQLite 快照](sqlite.md)
- PNG 图片　[从示范学习](raster.md) · [尺寸教学窗口](image-desk.md) · [数字标签查档](raster-demo.md) · [本机读取器](raster-engine.md)

## 把网页操作学成固定工具

- 结构化查询　[站点发现](site.md) · [表格查行](table.md) · [卡片查找](cards.md) · [示范选列](table-examples.md) · [表格关系](table-relations.md)
- 表单　[跨页只读查询](search.md) · [单页多步提交](flows.md) · [跨页确认提交](journey.md)
- 计算器　[手动示范](show.md) · [从样例推断](widget.md) · [重新定位控件](relocate.md)
- 多步计算　[推断页面操作](wizard.md) · [教学窗口](wizard-desk.md) · [控件约定](wizard-dom.md) · [印刷报价](wizard-demo.md)

## 接入查询接口

- OpenAPI　[导入文档](spec.md) · [示范选接口与字段](spec-examples.md) · [数组按键查找](spec-lookup.md) · [查询关系](spec-relations.md) · [导入 REA 声明](rea.md)
- 其他来源　[JSON 查询示例](json.md) · [OpenRPC 文档](rpc.md) · [GraphQL 模式](graphql.md)

## 发布、维护与开发

- 核验　[只读回归测试](verification.md) · [写入前后独立回读](readback.md) · [识别重复写入请求](journal.md)
- 版本变化　[比较工具清单](maintenance.md) · [定位失效步骤](refresh.md) · [修复网页读取](repair.md) · [录制任务回退](recorded.md)
- 项目资料　[架构设计](design.md) · [调研与选型](research.md) · [目标与验收](roadmap.md) · [验证记录](validation.md)
