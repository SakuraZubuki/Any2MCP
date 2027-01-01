# Any2MCP 本地安装包

安装包包含交互向导、CLI 及 macOS、Linux 界面桥。先用[四行 CSV](#从三组示范生成第一个查表工具)验证安装，无需浏览器、模型或额外软件。

## 构建和安装

准备 Node.js 20.19+ 和 npm。已有可信 `.tgz` 时可直接安装。自行打包时，在源码仓库依次运行 `npm ci --ignore-scripts` 和 `npm run pack:local`。后者报告本地包的绝对路径和 SHA-256，不上传。

在使用 CLI 的项目目录安装，替换下方文件路径。首次安装需要 npm 依赖源或完整缓存。

```sh
npm install --ignore-scripts --no-audit --no-fund /path/to/any2mcp-version-digest.tgz
CLI=./node_modules/.bin/any2mcp
"$CLI" --version
"$CLI" --help
```

**升级时**，保留旧项目、服务目录及其源文件。在新目录安装新版包，核对版本并用下面的样例复验，再切换客户端配置。配置含绝对路径，安装不会改动客户端。下文沿用 `CLI` 变量，每次生成请用新目录。文中的 `docs/` 和 `examples/` 路径均相对于同版本源码仓库，安装包只附本指南。

## 用自己的 Agent 开发业务工具

**让 Agent 从公开命令学习**　当目标软件能列出记录、每次新增一条记录时，可以省去 `adapter.mjs`。在隔离环境选择可信程序，可附加 `--guide usage.txt` 提供已核对的公开命令说明。帮助文本中的退格等控制字符会显示为 `\u{8}` 等转义文本。以下使用 Linux 上的 Calibre。

```sh
"$CLI" app-kit inspect /usr/bin/calibredb --out .any2mcp/program
```

把返回的 `author.json` 接入 Agent。请它用 `a2m_catalog` 查看程序，用 `a2m_draft` 提议一个动作，包含列表查询 `read` 和 3 至 12 组变化的合成参数 `args` 与对应的命令参数 `argv`。命令参数都省略程序名。`format` 为 `json` 时列表须为 JSON 数组，并指定唯一稳定的 `idField`。为 `lines` 时省略 `idField`，每行一项且不重复。前两步都不会启动程序。`read` 仅供内部核验。用户还需要查询工具时，应在草案中另填 `lookup` 的名称、说明和允许公开的字段。保存后检查 `proposedTools`，其中 `lookup` 为 `null` 表示没有申请公开查询。仍须单独批准、发布才能调用。把草案路径赋给 `RECIPE`，预览将执行的命令。

对逐行输出 JSON 数组的程序，可用 `format: "json-pages"` 和整数 `pages` 指定 1 至 366 行，空数组也占一行。记录 ID 必须跨行唯一。

每个变量占一个完整参数，允许 `project:` 或 `--title=` 一类固定前缀。`text` 最多 160 个字符，以字母或数字开头，后面可有中文、字母、数字、组合标记、空格和 `._()-`，不允许尾随空格。`id` 最多 96 个 ASCII 字符，以字母或数字开头，后面可有字母、数字和 `_.-`。

```sh
"$CLI" app-kit record "$RECIPE" --out .any2mcp/learned-app
```

如果每条命令都有同一个独立的配置文件路径，可在预览和确认时都加 `--pin-file /absolute/path/app.conf`。只选一个不含敏感内容、使用真实绝对路径、禁止组和其他用户写入的普通文件，最大 256 KiB。程序记录路径和摘要，每次执行前复核。其他配置、文件引用和外部进程仍须自行隔离。

逐条核对程序、路径、查询确实只读、写入仅影响测试数据。**确认后会真实写入，示范不会回滚**。工作目录和 HOME 指向新目录中的 `state`，程序仍有当前用户的权限。仅在隔离环境中试用。把预览的 `approval` 赋给 `APPROVAL`。

```sh
"$CLI" app-kit record "$RECIPE" --out .any2mcp/learned-app --approve "$APPROVAL" --confirm-trials
"$CLI" app-kit build .any2mcp/learned-app
```

新增示范前后各读两次，要求只增加一条可核对的记录。最后一组仅验证映射。列表上限为 2048 条和 512 KiB。可用最后一条命令直接生成业务服务，或将录制后的 `author.json` 交给 Agent 自定义工具名和参数名。写入审批见下文，目录换成 `.any2mcp/learned-app`。

**从固定目录追加文件**　有些程序可以接收一个绝对路径，再按追加顺序逐行列出完整路径。在草案中填 `format: "lines"`、`fileDirectory`（真实绝对目录，不含末尾斜杠）及唯一一个 `id` 或 `text` 参数。用 `action.allowed` 枚举 3 至 64 个文件名，含未用于示范的文件。示范的 `args` 和业务调用只给文件名。写入命令中的路径可以是固定命令后的一个参数，也可以是 `--选项名=完整路径` 形态的英文长选项。查询须只返回这批文件的完整路径，一行一项，不能重复。空列表接受零字节或单个换行。普通 `lines` 仍拒绝空行。

操作者在两次 `record` 时用 `--pin-inputs` 选定同一目录。仅使用非敏感、非空的普通文件，合计不超过 32 MiB，不能是链接或允许组和其他用户写入。命令执行前逐项核对选定文件的路径与摘要。请审查预览里的 `binary.inputs`、`read` 和全部写入参数。每次新增必须出现在列表末尾，原有项目与顺序须保持不变。

需要事先运行的应用可在两次 `record` 都加 `--prepare-home`。首次预览会独占创建工作区和空的 `state` 目录，返回 `binary.home.path`。操作者用该目录作为隔离应用的 HOME，确认就绪后再批准录制。程序不会自行启动后台服务，也不会接管已登录的桌面会话。目录身份变更会使审批失效，试写中断后须用新的工作区。以下命令适用于已授权查询的草案，`INPUTS` 是已核对的绝对目录。

```sh
"$CLI" app-kit record "$RECIPE" --out .any2mcp/queue --pin-inputs "$INPUTS" --prepare-home
# Start the isolated app with HOME set to the returned binary.home.path before approval.
"$CLI" app-kit record "$RECIPE" --out .any2mcp/queue --pin-inputs "$INPUTS" --prepare-home --approve "$APPROVAL" --confirm-trials --confirm-lookup
```

**核对原生 JSON**　如果程序返回单个 JSON 数组，记录 ID 取自业务字段，或程序会给旧记录重新编号，可在 `idField` 旁声明 `readback`。下例直接读取 Timewarrior 的导出。示范中的 `start` 是 UTC 输入，实际 ID 取自紧凑时间戳列 `start`。

```json
{
  "idField": "start",
  "readback": {
    "keyInput": "start",
    "single": ["tags"],
    "ordinal": { "column": "id", "order": "descending" },
    "count": ["get", "dom.tracked.count", ":yes"]
  }
}
```

四项可按需选用，限 `format: "json"`，不能同时分组查询或修改已有记录。

- `keyInput` 允许一个 `id` 或带时间窗的 `utc` 参数绑定唯一字符串 ID。时间键须为 `YYYYMMDDTHHmmssZ`。启用查询时须在 `lookup.fields` 中列出该参数。试写前核对整批键与已有记录没有冲突，示范和留样都须吻合。
- `single` 指明每条记录都只有一个非空字符串的数组列。空数组、多值或改为标量都会停止执行。
- `ordinal` 仅适用于按字符串 ID 严格升序返回的数组。逐行核对整数序号为 1 到 N（`ascending`）或 N 到 1（`descending`），再比较其余字段。不能忽略任意变化列。
- `count` 会用同一程序执行额外的固定查询，须只输出行数。请单独核对命令只读、统计范围与列表一致，使用 `--pin-file` 时此命令也要包含该路径。两次读取都要通过，数量相等仍不能排除查询漏项。

**时间参数**　对 JSON 记录，可声明 `"timeWindow":{"from":"2030-05-01T00:00:00Z","until":"2030-06-01T00:00:00Z","rejectOverlap":true}`。声明一个 `utc` 字段，按整秒给出 UTC 开始时间。可加一个 `minutes` 字段，用十进制字符串表示 1 至 1440 分钟。示范可用时长或算出的结束时间。参数和回读分别学习 ISO UTC、`YYYYMMDDTHHmmssZ` 或 UTC 的 `YYYY-MM-DD HH:mm[:ss]`。JSON 回读还可用 Unix 秒或毫秒的整数值，须精确到整秒。单位由多组示范唯一确定，保留样本独立验证。数字字符串不作时间戳处理。只支持整分的程序会拒绝非零秒。

你要核对只读查询覆盖整个时间窗，包括跨边界的日程。开始时间含下界、不含上界，结束不得晚于上界。可选的 `rejectOverlap` 要求时长和空的训练集合，在所有获准列表内检查重叠，允许首尾相接。审批后执行前再读一次。查询漏项和最后一次检查后来自其他进程的并发写入仍可能导致冲突。

**按歌单、项目等划分记录**　`read` 通常只含固定参数。要核对多个集合，可从第二个参数开始放一个 `{"scope":"mix"}`，并把 `action.allowed.mix` 限定为 2 至 6 个名称。每个名称至少示范一次。先核对预览列出的所有 `scope.reads`，它们都会执行。每次写入前后分别对所有获准列表读取两轮，要求只有目标列表增加一项，其他列表完全不变。行列表允许不同列表有同一条记录，单个列表内必须唯一。总行数和总字节数限制不变。

例如任务系统可用 `{"scope":"project","prefix":"project.is:"}`。JSON 行要有与列表名一致的字段，默认与 `scope` 同名，或用 `column` 声明实际列名。ID 在获准列表之间须唯一。禁止直接修改归属字段。验证只覆盖这些查询返回的数据。

录制后，让开发用 MCP 按 `a2m_catalog` 的示范提供所有字段，在 `tools` 的目标工具上加 `"scopeValue":"Liked"`，即可固定歌单。此工具的调用者只传曲目和 `requestId`。若希望服务只能执行这一操作，就只列这一个工具并省略 `include`。固定值只约束该工具，另行发布的查询仍按其自身授权读取所有获准列表。

**可选的查询与修改**　让 Agent 在草案中给出 `lookup` 的名称、描述和允许查看的逻辑字段 `fields`。确认录制时须另加 `--confirm-lookup`。直接构建会发布全部已录制能力。要给另一个 Agent 单独生成只读服务，让开发端用 `{"tools":[],"include":"lookup"}` 调用 `a2m_plan` 和 `a2m_publish`。省略 `include` 只发布 `tools` 指定的新增操作，`lookup_and_edit` 同时启用查询与修改。持有查询服务配置的客户端都能看到符合条件的记录 ID、所选字段和版本。`where` 按字段精确匹配，`offset` 从零开始，`limit` 最大 50。单次查询不另行审批。

对 JSON 列表可再声明 `edit`，指定一个可见字段 `field`，按新增顺序逐项提供新值 `value` 和命令参数 `argv`。每个命令用一个 `{"recordId":true}` 标出实际 ID 位置。录制先新增再修改这些样本。运行时把查询返回的 `recordId` 和 `revision` 连同 `value`、`requestId` 交给修改工具。审批会列出当前记录和命令。版本过期时报 `APP_KIT_STALE_RECORD`，请重新查询并审阅。改后核对列表中只有目标字段变化，无法核验查询没有返回的字段。同一工作区一次只允许一个客户端写入，遇到 `APP_KIT_BUSY` 先检查其他客户端。其他程序仍可能同时修改数据。

**先用模拟应用练习**

```sh
"$CLI" app-kit init --demo --out .any2mcp/app-demo
```

把输出的 `author.json` 接到自己的 MCP 客户端。可以把下面这项任务交给 Agent。

> 用 a2m_catalog 检查操作和样例。只选“加入歌单”，生成 save_to_mix，歌曲参数叫 song，歌单参数叫 mix。用所有样例调用 a2m_plan，先让我核对字段对应关系，确认后用同一组输入调用 a2m_publish。

将返回的 `mcp.json` 用作业务服务。开发服务只能看示范、推断、发布。业务服务只提供选中的操作。无需模型时，`"$CLI" app-kit build .any2mcp/app-demo` 按 `lesson.json` 生成收藏歌曲、加入歌单、创建快速会议记录、预约会议记录四项工具。示例只写本地文件，不访问外部账号。

**写入与核对**　首次调用必须带独立的 `requestId`（16 至 96 位字母、数字、下划线或连字符）。例如用 `save_to_mix` 将 `song589` 加入 `cloudy` 时，先拿到 `approval_required` 和 `request` 摘要。检查适配器代码，替换下方摘要，在客户端之外核对动作、参数和适配器摘要，决定是否执行第二行。

```sh
"$CLI" app-kit review .any2mcp/app-demo "$REQUEST"
"$CLI" app-kit review .any2mcp/app-demo "$REQUEST" --confirm-write
```

再用相同请求调用。已存在则跳过，否则执行一次并独立读取记录。`prior_confirmation` 是上一次的凭据。遇到 `APP_KIT_OUTCOME_UNKNOWN` 时先在应用里查证，不要换 ID 重试。请求内容写入工作区，示范会交给模型，只使用非敏感数据。能直接操作终端的 Agent 也可运行审批命令，需将审批留给操作者。

**换成自己的软件**　用 `"$CLI" app-kit init --out .any2mcp/my-app`。macOS 可附加 `--app /path/to/MyApp.app` 读取声明，版本变化后要重新核对。链接注册信息只供参考。参照示例目录填写以下文件，然后重启开发服务。

- `catalog.json` 填应用、版本、动作、字段和每个动作 3 至 12 组按序的 `args` 与独立回读 `observed`。字段为字符串，支持 `id`、`text`、`utc`（UTC 到秒，以 Z 结尾）、`minutes`（1 至 1440）。每个输入列都要有变化。最后一组只做验证，其余样本须能唯一确定一一对应的参数。当前只学习同值映射，单位转换和界面操作由适配器负责。
- `adapter.mjs` 是操作者审阅的本地单文件 ESM 模块，拥有当前用户的系统权限。只使用可信代码和内置模块。`read({root,action,args,requestId})` 从目标读取并返回 `{id,fields}` 或明确不存在时的 `null`，无法确认时抛错。`write` 接受相同参数，只执行一次已授权动作。不要把账号凭据写进样本、代码或 MCP 参数。
- `lesson.json` 供 CLI 构建，也可由 Agent 直接提交 `tools` 数组。每项含工具名 `name`、可选动作 `action` 和按示范顺序给出的 `inputs`。发布目录的 `report.json` 列出输入绑定与证据摘要。发布不执行适配器，运行结果单独记录。

源码仓库中 `examples/app-kit/tmeet.mjs` 演示用[腾讯会议官方 CLI](https://cloud.tencent.com/document/product/1095/133827)预约未来的普通会议并按 ID 查询。只保留 `schedule_meeting`，参考演示中的 `subject`、`start_time`、`duration`，改用自己的非敏感示范和真实动作说明。手动核对程序路径、摘要和登录账号。`examples/app-kit/ncm.mjs` 是关闭的[网易云歌单](https://github.com/NetEase/skills)模板，仍需依据已授权客户端的帮助和脱敏输出实现账号、歌单成员和添加操作的映射。均只做了离线模拟测试。

## 从软件窗口学习业务工具

准备[Linux 窗口镜像](#从-linux-窗口生成工具) `IMAGE`。这里只用可信、可丢弃的空窗口和合成数据。预览会启动程序，控件标题会提供给 Agent，目录不提供字段值。

```sh
"$CLI" app-kit window /usr/bin/mousepad --linux-image "$IMAGE" --confirm-open --out .any2mcp/window-studio
```

检查预览。若显示 `clock`，请核对它指向的只读标签。仅在隔离 Linux 镜像的单一空白多行编辑框中，两次启动的时刻不同、标签均与系统时间吻合、其余内容和控件均一致时，才将时钟读数排除在任务输出和跨进程比对之外。标签位置和标识仍绑定审批。时钟消失、正文非空或多出控件时，原审批无法继续使用。更换 Linux 窗口桥后需重新录制。

**启动后没有空白正文**　如果软件默认显示欢迎页或帮助，先核对它的公开启动参数。以下入口仅限可信的隔离 Linux 镜像。`file` 独占创建容器内的空文件 `/run/any2mcp/Untitled.txt`。若原生程序的系统登记参数恰为 `-b %U`，启动时只加固定的 `-b` 和该文件名。其余支持的程序只接收文件名。`new` 在全新的临时主目录中建立空目录 `.config/<程序名>`，只传入 `--new`。两者均不接受用户路径、额外启动参数、`--menu` 或 `--selection-text`。

```sh
docker build --target blank -t any2mcp-blank:0.75 - < examples/desktop-live/Dockerfile
BLANK=$(docker image inspect --format '{{.Id}}' any2mcp-blank:0.75)
"$CLI" app-kit window /usr/bin/kwrite --linux-image "$BLANK" --blank-document file --confirm-open --out .any2mcp/document-studio
"$CLI" app-kit window /usr/bin/xpad --linux-image "$BLANK" --blank-document new --confirm-open --out .any2mcp/note-studio
```

0.78 在 `file` 模式下还支持由系统拥有、使用无参数 `/usr/bin/python3` 解释器的已登记脚本。程序和解释器的摘要随镜像固定，运行时核对进程、可执行文件和完整参数。`analyze` 和宿主启动仍只支持原生 ELF。以下两个示例分别覆盖 `-b` 和 Python 入口。

```sh
docker build --target transfer -t any2mcp-transfer:0.78 - < examples/desktop-live/Dockerfile
TRANSFER=$(docker image inspect --format '{{.Id}}' any2mcp-transfer:0.78)
"$CLI" app-kit window /usr/bin/kate --linux-image "$TRANSFER" --blank-document file --confirm-open --out .any2mcp/kate-studio
"$CLI" app-kit window /usr/bin/apostrophe --linux-image "$TRANSFER" --blank-document file --confirm-open --out .any2mcp/apostrophe-studio
```

每次只允许向一个初始为空的多行正文框写一次。把相应的 `author.json` 交给 Agent，用 `compose` 和 `repeat: true` 提交示范。审阅 `record-window` 输出中的 `startup`、`launch`（如有）、镜像和正文控件。仅在临时窗口拟稿，关闭后不会保留便签或文件。需要保留文本时，在同一 MCP 连接中取回 `live://session/export/txt`。

**绘图区的纯文本草稿**　对于正文没有标准文本接口的 GTK 编辑器，可单独尝试下列预览。`EDIT` 必须是装有 AbiWord、GTK 3 和 Python GTK 绑定的隔离镜像 ID。预览只检查结构。不能与 `--menu` 合用。

```sh
"$CLI" app-kit window /usr/bin/abiword --linux-image "$EDIT" --selection-text --confirm-open --out .any2mcp/selection-studio
```

该选项只支持 `compose` 和 `repeat: true`。核对 `selection` 中的正文、Edit → Select All、Paste 与 Copy 路径，Cut、Undo、Redo 只检查状态。授权后每份草稿启动独立的断网容器。先全选确认没有已有选区和可撤销内容，粘贴纯文本后清空来源，再全选复制。X11 主选区、重新复制出的文本和目标正文必须一致。窗口关闭后草稿丢弃，使用导出资源保留结果。无法操作宿主机剪贴板或现有文档。

把返回的 `author.json` 交给你的 Agent。可以这样描述任务。

> 用 a2m_catalog 查找正文框。创建 invite，参数 topic 和 host。训练用 Launch、Ivy 和 Design、Sam，留出 Roadmap、Lee。每份期望正文两行，第一行为 Topic 后跟一个空格和主题，第二行为 Host 后跟一个空格和主持人。把正文框的工具名填到 compose，设置 repeat 为 true。用 a2m_plan 检查模板，用 a2m_draft 保存并返回文件路径。

也可以只给输入和期望输出让系统推荐控件，指定 `search` 限定候选，或在每组训练里写 `steps` 指定操作顺序。三种方式和 `compose` 互斥。参数均为字符串。模板每个参数只替换一次，值不换行。整数范围控件只演示整数时只接受规范整数字符串。手写 `steps` 时可用 `integerRange` 为所有参数指定一个整数闭区间。训练、留样和调用都要求十进制整数字符串，拒绝前导零、正号、负零和越界值。

把草案路径赋给 `DRAFT`，先单独执行第一行。核对程序、镜像、可操作的控件、样本和目标路径后，把 `approval` 赋给 `APPROVAL` 再执行第二行。

```sh
"$CLI" app-kit record-window "$DRAFT" --out .any2mcp/window-service
"$CLI" app-kit record-window "$DRAFT" --out .any2mcp/window-service \
  --approve "$APPROVAL" --confirm-open --confirm-edit --confirm-trials
```

将输出的 `mcp.json` 接入客户端，试用 `desktop_task_invite` 和 `desktop_read`。本次授权允许反复启动和编辑测试窗口，后续业务调用不会逐次请求确认。仅用于可安全重复的操作，不能用于真实发送邀请、会议预约或支付。

### 从对话框向主窗口表格添加一行

以下示例在隔离 Linux 镜像中运行 Gpick。适用于主窗口有一张空表，菜单直接打开同一进程的非模态 GTK 对话框，填一个空白文本框并按一次按钮后，对话框仍打开且表格恰好多出一行的情况。

```sh
docker build --target tables -t any2mcp-tables:0.76 - < examples/desktop-live/Dockerfile
TABLES=$(docker image inspect --format '{{.Id}}' any2mcp-tables:0.76)
"$CLI" app-kit window /usr/bin/gpick --linux-image "$TABLES" --menu Tools --confirm-open --out .any2mcp/color-menu
```

将 `author.json` 交给 Agent，让它查看 `dialogItems` 并建议一条菜单路径。预览只读取标题。以下命令会在每次预览启动时实际激活指定菜单项，请先确认它在临时环境中可以安全重复执行。路径由两段原始标题用 ` › ` 分隔，不接受任意层级的菜单。只能与 `--linux-image` 配合，不能与其他启动模式或 `--menu` 合用。

```sh
"$CLI" app-kit window /usr/bin/gpick --linux-image "$TABLES" --open-dialog 'Tools › Text Parser...' \
  --confirm-open --confirm-edit --out .any2mcp/color-dialog
```

将新的 `author.json` 交给 Agent。可让它将三个 0 到 255 的参数写成 `rgb(18, 52, 86)` 这样的文本，按 Add，再读取新增行里的 `#123456`。每条训练的 `steps` 依次填 `{tool, value}` 和按钮名，使用 `integerRange` 的 `min`、`max`，以及 `repeat: true`。至少用两条训练记录和一条独立留样，要求大小写完全一致。

按上文 `record-window` 流程单独审批。检查菜单路径、对话框、选项状态、表头、操作顺序和授权的参数范围。程序仅从训练结果确定输出列，重连后会用留样复核。每次业务调用在全新窗口重复两次，只返回软件实际读到的值。遇到控件或结果变化即停止。请在同一 MCP 连接中读取 `desktop_read` 与 `live://session/export/txt`，容器关闭后不保留调色板。更新窗口桥后请重新录制旧的 Linux 服务。

## 从三组示范生成第一个查表工具

将工单表保存为 `lanes.csv`，第四行留给客户端试用。

```csv
job,lane
J26,west
J48,east
J72,south
J98,north
```

将示范保存为 `lane.json`，最后一组只用于验收。

```json
{
  "version": 1,
  "name": "find_lane",
  "examples": [
    { "input": { "job": "J26" }, "output": { "lane": "west" } },
    { "input": { "job": "J48" }, "output": { "lane": "east" } },
    { "input": { "job": "J72" }, "output": { "lane": "south" } }
  ]
}
```

运行 `"$CLI" preview-adapt lane.json --source routing=lanes.csv`。核对来源是 `dataset`、格式为 `csv`、4 行 2 列且 `confirmRun` 为 `false`，将预览的 `pin` 填入 `REVIEW_PIN`。

```sh
"$CLI" adapt lane.json --source routing=lanes.csv \
  --pin REVIEW_PIN --confirm-samples --out lanes
```

把 `lanes/mcp.json` 中的服务加入支持 stdio 的客户端。调用 `find_lane({"job":"J98"})` 应返回 `{"lane":"north"}`。保留原表和服务目录。换表时给预览和生成命令都加 `--previous lanes/adapt.json`，复核新摘要并另选输出目录。其他来源见 `docs/workflows/adapt.md`。

## 查找其他命令

用 `"$CLI" --help-all` 列出所有命令，`"$CLI" 命令名 --help` 查参数。以下示例按需选用。完整索引见 `docs/README.md`。

- [本机命令](#只开放一个命令行工具) · [MCP 教学](#让-mcp-客户端教会系统新任务) · [XLSX 公式](#从-xlsx-计算模板学习)
- [Linux 窗口](#从-linux-窗口生成工具) · [自动推荐](#无示范生成一组操作) · [给出操作步骤](#从示范学习桌面任务) · [只给输入和答案](#只给输入和期望结果)
- [macOS 接口](#检查-macos-应用并试用本机接口) · [原生窗口](#从-macos-原生窗口生成工具) · [本机模型](#让-ai-操作一个真实软件窗口) · [网页](#从应用本身生成网页工具)

## 只开放一个命令行工具

在 macOS 或 Linux 上先确认系统工具及 PATH 中的 Pandoc 可信。`learn-kit` 会实际试用本机程序。目录中有 `sort_unique` 时再执行后两行，核对 `config` 打印的路径和授权。

```sh
"$CLI" learn-kit --out .any2mcp/kit
"$CLI" catalog 'sort read' --tools .any2mcp/kit
"$CLI" call sort_unique '{"text":"z\na\nz\n"}' --tools .any2mcp/kit --allow-pack sort --only sort_unique
"$CLI" config --tools .any2mcp/kit --allow-pack sort --only sort_unique
```

## 让 MCP 客户端教会系统新任务

沿用排序工具，给可信客户端配置 `mcpServers.any2mcp_studio`。它能试用已授权操作、在独立工作区新建并运行任务。仅使用非敏感样例。

```sh
"$CLI" studio-config --tools .any2mcp/kit --workspace .any2mcp/tasks \
  --confirm-samples --only sort_unique --allow-pack sort
```

先用 `a2m_catalog` 核对目录，再将以下参数交给 `a2m_learn`。

```json
{
  "name": "distinct_records",
  "examples": [
    { "input": { "records": "b\na\nb" }, "output": { "result": "a\nb\n" } },
    { "input": { "records": "2\n1\n2" }, "output": { "result": "1\n2\n" } },
    { "input": { "records": "z\nx\nx" }, "output": { "result": "x\nz\n" } }
  ]
}
```

将返回的 `name`、`pin` 和 `"input":{"records":"d\nc\nd"}` 交给 `a2m_run`。只想运行单项任务时，连接 `.any2mcp/tasks/distinct_records/mcp.json`。复验和消歧见 `docs/workflows/studio.md`。

## 从 XLSX 计算模板学习

在 macOS 上准备可信的 LibreOffice Calc。`template.xlsx` 仅含一张可见表，首行为表头，A、B 列填每箱容量和件数，C 列从 `=ROUNDUP(B2/A2,0)` 逐行填充。示范保存为 `cases.json`。

```json
[
  {"input":{"units":"9","size":"4"},"output":{"boxes":"3"}},
  {"input":{"units":"21","size":"5"},"output":{"boxes":"5"}},
  {"input":{"units":"30","size":"6"},"output":{"boxes":"5"}}
]
```

先运行 `"$CLI" inspect-sheet template.xlsx` 核对列引用和缓存差异，将 `sourceDigest` 赋给 `PIN`。

```sh
"$CLI" learn-sheet template.xlsx --pin "$PIN" --name carton_count \
  --examples cases.json --confirm-sheet --tools .any2mcp/cartons
"$CLI" call carton_count '{"units":"45","size":"8"}' --tools .any2mcp/cartons \
  --allow-sheet template.xlsx --allow-sheet-tool carton_count --only carton_count
"$CLI" config --tools .any2mcp/cartons --allow-sheet template.xlsx \
  --allow-sheet-tool carton_count --only carton_count
```

预期 `{"boxes":"6"}`。仅查表用 `learn-dataset`。公式消歧、`--bind` 与改版复验见 `docs/files/sheet.md`。

## 从 Linux 窗口生成工具

Linux 本机模式需要普通用户、Xvfb、D-Bus、Python 3、AT-SPI2 绑定和系统登记的 `/usr/bin` 应用。Mac 可按源码 `examples/desktop-live/Dockerfile` 构建可信镜像，将完整本地镜像 ID 赋给 `IMAGE`，本节各命令均加 `--linux-image "$IMAGE"`。镜像运行时断网且不挂载宿主目录。使用 KCalc、FeatherPad 或 Color Picker 时构建 `qt` 阶段，包含 `x11-utils`。GNOME Calculator 和 gedit 使用 `drafts` 阶段。

**快速接入**　运行 `"$CLI" connect /usr/bin/mousepad --auto`。输入 `OPEN` 后，程序会重启临时实例对比窗口，最多查看一个编辑菜单。计算器、编辑器、独立设置、互斥选项和增减按钮用 `TRIAL` 试验。表单先用 `PROBE` 探测，再核对建议并用 `TRIAL` 验证。直接回车可放弃写入。把输出的 `mcp.json` 加入自己的客户端。向导不附带模型，支持从安装目录以外运行。

以下是分步操作。`--confirm-open` 启动应用，`--confirm-edit` 允许改变状态，`--confirm-trials` 会反复执行真实操作。直接启动本机程序可能访问文件或联网。只用可信、可丢弃且无外部影响的实例和合成数据。生成后先检查 `mcp.json` 再连接。

1. 用 `"$CLI" analyze /usr/bin/mousepad` 检查应用，再用 `"$CLI" live-desktop /usr/bin/mousepad --confirm-open --out linux-view` 只读预览。
2. 核对 `linux-view/report.json` 的 `identity.candidates`，将 `identity.approval` 赋给 `APPROVAL`。要编辑空文档，将预览命令的输出目录改成 `linux-editor`，追加 `--confirm-edit --confirm-trials --approve-visible "$APPROVAL" --allow-tool desktop_set_document`。
3. 手选菜单时先用 `--menus` 列出名称，再用 `--menu Edit` 预览指定分支，生成时保持相同范围。

也可以让本机模型选控件。第 1 步的预览命令加 `--endpoint http://127.0.0.1:18742 --model local-operator` 和一至四个 `--suggest "任务描述"`，不要加手选参数。若 `suggestions` 为空，保留只读服务。否则核对 `suggestions.plans`、控件和菜单路径。保持应用和镜像不变，另选输出目录，去掉推荐和模型选项，用 `--apply-suggestions <report.json路径> --approve-suggestions <suggestions.approval> --confirm-open --confirm-edit --confirm-trials` 试验。

用 `stepper` 镜像阶段试用 `/usr/bin/gnome-metronome`。`--discover-choice` 预览四个拍号及 BPM 增减按钮，`--discover-stepper` 只预览调速。核对 `report.json` 后在新目录重跑，按原模式分别追加 `--approve-choice <choiceProposal.approval>` 或 `--approve-stepper <stepperProposal.approval>`，同时传 `--confirm-trials --confirm-edit`。

查找开关和整数设置用 `"$CLI" live-desktop /usr/bin/gucharmap --confirm-open --discover-settings --out view`。镜像选 `forms` 阶段。核对 `view/report.json` 的 `settingsProposal.controls` 后，换新目录并追加 `--approve-settings <settingsProposal.approval> --confirm-edit --confirm-trials`。两轮试写和恢复记录见 `identity.settingsEvidence`。

对于输入后自动更新的表单，可改用 `"$CLI" live-desktop /usr/bin/gcolor3 --confirm-open --discover-fields --out view`。核对 `view/report.json` 的 `fieldProposal.inputs`、样本和 `outputs`。若有 `passive`，按名称和数量核对可能联动的同名文本框。它们不会作为工具输入或结果。确认可反复试写后，将输出改为 `probe` 并追加 `--approve-fields <fieldProposal.approval> --confirm-edit --confirm-trials`。探测记录在 `probe/report.json` 的 `fieldEvidence`，服务仍只读。没有候选时停止。核对 `suggestions` 后，去掉字段探测和授权参数，换新目录，使用 `--apply-suggestions probe/report.json --approve-suggestions <suggestions.approval> --confirm-open --confirm-edit --confirm-trials` 试验。

### 无示范生成一组操作

1. 运行 `"$CLI" live-desktop /usr/bin/mate-calc --confirm-open --discover-operations --out buttons`。
2. 核对 `buttons/report.json` 的 `operationProposal.controls` 只有数字、四则运算和结果键，`finish` 只用作末键。无建议时保留只读。
3. 确认可反复试用后，将预览命令的输出目录改为 `arithmetic`，追加 `--approve-operations "$GROUP" --confirm-edit --confirm-trials`。`GROUP` 取 `operationProposal.approval`。

连接 `arithmetic/mcp.json`，调用 `desktop_multiply({"left":"17","right":"9"})` 应读到 `153`。同一连接可用 `desktop_read` 和 `live://session/export/txt` 复核最近结果。

### 从示范学习桌面任务

运行 `"$CLI" live-desktop /usr/bin/mate-calc --confirm-open --out calc-view`。将下面的按键示范存为 `add.json`。正式生成会明文保留示范，`heldOut` 只用于复验。

```json
{
  "name": "add",
  "training": [
    {"input":{"left":"12","right":"34"},"steps":["1","2","add","3","4","result"],"output":"46"},
    {"input":{"left":"56","right":"78"},"steps":["5","6","add","7","8","result"],"output":"134"},
    {"input":{"left":"90","right":"21"},"steps":["9","0","add","2","1","result"],"output":"111"}
  ],
  "heldOut": [{"input":{"left":"45","right":"6"},"output":"51"}]
}
```

在 `calc-view/report.json` 核对 12 个按键，将本次 `identity.approval` 赋给 `APPROVAL`。

```sh
"$CLI" live-desktop /usr/bin/mate-calc --confirm-open --confirm-edit --confirm-trials \
  --approve-visible "$APPROVAL" --learn-task add.json --out calc-add \
  --allow-tool desktop_press_0 --allow-tool desktop_press_1 --allow-tool desktop_press_2 \
  --allow-tool desktop_press_3 --allow-tool desktop_press_4 --allow-tool desktop_press_5 \
  --allow-tool desktop_press_6 --allow-tool desktop_press_7 --allow-tool desktop_press_8 \
  --allow-tool desktop_press_9 --allow-tool desktop_press_add --allow-tool desktop_press_result
```

连接 `calc-add/mcp.json`，调用 `desktop_task_add({"left":"28","right":"47"})`，用 `desktop_read` 核对 `75`。

- 用 2 至 7 组训练和 1 至 2 组留出，输入各不相同。填写 1 至 3 个变化的字符串参数，每组最多 24 步，共授权至多 16 个控件。按钮用完整标题或工具名，字段用 `{"tool":"Red:","value":"13"}`。
- 可独立核算的整数任务只接收最多六位非负整数，除法须整除。其他任务须在示范顶层加 `"repeat":true`。每次连接首次调用前复验一组留出，每个请求再用两个新实例比较各步视图和结果。重复一致仍可能有误。

### 只给输入和期望结果

把 Gucharmap 字号示范存为 `size.json`。训练和留出数据均不填 `steps`。镜像模式选 Dockerfile 的 `forms` 阶段。只读预览在本机读取示范，预览目录不保存原文。

```json
{
  "name": "preview_size",
  "repeat": true,
  "training": [
    {"input":{"points":"11"},"output":"13.0"},
    {"input":{"points":"17"},"output":"20.0"}
  ],
  "heldOut": [{"input":{"points":"29"},"output":"34.0"}]
}
```

```sh
"$CLI" live-desktop /usr/bin/gucharmap --menu View --confirm-open \
  --discover-task size.json --out size-view
```

核对 `size-view/report.json` 的 `taskProposal.controls` 只有 `Font Size` 和 `View › Zoom In`，将 `taskProposal.approval` 赋给 `TASK_APPROVAL`。正式生成会明文保存示范，并可能向任意获准字段写入任意参数。手选时用 `--approve-visible "$APPROVAL"` 加逐项 `--allow-tool` 替代 `--approve-task` 及其值，`APPROVAL` 取本次 `identity.approval`。

```sh
"$CLI" live-desktop /usr/bin/gucharmap --menu View --confirm-open --confirm-edit \
  --confirm-trials --approve-task "$TASK_APPROVAL" --discover-task size.json --out size
```

核对 `size/report.json` 的 `identity.task`，应先设字号再放大一次。连接 `size/mcp.json`，调用 `desktop_task_preview_size({"points":"32"})` 应读到 `38.0`。

搜索上限为 36 个方案、60 轮训练、384 次控件操作。无法唯一确定最短步骤和结果位置时，改用[按键示范](#从示范学习桌面任务)。`live-agent` 对最近一次相同任务和参数先独立回读，一致时跳过并在 `session.json` 记录 `skippedTaskRepeats`。直接 MCP 调用逐次执行。

### 把跨软件操作发布成一个工具

**自动组合**　用 `"$CLI" connect /usr/bin/mousepad --auto-document` 接入唯一空白文档。Geany 和 FeatherPad 会核对辅助框和行数，gedit 会核对标题栏，均只写正文。也可以用 `--auto` 接入具备文字变换的编辑器作为第二端。将来源服务、接收服务及各自指纹填入 `"$CLI" compose-desktop "$A" --pin "$PIN_A" --with "$B" --with-pin "$PIN_B" --discover-result`，从 `choices` 选一项，核对两组输入、来源结果摘要及接收动作。选择文字变换时，两组结果需不同且至少一次发生变换。传递所有设置时改用 `--discover-state`，直接核对顶层方案。两种方式均无需模型或示范录制。

**按示范组合**　两次 `live-agent` 选择同一对服务、操作和接收字段，使用不同的输入、交接值和结果。首步为编辑器时用 `--pipe-text`，为桌面任务时用 `--pipe-result`。从设置读数到空白文档时，使用普通 `--with` 会话并加 `--confirm-share`。至少一次按完整顺序设置，再把实际读数原样写到第二个窗口唯一的空白多行控件。`compose-desktop` 用 `--demo` 和 `--check` 预览。

两种模式都要核对 `approval` 并赋给 `PLAN`。在原预览命令后加 `--approve-plan "$PLAN" --confirm-open --confirm-edit --confirm-trials --confirm-share --out composed`，复验通过才发布。使用镜像时加 `--linux-image "$IMG"`。使用不同镜像时，`live-agent`、`compose-desktop`、`live-serve` 都要加 `--with-linux-image "$SECOND_IMAGE"`。步骤见 `docs/desktop/desktop-live.md`。

### 升级后复验桌面工具

`"$CLI" review-desktop "$OLD" --pin "$PIN" --app /usr/bin/pluma --confirm-open` 支持 0.39 起的 `--learn-text`、0.40 起的 `--discover-text`、0.52 起的 `--suggest` 和 0.57 起的独立设置。复验 Gucharmap 字号时改用 `--app /usr/bin/gucharmap --only desktop_set_font_size`。使用镜像时带上新版的 `--linux-image "$NEW"`。

核对 `plans` 和 `approval`，追加 `--approve-visible "$APPROVAL" --confirm-edit --confirm-trials --out renewed`。仅复验部分操作时用 `--only`。检查 `unchanged` 和新目录的 `mcp.json`。没有工具通过时不会生成服务。仅文本学习模式允许用 `--rebind 旧操作名=新菜单工具名` 重新预览并批准改名。

## 检查 macOS 应用并试用本机接口

`"$CLI" analyze /System/Applications/TextEdit.app` 只读取声明。LibreOffice 的 Writer 导出接受 `text`，Calc 接受矩形字符串数组 `rows`。例如 `"$CLI" analyze /Applications/LibreOffice.app --out writer --confirm-open --confirm-trials --confirm-edit --only export_odt`。`review-native` 升级复验见 `docs/desktop/desktop.md`。

## 从 macOS 原生窗口生成工具

准备 Swift 和有辅助功能权限的终端。在图形会话中选择可信且已退出的应用，用 `"$CLI" live-desktop ./TripLedger.app --confirm-open --out preview` 预览，路径换成本机应用。名称唯一时可逐项 `--allow-control`，同名时按[窗口预览](#从-linux-窗口生成工具)的摘要和工具名授权。

## 让 AI 操作一个真实软件窗口

macOS 稳定版 VS Code 可用 `"$CLI" live-code "$sample" --confirm-open --confirm-edit --out editor-service` 打开测试文件副本。提供非敏感文件路径 `sample`，核对服务后连接 `editor-service/mcp.json`。通过 `live-agent` 接入本机模型会共享文档和工具结果，见 `docs/desktop/live-agent.md`。

## 从应用本身生成网页工具

准备 Chrome 或 Playwright Chromium 和可信的离线 HTML。`"$CLI" live-explore ./my-app.html --confirm-open --out page-service` 只开放 `web_read`。每个外置资源另加 `--asset 文件名`。`--confirm-edit` 允许自动试用，`--only` 仅限制发布。默认断开后清空，`--confirm-store` 可为支持的页面保留状态。详见 `docs/web/explore.md`。
