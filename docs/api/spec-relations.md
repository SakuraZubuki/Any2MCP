# 给路线学习器提供 OpenAPI 查询视图

路线学习器需要比较不同接口、键列和返回列的组合。例如，展品编号可查到展厅代码，展厅代码又可查到配送区。在枚举这些组合时，每个获准接口只需读取一次，后续查询都在内存中进行。

[实现](../../src/spec/relations.ts)与[从示范学习 OpenAPI 接口](spec-examples.md)共用文档编译、字段检查和唯一键规则。视图只供本轮搜索使用。确定候选后，仍需通过示范和独立留出样例复验实际操作。

## 调用方式

在安装依赖的仓库根目录运行以下示例。它启动自带的[合成服务](../../examples/spec-examples/catalogue.mjs)，只输出请求数、候选数量和字段位置。

```sh
npm run build
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { prepareSpecRelations } from './dist/spec/relations.js'
import { catalogue, document, candidates } from './examples/spec-examples/catalogue.mjs'

const app = await catalogue()
try {
  const load = prepareSpecRelations(document, app.origin, candidates)
  assert.equal(app.requests.length, 0)
  const views = await load()
  const view = views.find(({ position: p }) =>
    p.operation === 'museum_inventory' && p.key === 'code' && p.column === 'display_hall'
  )
  assert.equal(view.read('J64'), 'H-40')
  assert.equal(view.read('missing'), undefined)
  assert.deepEqual(app.requests.map(r => r.url), ['/museum', '/reserve'])
  console.log({ requests: app.requests.length, count: views.length, position: view.position })
} finally {
  app.close()
}
JS
```

结果为 2 次 GET、24 条候选关系。每个操作有 5 个展开后的标量字段，分别有 3 列能作唯一键，每个键能读取其余 4 列。未批准的 `archive_inventory` 即使内容相同也不会收到请求。在[独立的 FastAPI 应用](../../examples/spec-examples/app.py)及其动态生成的文档上也验证了相同的请求次数和位置。

## 视图的边界

- `prepareSpecRelations(document, origin, approved)` 同步执行离线检查。调用者须提供已审核的文档、一个明确批准的本机来源以及 1 至 8 个逐项批准的操作名。仅支持无参数 GET、已知只读、无需认证的本机数组接口。任何一份候选声明不合要求，整批都不会启动。
- 返回的异步函数每次执行都重新读取各操作，按操作名字典序逐个请求。每次 GET 限 5 秒、512 KiB、1 至 256 条记录，沿用[数组查表的限制](spec-lookup.md)。每行的所有字段都要通过验证。读取失败、响应不符合声明、出现认证要求或跳转时，整批以 `SPEC_RELATIONS_UNAVAILABLE` 结束，不会产生部分视图。
- `position` 记录原始操作名 `operation`、顶层键列 `key` 和展平后的列名 `column`。例如 `display.hall` 对应 `display_hall`。整列非空且唯一的顶层必填字符串、整数可以作键。重复键列不能作索引，仍能作为另一键的输出。一个接口找不到任何合法键时贡献零条关系。不同操作或列即使值相同，也会作为独立候选保留。
- `read(key)` 精确匹配并返回字符串，未命中返回 `undefined`。`keys()` 每次提供新的键迭代器。两者都不会发送请求，重新加载视图也不会改动已有的索引。多个接口先后读取，无法保证它们是同一时刻的数据。
- 只有 `position` 会进入视图的 JSON 序列化结果。不要在上层报告、日志或生成清单中展开键或写入中间结果。学习过程会在内存中读取全部记录，应只批准非敏感且获准使用的完整响应。

执行 `npm run build && node --test test/spec-relations.test.mjs` 可复现[专项测试](../../test/spec-relations.test.mjs)。测试覆盖离线预检、真实请求计数、重读、同值列、多源竞争、重复键、失败时丢弃整批结果，以及与最终示范绑定的一致性。
