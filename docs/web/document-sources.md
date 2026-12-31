# 用 Scribble 检查多条笔记的切换与保存

[Scribble](https://github.com/khdxsohee/scribble/tree/02e283e91085338039735f2c9da73dc1dc17450b) 是一款双栏纯文本笔记应用。固定版本为 `02e283e91085338039735f2c9da73dc1dc17450b`，采用 [MIT 许可](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/LICENSE)，版权署名为 Khalid | Halcyonx。获取脚本会保留原版许可和版权声明。

## 获取和复核原件

在已构建的仓库根目录运行。[获取脚本](../../examples/documents/fetch.mjs) 调用本机 `curl` 下载该提交的 `LICENSE`、`index.html`、`style.css` 和 `script.js`。四个文件的 SHA-256 全部匹配后，才会原样写入新目录。`--verify` 离线复核这四个文件。两个步骤都不会执行网页代码。

```sh
root=.any2mcp/documents
node examples/documents/fetch.mjs --out "$root/scribble"
node examples/documents/fetch.mjs --out "$root/scribble" --verify
```

## 上游应用的行为

- [页面结构](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/index.html#L10-L23)将搜索框和新建按钮放在左侧，编辑区用 `title`、`write…` 两个占位文本标识标题和正文。首次打开时应用会自动创建一条空白笔记。
- [列表渲染和点击处理](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/script.js#L15-L32)把标题和一小段正文放在同一个可点击的列表项内。[样式表](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/style.css#L8-L13)用深底浅字标出当前项。要确认打开了哪一条，应读回编辑区的标题和完整正文。
- [保存逻辑](https://github.com/khdxsohee/scribble/blob/02e283e91085338039735f2c9da73dc1dc17450b/script.js#L33-L55)在输入时立即写入 `localStorage`，停止输入 600 毫秒后才刷新侧栏。新建的笔记排在首位。重开时应用选择第一条，即使上次编辑的是另一条。

## 在离线副本中验证

审阅原件后运行下面的命令。只授权入口和它引用的两个本地资源。`--confirm-store` 允许服务将应用数据保存在 `$root/tools/data.json` 中。文件内包含明文笔记，请只用合成数据并保持目录私有。

```sh
node dist/cli.js live-explore "$root/scribble/index.html" \
  --asset style.css --asset script.js \
  --confirm-open --confirm-edit --confirm-store --out "$root/tools"
```

查看 `report.json`，用同目录的 `mcp.json` 连接客户端，先调用 `web_read`。实际能执行的操作以本次生成报告、工具列表和界面回读为准。上游的删除动作需要浏览器确认框，本例不使用。

可以用以下任务检查是否真的切换了文档。

1. 将初始空白笔记改为“晨练”，正文写“北门集合”。新建“采购”，正文写“买两个水杯”。
2. 等侧栏更新，切回“晨练”，核对标题和原文。只将这一条的正文改为“南门集合”。
3. 关闭服务，用同一份配置重连。检查“采购”仍是“买两个水杯”，再打开“晨练”核对“南门集合”。若工具列表缺少切换操作，或无法核对两条记录，这项验证就没有通过。
