# 从 JSDoc 生成可核对的 MCP 工具

当软件自带示例时，可以先用示例提出候选签名，再核对函数实际行为。下例使用开发依赖锁定的 Inflection 3.0.2。项目根目录需要 Node.js 20.19+ 和 npm。无需浏览器。若只想使用窗口，可先试[命名转换](jsdoc-desk.md)。

## 先看证据

```sh
npm ci --ignore-scripts
npm run build
LIB=node_modules/inflection/lib/inflection.js
node dist/cli.js inspect-jsdoc "$LIB"
node dist/cli.js compare-jsdoc "$LIB" --reference node_modules/inflection/README.md
```

[静态解析](jsdoc-parse.md)只认能明确读出参数和答案的示例。`groups` 按方法和输入类型序列区分签名。`pluralize` 的单字符串签名有三组不同输入，调用和答案均在第 608 至 610 行。每组需要 2 至 32 条不同示范。重复记录不能增加证据数量，同一输入有两个答案或返回类型不一致会使整组无效。失败行见 `rejected`。

两条命令都不运行模块，默认省略参数和答案。可在确认内容可显示后加入 `--show-examples`。[README 对照](jsdoc-reference.md)能找出两处冲突。比如用户想把 `octopus` 变成 `octopi`，而这个版本的函数返回 `octopuses`。此时应另选实现或以业务要求为独立验收，让不匹配的生成任务失败。对照报告不会自动更改学习计划。

## 审阅并学习

运行下方命令会执行模块的初始化代码和你允许的函数。先审阅源码和用途。核对预览中的 `sourceDigest` 与 `pluralize` 的 `id` 和下方相符。换文件或版本时应重新审阅。使用新目录，避免覆盖先前的计划。

```sh
OUT=.any2mcp/words
mkdir -p .any2mcp && mkdir "$OUT"
PIN=5c3ad07e7a516ee7a18fd830ff648278f888e746d02c1390ad5c8aa15af45da5
cat > "$OUT/plan.json" <<'JSON'
{
  "version": 1,
  "tools": [{
    "name": "item_plural",
    "group": "172f0075a63d2b7f8882387826e68c0ee542e0fd8214e43a001ab09afbf46a42",
    "checks": [{"args":["child"],"expected":"children"}]
  }]
}
JSON
node dist/cli.js learn-jsdoc "$LIB" --plan "$OUT/plan.json" \
  --pin "$PIN" --confirm-jsdoc --allow-export pluralize --tools "$OUT/tools"
```

每组再给 1 至 3 条不同于文档的独立验收。计划里的参数和答案按原生类型填写。每批最多 48 个工具，文档与验收合计最多 256 条。对不同方法重复传入 `--allow-export`，必须恰好覆盖所选方法。先核对全部文档，再独立验收，最后在新 Worker 中逆序重放验收。任何一组不符则整批不发布。

## 调用或生成客户端配置

```sh
node dist/cli.js call item_plural '{"arg1":"category"}' --tools "$OUT/tools" \
  --allow-jsdoc "$LIB" --allow-export pluralize --only item_plural
node dist/cli.js config --tools "$OUT/tools" --allow-jsdoc "$LIB" \
  --allow-export pluralize --only item_plural > "$OUT/mcp.json"
```

应得到 `{"result":"categories"}`。客户端配置含本机绝对路径，请按本机文件保管。对每个新输入，运行时核对 Node 版本、执行脚本摘要、来源摘要和签名，重跑文档证据并检查实际返回类型，再复查源文件。工具清单只保留行号、类型、摘要、数量等信息。原始验收值在计划里，请保留计划以便升级后重新验收。来源改变后，使用新目录重新学习、核对并替换客户端设置。

## 支持范围

- 只使用可信、经授权、自包含、同步、无副作用的单个 `.js` 或 `.cjs` 文件，最大 1 MiB。必须能直接取得导出函数。每次计算用新上下文，未提供依赖加载器。Worker 和 [Node VM](https://nodejs.org/docs/latest-v20.x/api/vm.html) 无法隔离不可信程序。
- 支持 1 至 3 个位置参数、一个返回值。MCP 侧字段为 `arg1` 至 `arg3` 和 `result`，值均用字符串。例如布尔量用 `"false"`，数字用 `"3.5"`。数值绝对值不超过 100000，最多六位小数，拒绝负零、前导零和非规范写法。字符串为 1 至 1024 个 UTF-16 码元，拒绝空字符和未配对的代理项。
- 授权同时要求文件和导出名。批量授权的文件和方法分别组成集合。同名导出或同名不同签名需要进一步用 `--only` 限制工具。单项配置只授权一个文件和一个方法。默认无写权限。
- [跨库实验](jsdoc-demo.md)对两个库的 32 个签名分别验收，再让 [generate](../workflows/generate.md) 从样例学习顺序和绑定。单个函数的测试无法保证它们在任意新任务上都正确。
