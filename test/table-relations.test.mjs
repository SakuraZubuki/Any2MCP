import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fixture } from '../examples/table-examples/app.mjs'
import { learnTableExamples, runTable } from '../dist/table/index.js'
import { tableRelations } from '../dist/table/relations.js'

async function setup(t) {
  const app = await fixture()
  t.after(app.close)
  return app
}
const row = (k, v) => '<tr><td>' + k + '</td><td>' + v + '</td></tr>'
function table(caption, cells = row('A', 'one') + row('B', 'two'), title = 'Value') {
  return (
    '<table>' +
    (caption ? '<caption>' + caption + '</caption>' : '') +
    '<tr><th>Item</th><th>' +
    title +
    '</th></tr>' +
    cells +
    '</table>'
  )
}

test('one static view provides all unique key directions with the existing projection digest', async (t) => {
  const app = await setup(t)
  const entries = await tableRelations(app.url)
  assert.deepEqual(app.requests, [{ method: 'GET', path: '/catalog', cookie: undefined }])
  assert.equal(entries.length, 22)
  assert.equal(entries.filter((e) => e.position.table === 1).length, 6)
  assert.ok(!entries.some((e) => e.position.table === 2 && e.position.key === 2))
  const price = entries.find(
    (e) => e.position.table === 2 && e.position.key === 3 && e.position.column === 4,
  )
  assert.deepEqual([...price.keys()], ['A10', 'B20', 'C30', 'D40', 'E50'])
  assert.deepEqual([...price.keys()], ['A10', 'B20', 'C30', 'D40', 'E50'])
  assert.equal(price.read('B20'), '63')
  assert.equal(price.read('b20'), undefined)
  assert.equal(price.read('missing'), undefined)
  assert.equal(app.requests.length, 1)
  assert.doesNotMatch(
    JSON.stringify(entries),
    /A10|B20|C30|气泡袋|现货报价|批次|North|Lot44|catalog/,
  )
  const examples = JSON.parse(await readFile('examples/table-examples/samples.json', 'utf8'))
  const learned = await learnTableExamples(app.url, examples)
  assert.deepEqual(price.position, {
    table: 2,
    key: 3,
    column: 4,
    schema: learned.contract.projection.schemaDigest,
  })
  app.page.html = app.page.html.replace('>63<', '>64<')
  const result = await runTable(learned.origin, learned.path, learned.contract, { key: 'B20' })
  assert.equal(result.price, '64')
  assert.equal(price.read('B20'), '63')
  const fresh = await tableRelations(app.url)
  const current = fresh.find(
    (e) => e.position.table === 2 && e.position.key === 3 && e.position.column === 4,
  )
  assert.equal(current.read('B20'), '64')
  assert.deepEqual(current.position, price.position)
  app.page.html = app.page.html.replace('批次', '批号')
  const changed = await tableRelations(app.url)
  assert.notEqual(
    changed.find((e) => e.position.table === 2).position.schema,
    price.position.schema,
  )
})

test('coincident columns remain distinct, hidden rows are excluded and empty output differs from a miss', async (t) => {
  const app = await setup(t)
  app.page.html =
    '<style>.skip{display:none}</style><table><tr><th>编号</th><th>甲</th><th>乙</th><th>余量</th></tr>' +
    '<tr><td> Café 北 </td><td>10</td><td>10</td><td></td></tr>' +
    '<tr class="skip"><td>Café 北</td><td>hidden</td><td>hidden</td><td>hidden</td></tr>' +
    '<tr aria-hidden="true"><td>ignored</td><td>0</td><td>0</td><td>0</td></tr>' +
    '<tr><td>B</td><td>10</td><td>10</td><td>yes</td></tr>' +
    '<tr><td>C</td><td>11</td><td>11</td><td>no</td></tr></table>'
  const edges = await tableRelations(app.url)
  assert.deepEqual(
    edges.map((e) => [e.position.key, e.position.column]),
    [
      [1, 2],
      [1, 3],
      [1, 4],
    ],
  )
  assert.deepEqual([...edges[0].keys()], ['Café 北', 'B', 'C'])
  assert.deepEqual(
    edges.map((e) => e.read('  Cafe\u0301   北 ')),
    ['10', '10', ''],
  )
  assert.equal(edges[0].read('ignored'), undefined)
})

