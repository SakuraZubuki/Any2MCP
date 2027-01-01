# 调研与选型

调研日期为 2026-12-30 至 2026-12-31 UTC。以下是对一手文档、仓库和论文的比较。引用的方案没有在本机逐一部署，性能与可靠性由本项目独立测试。链接指向上游，版本会随时间变化。

## 如何识别侧栏真正打开了哪一篇

[MDN 对 aria-current 的说明](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-current)解释了当前项的语义。[QuickNotes](web/persistence.md#quicknotes-重连验证) 和 [Scribble](web/documents.md#scribble-文档切换验证) 的列表项使用普通元素和激活样式，后者还包含正文预览。只有标题、当前项标记、编辑区三者吻合时，才将该列表作为候选。两篇合成正文用于检验切换的实际含义。试验报告与运行时回读分别保留，延续 [REA 的证据设计](api/rea.md)。

[Playwright 的操作检查](https://playwright.dev/docs/actionability)可以确认元素可见、可点击且没有被遮挡。应用也可能在编辑后延迟重绘预览，使之前定位的元素失效。实测 Scribble 在正文已更新、侧栏尚未更新时可能打断下一次点击。因此生成器增加正文复读，并在真实点击前重新检查侧栏与编辑区。检测到目标变化就停止，避免在另一个元素上重试。详见[多文档验证](web/documents.md)。

## 如何让 AI 下次接着使用本地应用

[QuickNotes](web/persistence.md#quicknotes-重连验证) 在输入时更新 [localStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage)，[MDN 笔记](web/explore-sources.md) 在提交时通过 [IndexedDB 事务](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB)写入。两者都可能在用户填完正文时显示相同的文本，却需要不同的操作才会保存。测试中将编辑框变化、应用存储变化、退出并重开后可见的内容分别核对。

[Playwright BrowserContext](https://playwright.dev/docs/api/class-browsercontext#browser-context-storage-state) 提供读取本地存储和可选 IndexedDB 的接口。这里只将受支持的业务记录留在服务目录，恢复时使用单独的离线环境。临时浏览器实例限于获准的本机文件，和用户的日常浏览器没有数据往来。对无法按原样恢复的内容停止操作。后续应增加数据迁移和意外中断时恢复应用数据的实测。

## 本地多页网站如何维持一个应用会话

[Playwright 导航文档](https://playwright.dev/docs/navigations)区分导航和后续加载，提示我们在链接点击后同时核对到达文档和稳定的可见状态。[请求拦截与响应](https://playwright.dev/docs/network)允许用事先审核的本地内容响应浏览器请求。[MDN 的 sessionStorage 说明](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage)说明同源页面在同一标签页里如何保留会话数据。因此同一 MCP 连接使用同一标签页，链接只允许前往已声明文档。试验与下一次连接各建新上下文。用[两套原版站点](web/navigation.md#mdn-跨页导航验证)验证导航，另用可读回待办和确认记录的工作台检查实际操作。

## 结论

优先解决“一个人能否把可见操作交给另一个 Agent 可靠复用”。录制器、API 转换器、浏览器 MCP 都已有先例。最值得验证的组合是让同一份能力描述同时说明输入从哪里来、执行需要的授权、成功后应看到什么，以及何时停止执行。

### 模态窗口里的可用动作

[W3C 的模态对话框模式](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)要求模态框打开时底层内容不可交互。[MDN 的 dialog 说明](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog)区分普通打开、模态打开和在对话框内提交表单。原生模态状态可以通过 [`:modal`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Selectors/:modal) 识别。我们在每次观察时重算当前作用范围，只处理一层模态框。[MDN 实验](web/dialogs.md#mdn-对话框验证)表明，即使两个按钮都关闭同一弹窗，重开时的字段值也可能不同。需要独立核验后续状态。

### 让 AI 根据软件反馈自主行动

[VS Code 扩展 API](https://code.visualstudio.com/api/references/vscode-api)提供了查看当前编辑器、选择文本、列举和执行命令的入口。[扩展测试文档](https://code.visualstudio.com/api/working-with-extensions/testing-extension)介绍了在独立应用实例中运行扩展测试。我们让一次 MCP 连接持有同一份临时编辑器文档，只有候选清单内且在当前版本试用通过的变换会被暴露。

[Playwright 定位器](https://playwright.dev/docs/locators)支持按用户可见角色和标签定位。对[官方演示的 TodoMVC](https://demo.playwright.dev/todomvc/)与不同语言、控件的本地清单，先观察输入框，尝试插入不同标签，再用每行实际变化判断勾选和筛选。与 [REA](api/rea.md) 的证据分层思路一致，动作身份和可观察结果分别记录。每次连接都会重新核对应用。

[llama.cpp 服务端](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)可用于本机动作选择。早期实验使用了 [Qwen3 的 GGUF 发行版](https://huggingface.co/Qwen/Qwen3-4B-GGUF)。客户端从 MCP 获取工具，模型根据观察选择下一次调用。输出 JSON 符合格式仍可能选错输入，所以在命令结束时独立读回软件状态。

### 如何判断换了一种软件后是否仍能交付同一任务

[W3C PROV-DM](https://www.w3.org/TR/prov-dm/) 将溯源信息组织为实体、活动、参与者及其关系。结合 [REA 的声明证据](api/rea.md)，我们把“观察到了哪个来源”“哪次试算选中了哪条路线”“哪份服务实际通过了什么验证”分别保存。`adapt.json` 只用于本地对照，不宣称实现完整 PROV 标准。旧记录不能自行批准新程序。

[Python AST 文档](https://docs.python.org/3/library/ast.html)和 [Node.js VM 文档](https://nodejs.org/api/vm.html)帮助区分静态结构检查与执行。前者可读取函数和参数声明，后者的执行环境不能用作不可信代码的安全边界。故预览只检查受支持的程序结构和示例，执行需另行确认。两个真实程序库都接受了一条新的独立验收，另两次客户端调用再检查生成的组合。

[MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)定义工具发现和调用中的名称、输入与结构化结果。[stdio 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)给出由客户端拉起服务的方式。我们的[换源实验](workflows/adapt.md#排练室报价)检查新客户端可见的操作名、参数、结果、拒绝和重启行为。三次验收使用完全相同的任务示范。它没有证明未覆盖输入的行为都相同。

### 让已有电子表格参与学习

[微软的 SpreadsheetML 说明](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/working-with-formulas)区分公式 `f` 和上次计算的缓存 `v`。缓存可以省略。[XlsxWriter 的写入说明](https://xlsxwriter.readthedocs.io/working_with_formulas.html)指出，默认写入的零可以是占位值。这使“查表”和“复算”需要分开授权。旧的[数据集入口](files/dataset.md#xlsx)保留无公式约束；[计算模板](files/sheet.md)单独解析运算、提取依赖、记下缓存分歧，再使用新的示范检查列的含义。

[OpenFormula 1.3](https://docs.oasis-open.org/office/OpenDocument/v1.3/os/part4-formula/OpenDocument-v1.3-os-part4-formula.html)提供可序列化的单元格引用与函数表达式。[LibreOffice 启动参数](https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html)和 [CSV 过滤器参数](https://help.libreoffice.org/latest/en-US/text/shared/guide/csv_params.html)允许明确选择输入、导出过滤器和隔离的用户目录。由此可把经过约束的运算重建到临时表，并检查实际导出的每一格。不能仅凭程序成功退出推断结果正确。

[考务实验](files/sheet-demo.md)的两版监考规则在工作簿四行上恰好给出相同的 16 个缓存值。两版的规则差异影响 3 个考场时的结果。因此应同时保留源文件摘要、可复查的依赖图摘要、实际调用时的运算核对和独立边界示范。来源、推断与验收三者的区别沿用 [REA 证据的处理方式](api/rea.md)。

### 软件自带示例能提供多少证据

[JSDoc 的 `@example`](https://jsdoc.app/tags-example)允许在同一条注释里写多个用法，也允许带说明文字。它没有要求示例必须可运行或提供标准答案。本项目用 [Acorn 的注释和行号接口](https://github.com/acornjs/acorn/blob/master/acorn/README.md)定位材料，保留能读出字面参数和预期结果的子集。遇到需要外部状态、变量或多行准备的例子，就记录缺口。

[Lodash 的 kebabCase](https://lodash.com/docs/#kebabCase)示范不同拼法如何得到同一个名称。[Inflection 的 pluralize](https://github.com/dreamerslab/node.inflection#pluralizestr-plural)示范单词复数和可选覆盖参数。对两份固定安装文件实际核对后，我们把同名方法的不同参数签名分别处理，并要求独立验收。[源码和 README 在两处给出不同答案](tools/jsdoc.md#文档对照)，因此报告分列材料来源、行号和各自结论，验证时再单独记录程序行为。

[Node.js VM 文档](https://nodejs.org/docs/latest-v20.x/api/vm.html)明确警告不可用它执行不受信任的代码。[Worker 的运行限制](https://nodejs.org/docs/latest-v20.x/api/worker_threads.html)覆盖部分 JavaScript 引擎资源，不能约束所有外部内存。因而[执行器](../src/jsdoc/worker.ts)仅用于经过审阅的可信程序。上下文重建、时间限制和重复试验用来发现状态依赖或执行异常。

### 从可见操作检验多步假设

[Playwright 的操作条件](https://playwright.dev/docs/actionability)包括可见性、接收事件以及元素边框是否稳定。页面上按钮已经能点，并不代表计算已完成。因而在[多步学习](web/wizard.md)中，我们另行检查布局变化、字段回读、结果文字是否稳定以及是否符合样例。选择 [HTML output](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/output) 作为候选区域，符合该元素展示计算结果的用途。一个页面有多个结果时，仍需示范确定要返回哪一项。

[Playwright 的浏览器上下文](https://playwright.dev/docs/browser-contexts)将本地存储、Cookie 等会话状态分隔开。我们让每条候选序列从同一份内存 HTML 在新上下文中开始。这样做方便对照不同操作，其代价是要反复走到同一中间屏。预先限制尝试次数，超过预算就报告失败。与[REA 证据](api/rea.md)一样，保留观察来源和推断范围。在这项实验中，页面内容、逐屏布局、选中的控件位置和独立复验分别可查，未覆盖的输入仍需人工判断。

### 无需导入用户模块的函数预览

[Python AST 文档](https://docs.python.org/3/library/ast.html#ast.parse)说明了如何把源码解析为语法树，也指出语法树成功构造不保证可以正常编译。[inspect.signature](https://docs.python.org/3/library/inspect.html#inspect.signature) 对部分内置函数无法提供参数信息。本机实际尝试 `unicodedata.name` 时出现签名错误。由此采用两种发现方式，用户文件只解析支持的静态定义，标准库对选定函数检查真实签名。两条路径都在示范验收之前保留为候选。

[CPython 隔离模式](https://docs.python.org/3/using/cmdline.html#cmdoption-I)限制模块搜索路径和环境变量的影响。项目另行限制可执行的语法、运行时间和输入规模。三者都不能证明任意程序安全。[calendar.monthrange](https://docs.python.org/3/library/calendar.html#calendar.monthrange)同时返回首日的星期和天数，提供了一个可以独立核验返回值位置的案例。参见[运行器与实测范围](tools/python.md#运行器与限制)。

### 图片是输入，识别结果是待检验的观察

[W3C PNG 第三版](https://www.w3.org/TR/png-3/)规定关键数据块的顺序，允许连续的 IDAT 块，也定义了可选元数据。项目仅接收其中一个子集。先校验 CRC 和图像头，再使用 [Node.js zlib](https://nodejs.org/api/zlib.html) 的解压长度上限和实际消耗的压缩字节数，检查图像是否与声明的扫描行长度一致。[格式测试](../test/raster.test.mjs)包含拆分流、截断、尾随数据和过量解压输出。

[Tesseract 的质量指南](https://tesseract-ocr.github.io/tessdoc/ImproveQuality.html)区分页面分割模式，单行模式适用于单行输入。由此选择固定布局的合成标签，并把[程序探测](files/raster.md#程序绑定和边界)与[新样本识别](files/raster.md#未筛选样本实验)分开验收。尺寸可以由三种真实程序及图像头交叉核对，单行识别仍需另一份业务答案。固定程序和模型只能帮助复现错误，不能排除错误。

### 工具的行为说明与字段使用权限

[MCP 的工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)把工具行为标注列为可选元数据，并要求客户端对不可信服务器的标注保持不信任。[W3C ODRL 信息模型](https://www.w3.org/TR/odrl-model/)展示了如何给规则附加适用条件。这里借鉴“给一项许可附加条件”的思路，不实现 ODRL 解析器。

[独立授权策略](workflows/flow-policy.md)把“允许使用排版工具”和“允许把某一列送给标题参数”分别检查。根据实际目录和用户审阅的范围约束每次候选调用。[实测](workflows/flow-policy.md#美术馆实测)保留服务端日志，用于核对推断阶段是否已经传出了不需要的字段。实验没有验证工具内部如何使用数据。

### 如何确认两次发现是同一张依赖图

[Common Workflow Language 的工作流规范](https://www.commonwl.org/v1.2/Workflow.html#Workflow)用参数的来源说明依赖关系，也允许独立步骤交换顺序。[W3C PROV-DM](https://www.w3.org/TR/prov-dm/#term-Derivation)区分实体、使用或产出实体的活动和派生关系。它们为两个问题提供了参照。先查库存还是先查需求会影响解释吗？如果两个来源的数值相同，如何追踪到底使用了哪一个？

在[图发现](workflows/graph-discovery.md)中，一次读取可以提供多列，独立步骤的调度顺序不参与候选身份，来源列、工具指纹和每个参数连接仍保留。结合 [REA](api/rea.md) 的证据思路，先记录候选解释，再从独立会话验证。这里只借鉴表达方法。项目未实现 CWL 或 PROV 文件互操作，也没有将顺序无关推及写入流程。

### 发现跨来源连接

[Auto-Join](https://www.microsoft.com/en-us/research/publication/auto-join-joining-tables-leveraging-transformations/) 讨论两个表对同一事物使用不同表示时，如何通过转换建立连接。[WebRelate](https://www.microsoft.com/en-us/research/publication/webrelate-integrating-web-data-with-spreadsheets-using-examples/) 研究用示例连接表格与网络数据。这两类问题在书展示例里同时出现。文件的分区名需要转换大小写才能查到网页馆号，接口按馆号返回展厅名称。

[本项目的实现](workflows/discover.md)只使用用户指定的有限来源，转换来自明确批准、可真实调用的 MCP 目录。用 REA 式的来源记录区分“能解释样本”和“在部署时仍绑定原操作”。实验只衡量本机合成用例，尚未在上述论文的数据集上复现其性能。

### 一组示范怎样用于多种软件

| 一手来源 | 对本次设计的启发 | 实现与边界 |
| --- | --- | --- |
| [Microsoft Research · FlashMeta](https://www.microsoft.com/en-us/research/publication/flashmeta-a-framework-for-inductive-program-synthesis/) | 将整体示范中的约束分解给较小的合成任务 | [示范编译器](../src/generate/lesson.ts)利用人能观察到的交接值拆分问题。只在指定的有限操作中搜索，没有引入 FlashMeta 运行时 |
| [REA 证据](https://github.com/morluto/rea/blob/main/docs/getting-started/cli.md)与 [W3C PROV-DM](https://www.w3.org/TR/prov-dm/) | 记录结论的来源与派生步骤，区分观察和选择出的操作 | [报告](../src/generate/observations.ts)保留训练数量、选择的列或动作，配合原能力指纹定位。源数据另行保管 |
| [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0.html) | 文档给出操作身份与可验证的响应结构，业务列含义仍需示范 | [示范选取](api/spec-examples.md)只执行已批准的无参数对象数组 GET。先枚举唯一映射，再重新请求并验证保留行 |
| [VS Code 命令参考](https://code.visualstudio.com/api/references/commands) | 可由扩展使用命令接口，实际可用的动作还取决于安装版本 | 在临时测试实例中检查受支持的内置操作，测试文本变化，试验[两步组合](desktop/editor.md#两步编辑) |
| [MCP 工具协议](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) | 发现、调用和结果验证可以分别检查 | 用独立客户端核对工具清单，调用并比较字段。最后一行不参与消除歧义 |

[端到端示例](workflows/lesson.md)把列选择、编辑器动作选择和任务验证分开。相同的原始记录经多个界面显示仍然有共同来源，报告保留这一局限。没有覆盖的应用仍需实现相应的观察与执行接口。

### 一项工具多次使用和跨来源复验

2026-12-31 补充。以同一组示范中的两个货号为例，工具清单能说明可做什么，调用记录还需说明每个值来自哪个输入、哪一步。

| 一手资料 | 提供的线索 | 项目中的检验 |
| --- | --- | --- |
| [Microsoft PROSE](https://www.microsoft.com/en-us/research/project/prose-framework/) | 从输入输出示例约束候选程序 | 在获准工具范围内搜索，遇到两个等长的字段解释时尝试补充能区分的例子，另保留独立验收行 |
| [W3C PROV-DM](https://www.w3.org/TR/prov-dm/) | 可把活动、所用实体和派生关系分别表示 | 保留能力指纹和调用位置，区分读两次同一工具与重复引用单个结果。未引入 PROV 序列化格式 |
| [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0.html) | 响应结构与请求参数在不同对象中声明 | 显式选择用于本地匹配的字段，验证数组里的每行，不把本地键增加到请求参数 |
| [MCP 工具协议](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) | 目录、输入、结构化输出和工具提示具有各自含义 | 只读试用窗口从真实目录建表单，运行时核对结构和版本。授权由宿主独立决定 |

[REA 证据导入](api/rea.md)仍负责核对受支持的声明来源。对重复调用的推断与多来源复验可配合其他证据使用。三种价格表示共用台账，实验只证明能检测部分不一致。见[故障设计](workflows/quotes.md)。

### 从软件到候选能力

| 一手资料 | 已有能力或研究结果 | 对 Any2MCP 的决策 |
| --- | --- | --- |
| [SpreadsheetML 工作簿结构](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/structure-of-a-spreadsheetml-document) | 工作簿、工作表与关联部件分别描述数据 | [XLSX](files/dataset.md#xlsx)只解释已核验的单表结构，遇到不支持的部件就停止 |
| [LibreOffice 转换过滤器](https://help.libreoffice.org/latest/en-US/text/shared/guide/convertfilters.html) | 命令行可选择输入输出格式 | [Calc](files/calc.md)用已知模板和临时配置运行，按独立定点数预期复核结果 |
| [QUDT](https://qudt.org/pages/QUDToverviewPage.html) 与 [W3C Data Cube](https://www.w3.org/TR/vocab-data-cube/) | 可将量的种类、单位和观测值分开描述 | [任务生成](workflows/generate.md)单独记录业务确认的单位方向和观测值。借鉴建模思路，当前不导入本体或 RDF |
| [W3C · Labeling Controls](https://www.w3.org/WAI/tutorials/forms/labels/) | 可访问标签能表达输入框用途 | [重新定位](web/relocate.md)同时检查标签、类型和限制。出现重复匹配就暂停，再以原任务样例验证业务结果 |
| [NIST · SI Appendix B.8](https://www.nist.gov/pml/special-publication-811/nist-guide-si-appendix-b-conversion-factors/nist-guide-si-appendix-b8) | 采用按单位排列的换算表核对量纲和系数 | [系统单位换算](tools/units.md)限定方向和输入域，独立核对安装环境的行为 |
| [MCP · Lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) | 初始化时交换服务标识、版本和能力 | [插件升级](tools/peer-upgrade.md)检查新旧服务身份、接口、执行样例及工作流结果 |
| [Ringer · Web Automation by Demonstration](https://www.microsoft.com/en-us/research/publication/ringer-web-automation-demonstration/) | 从用户层面的动作学习网页自动化 | [计算页录制](web/show.md)采集有明确意图的按钮和结果选择，每组另开页面复验。普通调用检查文档和布局摘要，已验证在授权下迁移到换序页面 |
| [Playwright 的页面绑定](https://playwright.dev/docs/api/class-page#page-expose-binding) 与 [MCP 结构化结果](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#structured-content) | 通过页面调用本机函数，可从工具获得结构化结果 | [中文工作台](workflows/teacher.md#用展馆目录试一次)只让新建的离线上下文主页面连接固定 stdio 会话，示范结果取自实际调用 |
| [语言服务器协议](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) | 通过初始化协商能力并请求文档操作 | [VS Code 语言服务](desktop/lsp.md)在内存文档上试运行，按语言与安装版本固定绑定 |
| [ICU Transforms](https://unicode-org.github.io/icu/userguide/transforms/general/) | 转换通过标识符指定，转写可能损失信息 | [文字处理](tools/icu.md)分开报告已注册、已支持和实际验证的转换数量 |
| [MCP 资源](https://modelcontextprotocol.io/specification/2025-11-25/server/resources) 和 [MCP 提示词](https://modelcontextprotocol.io/specification/2025-11-25/server/prompts) | 客户端可按需读取上下文，用户可选择提示词 | [学习服务](workflows/studio.md)按来源分组，只保留五个固定工具和三个不执行操作的提示词 |
| [MCP 工具](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) | 列举操作、输入输出 Schema、能力注解和结构化响应 | [插件接入](tools/peer.md)将声明与独立验证分开，只使用本地授权的入口和方法 |
| [Microsoft Research 对示例编程的介绍](https://www.microsoft.com/en-us/research/publication/shaping-the-future-with-sumit-gulwani/) | 输入输出实例可以表达编程意图 | [运费实验](tools/library.md)增加相邻操作间实际传递的值作为约束，用最终留出行检测错误选择 |
| [OpenRPC](https://spec.open-rpc.org/) 与 [JSON-RPC 参数](https://www.jsonrpc.org/specification#parameter_structures) | 调用可使用按名对象或按位置数组 | [本机 RPC](api/rpc.md)逐项绑定方法与参数结构。变更传参方式时要求重新确认 |
| [WebAssembly 模块实例化](https://webassembly.github.io/spec/core/exec/modules.html) | 实例化涉及导入、初始化与启动 | [计算模块](tools/wasm.md)仅保留小型无导入函数，重建实例并独立核对实参顺序 |
| [MCP 工具枚举与调用](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) | 工具清单与调用结果分离 | [学习服务](workflows/studio.md)固定五项操作，生成结果各有独立配置，实际协议兼容性按本项目 SDK 验证 |
| [W3C PROV-DM 5.2.2](https://www.w3.org/TR/prov-dm/#term-revision) 与 [W3C 表格数据模型](https://www.w3.org/TR/tabular-data-model/#tables) | 前者说明版本间的派生关系，后者强调列顺序的意义 | [多任务维护](workflows/portfolio.md)记录前版、依赖与验证证据。替换快照需复核规范化列名、次序和映射 |
| [WHATWG 关联列表](https://html.spec.whatwg.org/multipage/grouping-content.html#the-dl-element) | `dt` 与 `dd` 可以组织成组的名称与值 | [卡片识别](web/site.md#卡片结构与排查)只接受每组一名一值且同级记录结构一致的子集 |
| [Python sqlite3](https://docs.python.org/3/library/sqlite3.html#sqlite3.Connection.deserialize) 和 [SQLite PRAGMA](https://www.sqlite.org/pragma.html#pragma_query_only) | 内存反序列化和只读检查 | [SQLite 适配器](files/sqlite.md)只接收受审离线字节，采用固定查询和长度限制 |
| [W3C 表格教程](https://www.w3.org/WAI/tutorials/tables/) | 表头和标题描述行列关系 | 在可见表格中优先查找标识列，再检查实际唯一性。多种键均可行时报告歧义 |
| [W3C PROV 数据模型](https://www.w3.org/TR/prov-dm/) | 显式区分实体、活动与派生关系 | 保留原版本摘要、步骤依赖、重学轮次和核验结果。这里使用本项目自己的 JSON 格式 |
| [CSV Parse 同步 API](https://csv.js.org/parse/api/sync/) 与 [EPA AQS 计量单位表](https://aqs.epa.gov/aqsweb/documents/codetables/units.html) | 字符串解析及可对照的公开代码表 | 保留编号前导零和带换行的字段。按文件摘要授予精确读权限，运行时重新核对 |
| [Vim 启动参数](https://vimhelp.org/starting.txt.html) | 提供不读初始化文件、禁用插件和静默批处理等参数 | 组合固定参数、独立输入管道和运行后状态核验。只试验允许列表中的内置操作 |
| [Microsoft Research · 从电子表格样例合成文本程序](https://www.microsoft.com/en-us/research/publication/automating-string-processing-spreadsheets-using-input-output-examples/) | 从输入输出示例约束搜索空间，多个程序可能一致 | 在有限工具集合中按步骤数尝试字段映射，保留可能的歧义，末条样例独立复验 |
| [VS Code 扩展测试](https://code.visualstudio.com/api/working-with-extensions/testing-extension) | 在扩展开发宿主内运行集成测试，可指定扩展目录和测试入口 | 以临时目录启动正式版，限定内置编辑命令，对未保存的测试文本取实际结果 |
| [GraphQL 查询和变量](https://graphql.org/learn/queries/) | 查询文档固定选择字段，变量另行传递 | 从受信任 SDL 静态编译查询和变量映射，逐项报告不支持的字段 |
| [MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) | 列举、调用、输入输出 Schema 和工具注解 | 搜索限本项目自己的受控进程。核对清单指纹、工具结构和只读标记，注解本身不提供授权 |
| [REA · Evidence](https://github.com/morluto/rea/blob/main/docs/getting-started/cli.md) | CLI 和 MCP 共用证据契约，支持保留来源、局限与覆盖范围 | 每项能力保留证据、未知项和版本。使用小型本地格式，按证据类型逐项接入 |
| [REA · API contracts](https://github.com/morluto/rea/blob/main/docs/api-contracts.md) | 离线读取操作声明、来源指针和覆盖情况 | [实测版本 7.2.0](api/rea.md)。核对文档字节、条目和支持范围，从原文产生工具 |
| [REA · Agent environments](https://github.com/morluto/rea/blob/main/docs/agent-environments.md) | 从录制生成 MCP 工具，本地状态或回放回答请求，记录不足时限制写入 | 将模拟验证和真实调用分别统计，拒绝把回放成功当成原应用执行成功 |
| [REA · 环境评估](https://rea.tools/guides/rl-environments/) | 启动检查、任务得分和与原应用的一致性是不同问题 | 端到端测试由独立观察者读取真实目标状态 |
| [LibreOffice 启动参数](https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html) 与 [过滤器表](https://help.libreoffice.org/latest/en-US/text/shared/guide/convertfilters.html) | 官方参数指定临时用户目录、输出目录和转换过滤器 | 结合安装目录的注册表和真实导出结果，按模块验证操作，运行时不接收可执行命令或文件路径 |
| [Apple AppKit · NSControl.sendAction](https://developer.apple.com/documentation/appkit/nscontrol/sendaction%28_%3Ato%3A%29) | 通过控件和指定接收者执行目标动作 | 在独立进程对自有测试面板排列输入并逐个触发候选按钮，控件树也参与版本复查 |
| [CLI-Anything · HARNESS](https://github.com/HKUDS/CLI-Anything/blob/main/cli-anything-plugin/HARNESS.md) | 分析软件、设计命令、包装实际后端、运行测试 | 保留真正的后端，把 MCP 与执行逻辑解耦 |
| [Agent Process](https://github.com/InlineManual/agentprocess) | 参数化网页流程并交给支持 WebMCP 的助手复用 | 先做一个可解释的表单示范，用户明确选择成功信号 |
| [Workflow Use](https://github.com/browser-use/workflow-use) | 录制、参数化、确定性执行与模型回退 | 学习与执行分离。写入失败后由人核对，不自动重放 |
| [Chrome DevTools Recorder](https://developer.chrome.com/docs/devtools/recorder/reference) | 编辑、重放和导出用户流 | 后续可导入精简动作。当前避免保存原始轨迹与输入值 |
| [Agent Workflow Memory](https://arxiv.org/abs/2409.07429) | 从过往轨迹抽象可复用流程 | 再用未示范的输入评估泛化。单次观察无法推出完整字段范围 |

### 从候选能力到可调用工具

| 一手资料 | 可借鉴的机制 | 实施取舍 |
| --- | --- | --- |
| [MCP 架构](https://modelcontextprotocol.io/specification/2025-11-25/architecture/index) | 一个宿主管理多份客户端，每个客户端连接一个服务 | 协调器为每个角色建立单独连接，审核跨角色字段传递，并用角色配置限定工具范围 |
| [MCP Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) 与 [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | 工具枚举、输入输出契约与结构化结果 | 使用 SDK 客户端跨进程调用，固定依赖版本，测试真实协商结果 |
| [MCP Tools 当前版](https://modelcontextprotocol.io/specification/latest/server/tools) | 非幂等调用响应丢失后，重复调用可能再次产生副作用 | 运行时明确区分执行前拒绝、写入后结果未知与已确认 |
| [WebMCP 草案](https://webmachinelearning.github.io/webmcp/) | 站点主动向浏览器代理提供业务动作 | 站点声明是未来的优先来源之一。首版使用通用 stdio MCP 接口 |
| [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html) | operationId、parameters 和响应 schema | 仅导入可完整解释的操作子集，拒绝静默忽略契约约束 |
| [FastAPI 的响应模型](https://fastapi.tiangolo.com/tutorial/response-model/) | 通过响应类型生成接口文档并检查返回值 | 用同一软件的真实文档和实时结果检验编译器，区分文档可表达的内容与当前导入实现的支持范围 |
| [JSON Server 1.0.0-beta.3](https://raw.githubusercontent.com/typicode/json-server/v1.0.0-beta.3/README.md) 与 [RFC 6901](https://www.rfc-editor.org/rfc/rfc6901.html) | 数字分页参数与 JSON 文档字段路径 | 从输入输出列对齐推断具名嵌套属性，分页参数由用户指定，页间检查主键和总量 |
| [FastMCP · OpenAPI](https://gofastmcp.com/docs/integrations/openapi) | 从 OpenAPI 生成工具，支持选择和映射操作 | 完整的协议转换已有成熟路线。这里验证多来源统一表示及组合 |
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) 与 [BrowserMCP](https://github.com/jackwener/BrowserMCP) | 页面操作、可访问性结构和站点适配器 | 对外呈现命名任务，隐藏页面操作细节，避免把通用脚本执行暴露给客户端 |
| [Playwright Locators](https://playwright.dev/docs/locators)、[Codegen](https://playwright.dev/docs/codegen) 和 [ARIA 快照](https://playwright.dev/docs/aria-snapshots) | 用户可见语义、生成动作、检查页面结构 | 名称与控件类型共同确定目标。控件重排可容忍，歧义或表单约束变化要停下 |
| [Pandoc 手册](https://pandoc.org/MANUAL.html) | 通过格式列表发现读写器，支持通过标准输入输出转换文本 | 枚举候选格式后逐个实测，限定纯文本输出并启用 sandbox 选项。禁用滤镜、路径和外部引擎参数 |
| [mcpo](https://github.com/open-webui/mcpo) | 将 MCP 服务反向暴露为 OpenAPI | 暂缓加入网关。先验证业务输入输出能否跨工具传递 |

### 如何证明确实完成

[WebArena](https://arxiv.org/abs/2307.13854) 采用可控网页环境与功能结果评估。[OSWorld](https://arxiv.org/abs/2404.07972) 把跨应用工作流和基于执行的检查纳入桌面评估。[BrowserGym](https://github.com/ServiceNow/BrowserGym) 为网页任务提供统一的环境接口。我们以这些工作为评测设计参考，不直接比较论文分数。

1. 准备两个独立本地服务，记录初始状态，学习一个写入动作和一个只读操作。
2. 用独立进程枚举并调用工具，将只读结果交给写入工具。每个输入使用新值。
3. 在未参加工具实现的测试端读回最终状态，分别统计正确结果、遗漏、重复、误报成功和无授权写入。
4. 注入字段变化与结果丢失，确认不会把失败当成功。记录一次动作究竟产生几次写入。
5. 生成物不应包含示范值、Cookie、原始响应或个人浏览配置。将来引入模型时再测 token、延迟和跨版本修复率。

## 包含与排除

- 近期优先让用户看懂和复核生成物。只处理获授权的演示、测试软件和文档化接口。网页文本作为数据处理，不作为改变权限或运行任意代码的指令。
- 能力清单直接供通用运行时读取。每个工具一个独立代码仓库会重复引入构建和更新成本。
- REA 属于可选证据来源。首版不安装分析引擎。v0.3 可导入指定版本的离线声明证据，没有打包 REA。扩大集成前仍需对版本、证据来源、导入字段与[第三方许可](https://github.com/morluto/rea/blob/main/THIRD_PARTY_NOTICES.md)单独核对。
- 仍需实测的核心假设包括普通用户首次学习耗时、真实软件升级后的失效率，以及插件共享能否做到不携带私人数据。
