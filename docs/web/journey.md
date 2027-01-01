# 学习跨页表单与确认动作

`teach-journey` 面向有明确预览步骤的本机网页。浏览器在第一页填写表单，经 GET 进入预览页，逐项核对数据后点击确认按钮。只有此时才允许一次 POST。第三页显示的回执必须与学习到的输入字段一致。

**教学会真实写入。** 每组样例最多提交一次。请只在已获授权、允许教学数据落库、GET 操作没有写入效果的本机测试应用上使用。教学中途失败无法撤销先前成功的提交。

## 运行房间预约示例

安装项目依赖与浏览器后，在仓库根目录执行以下命令。

```sh
npm run build
node examples/journey/demo.mjs
```

[演示脚本](../../examples/journey/demo.mjs)临时启动[静态预约网站](../../examples/journey/app.mjs)，根据[两组样例](../../examples/journey/examples.json)学习 `book_room`，再从两个独立的 MCP 客户端用相同的请求 ID 调用。脚本直接检查网站记录，并在退出时清理临时服务和目录。

```json
{
  "demonstrations": 2,
  "match": "title",
  "first": "submitted",
  "repeated": "prior_confirmation",
  "newReservations": 1
}
```

两组教学各产生一条记录。`newReservations` 只统计教学之后的新增记录。第二次业务调用读取了历史确认。

## 自己教学与调用

先在一个终端运行 `npm run build` 和 `node examples/journey/app.mjs`，保持服务运行。第二个终端从仓库根目录执行下列命令。按提示粘贴服务打印的完整起始页地址，末尾包含 `/new`。

```sh
printf 'Start URL > '
read -r url
origin="${url%/new}"
root="$(mktemp -d)"
node dist/cli.js teach-journey "$url" --tools "$root/tools" \
  --name book_room --examples examples/journey/examples.json --confirm-write

node dist/cli.js list --tools "$root/tools" \
  --allow-origin "$origin" --allow-write book_room --write-journal "$root/journal"

node dist/cli.js call book_room \
  '{"title":"Clay workshop","room":"West hall","requestId":"workshop-example-001"}' \
  --tools "$root/tools" --allow-origin "$origin" --allow-write book_room \
  --write-journal "$root/journal"
```

教学的 `--confirm-write` 只针对本次示范。运行时仍需明确授权源和写工具，`--only` 可以继续缩小范围。示例使用[持久化写入日志](../maintenance/journal.md)，每个新意图应使用独立的请求 ID。相同意图的重试保留原始 ID 和参数。演示网站重启后端口和记录都会改变，需针对新环境重新教学。

## 两组示范如何消除歧义

样例文件是一个 JSON 数组。每行包含全部表单字段。

```json
[
  { "title": "Workshop A", "room": "Workshop A" },
  { "title": "Paper & ink", "room": "Studio B" }
]
```

第一次回执为 `Workshop A`，可能对应标题或房间。第二次回执为 `Paper & ink`，只有标题在两组中都与回执一致。系统将 `title` 保存为 `match`。允许 2 至 6 组不同样例，每一列至少变化一次，任意两列的整组取值序列必须不同。

所有样例先在独立浏览器上下文中走到预览页。只有全部预览都正确，才重新逐组打开页面、填表、核对预览并确认。两个样例共访问四次预览页，最多发送两次 POST。任何阶段发生漂移，剩余示范都会中止。工具声明记录字段约束、标签、按钮、路径、回执字段及去掉动态值后的页面结构摘要。不会保存完整 HTML、教学输入值或浏览器配置。

## 可接入的网页

| 页面   | 要求                                                                                                                                      |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 起始页 | 只有一个原生 GET 表单和一个无名称的可见提交按钮。1 至 8 个带可见标签的必填文本输入框，初始为空，字段名使用 Any2MCP 标识符。               |
| 预览页 | 同源的另一条路径。一个原生 POST 表单，包含相同字段名和标签的可见只读文本框。显示值逐项匹配输入。允许字段重排，禁止额外隐藏参数。          |
| 回执页 | 最终 POST 直接返回 HTTP 200 或 201。页面只有一个带 `aria-label` 的可见 `output`，纯文本精确匹配原始输入之一。不能再含表单、输入框或按钮。 |

只接受 `http://127.0.0.1:PORT` 上的三个不同静态路径，端口至少为 1024。入口和表单目标不接受预置查询串、凭据或片段。HTML 为 UTF-8，每页最多 512 KiB，不依赖脚本、样式、第三方资源、Cookie 或重定向。每次导航由真实浏览器触发，程序核对方法、主框架、同源目标、完整查询串和 POST 表单内容，再通过独立的本机 HTTP 连接发出一次请求。跨源动作、跳转、隐藏输入和额外资源均不在允许范围内。

每个输入最多 256 个 UTF-16 码元，并遵守表单的长度限制。不能使用首尾空白、换行和控制字符。系统会拒绝密码框以及名字、标签或提示中明显涉及凭据、支付或个人身份的字段。这些启发式检查无法识别所有敏感数据。**预览参数会出现在 URL 中，应用日志也可能保留参数。** 只使用适合公开在测试 URL 中的样例。

## 如何处理失败

- `PRECONDITION_FAILED` 表示尚未发出 POST。检查输入、目标路径、表单结构或预览值。页面文案或结构变化也会触发停止。使用日志时，这个请求 ID 会被标记为 `stopped`。
- `OUTCOME_UNKNOWN` 表示已经尝试提交，但响应中断、页面跳转或回执无法验证。系统不会自动重发。启用日志后，这个请求 ID 保持 `unresolved`。请先到目标系统核实，不要通过更换 ID 绕过未决状态。
- `confirmed` 仅说明网页上出现了预期的可见文本。若要核对落库后的其他字段，可以为同一工具配置[独立回读](../maintenance/readback.md)。确认页不能单独证明持久化或跨进程的唯一性。