test('sensitive, ambiguous, hidden, nested and invalid tables contribute no keys or values', async (t) => {
  const app = await setup(t)
  app.page.html = [
    '<div hidden>' + table('Invisible') + '</div>',
    table(null),
    table('Twin<span hidden>private</span>'),
    table('Twin'),
    table('Contact', row('P', 'private'), 'E-mail'),
    table('验证码'),
    table('Hidden', row('Q', '<span hidden>hidden</span>public')),
    table('Editor', row('R', '<input value="private">')),
    table('Nested', row('S', table('Inner'))),
    table('Duplicate', row('T', 'private'), 'ＩＴＥＭ'),
    table('Invisible cells', row('U', '<span style="opacity:0">secret</span>')),
    table('Clipped', row('V', '<span style="clip-path:inset(100%)">private</span>')),
    table('Good', row('Z', 'public')),
  ].join('')
  const edges = await tableRelations(app.url)
  assert.equal(edges.length, 2)
  assert.deepEqual(
    edges.map((e) => e.position.table),
    [12, 12],
  )
  assert.deepEqual(
    edges.flatMap((e) => [...e.keys()]),
    ['Z', 'public'],
  )
  assert.equal(edges[0].read('Z'), 'public')
  assert.doesNotMatch(JSON.stringify(edges), /secret|public|private|Good/)
})

test('invalid targets are rejected before the GET and linked resources, scripts and redirects stay blocked', async (t) => {
  const app = await setup(t)
  for (const url of [
    app.url + '?q=1',
    app.url + '#x',
    app.url.replace('127.0.0.1', 'localhost'),
    app.url.replace('http://', 'http://user@'),
    'http://127.0.0.1:80/',
    'file:///test',
  ]) {
    await assert.rejects(tableRelations(url), /TABLE_TARGET/)
  }
  assert.equal(app.requests.length, 0)
  app.page.html =
    '<script>fetch("/script")</script><img src="/img"><form action="/submit" method="post"></form><a href="/next">next</a>' +
    table('Normal')
  assert.equal((await tableRelations(app.url)).length, 2)
  app.page.html = '<link rel="stylesheet" href="/style">' + table('Normal')
  await assert.rejects(tableRelations(app.url), /TABLE_PAGE/)
  app.page.redirect = true
  await assert.rejects(tableRelations(app.url), /TABLE_PAGE/)
  assert.equal(app.requests.length, 3)
  assert.ok(app.requests.every((r) => r.method === 'GET' && r.path === '/catalog' && !r.cookie))
})

test('oversized pages fail as a whole instead of returning partial routes', async (t) => {
  const app = await setup(t)
  const wide = (caption, width, count = 1) =>
    '<table><caption>' +
    caption +
    '</caption><tr>' +
    Array.from({ length: width }, (_, i) => '<th>c' + i + '</th>').join('') +
    '</tr>' +
    ('<tr>' + '<td>sample</td>'.repeat(width) + '</tr>').repeat(count) +
    '</table>'
  for (const extra of [
    table('extra').repeat(12),
    table('extra', row('a', 'b').repeat(1001)),
    wide('extra', 17),
    table('extra', row('a', 's'.repeat(4097))),
    table('extra', row('a', 's'.repeat(4000)).repeat(66)),
    wide('extra', 16, 1000),
    wide('a', 16) + wide('b', 16) + wide('c', 16),
  ]) {
    app.page.html = table('First') + extra
    await assert.rejects(tableRelations(app.url), (err) => err.message === 'TABLE_LIMIT')
  }
})
