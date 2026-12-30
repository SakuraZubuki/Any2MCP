import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { library } from '../examples/table/serve.mjs'
import { launch } from '../dist/browser.js'
import { call, withClient } from '../dist/client.js'
import { inspectTable } from '../dist/table/dom.js'
import { discoverTable, runTable, tableContract } from '../dist/table/index.js'

const simple =
  '<table><tr><th>ID</th><th>Title</th></tr><tr><td>42</td><td>Seaside</td></tr></table>'
async function fixture(t) {
  const requests = []
  const state = { html: simple, css: 'tr.hidden { display:none }', redirect: false }
  const server = createServer((req, res) => {
    requests.push([req.method, req.url])
    if (req.url === '/style')
      return res.writeHead(200, { 'Content-Type': 'text/css' }).end(state.css)
    if (req.url !== '/') return res.writeHead(404).end()
    if (state.redirect) return res.writeHead(302, { location: '/not-requested' }).end()
    res
      .writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
      .end('<!doctype html>' + state.html)
  })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { state, requests, origin: 'http://127.0.0.1:' + server.address().port }
}

test('CLI learns a Chinese captioned collection. MCP returns only the requested row.', async (t) => {
  const app = await library()
  t.after(app.close)
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-table-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { stdout } = await promisify(execFile)(process.execPath, [
    'dist/cli.js',
    'learn-table',
    app.origin,
    '--key',
    '编号',
    '--caption',
    '馆藏目录',
    '--name',
    'find_book',
    '--tools',
    dir,
  ])
  const file = await readFile(join(dir, 'find_book.json'), 'utf8')
  assert.doesNotMatch(stdout + file, /BK-013|沿河散步|东馆|BK-027/)
  const spec = JSON.parse(file)
  assert.equal(spec.evidence.source, 'observed-table')
  assert.equal(spec.contract.key, 'column_1')
  assert.deepEqual(
    spec.contract.columns.map((c) => c.alias),
    ['column_1', 'column_2', 'column_3', 'available_copies'],
  )
  await withClient(dir, { allowOrigin: [app.origin], allowWrite: [] }, async (client) => {
    const { tools } = await client.listTools()
    assert.equal(tools[0].annotations.readOnlyHint, true)
    assert.equal(tools[0].inputSchema.properties.column_1.maxLength, 256)
    assert.deepEqual(await call(client, 'find_book', { column_1: 'BK-013' }), {
      column_1: 'BK-013',
      column_2: '沿河散步',
      column_3: '东馆',
      available_copies: '3',
    })
    await assert.rejects(call(client, 'find_book', { column_1: 'bk-013' }), /TABLE_NOT_FOUND/)
  })
})

test('No script, redirect, cross-origin stylesheet, link or form action is followed. Fresh rows are read.', async (t) => {
  const { state, requests, origin } = await fixture(t)
  const other = await fixture(t)
  state.html =
    '<link rel="stylesheet" href="/style"><a href="/not-requested">Next</a><form method="post" action="/modify"></form><script>document.forms[0].submit()</script>' +
    simple.replace('</table>', '<tr class="hidden"><td>42</td><td>Private</td></tr></table>')
  const { contract } = await discoverTable(origin, 'ID')
  state.html = state.html.replace('Seaside', 'Updated')
  const lookup = () => runTable(origin, '/', contract, { id: '42' })
  assert.deepEqual(await lookup(), { id: '42', title: 'Updated' })
  state.html = state.html.replace('Title', 'Subject')
  await assert.rejects(lookup(), /TABLE_DRIFT/)
  assert.deepEqual(
    requests,
    Array(3)
      .fill([
        ['GET', '/'],
        ['GET', '/style'],
      ])
      .flat(),
  )
  state.html = '<link rel="stylesheet" href="' + other.origin + '/style">' + simple
  await assert.rejects(lookup(), /TABLE_PAGE/)
  assert.deepEqual(other.requests, [])
  state.redirect = true
  await assert.rejects(lookup(), /TABLE_PAGE/)
  assert.ok(!requests.some(([, path]) => path === '/not-requested'))
})

test('unambiguous caption and deterministic field aliases survive punctuation and Unicode', async (t) => {
  const { state, origin } = await fixture(t)
  state.html =
    simple +
    `<table><caption>产品</caption>
    <tr><th>Item ID</th><th>Item-ID</th><th>Café</th><th>产地</th><th>constructor</th></tr>
    <tr><td> Café  北 </td><td></td><td>原味</td><td>云南</td><td>OK</td></tr></table>`
  await assert.rejects(discoverTable(origin, 'Item ID'), /TABLE_SELECTION/)
  const { contract } = await discoverTable(origin, 'Item ID', '产品')
  const expected = {
    item_id: 'Café 北',
    item_id_2: '',
    cafe: '原味',
    column_4: '云南',
    column_5: 'OK',
  }
  assert.deepEqual(await runTable(origin, '/', contract, { item_id: 'Cafe\u0301 北' }), expected)
  assert.throws(() => tableContract.parse({ ...contract, key: 'cafe' }))
  const swapped = structuredClone(contract)
  swapped.columns[0].alias = 'cafe'
  assert.throws(() => tableContract.parse(swapped))
  for (const incorrect of [
    {},
    { item_id: ' ' },
    { item_id: 'x'.repeat(257) },
    { item_id: 'x', path: 'wrong' },
  ])
    await assert.rejects(runTable(origin, '/', contract, incorrect), /TABLE_INPUT/)
})

test('table reader withholds incomplete, ambiguous and non-visible data', async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ javaScriptEnabled: false })
  async function check(html, filter = { key: 'ID', value: '42' }) {
    await page.setContent('<!doctype html>' + html)
    return page.evaluate(inspectTable, filter)
  }
  for (const [html, error] of [
    [simple.replace('Title', 'id'), 'TABLE_HEADER'],
    [simple.replace('Title', 'ＩＤ'), 'TABLE_HEADER'],
    [simple.replace('Title', ' '), 'TABLE_HEADER'],
    [simple.replace('42', '  '), 'TABLE_KEY'],
    [simple.replace('42', '4'.repeat(257)), 'TABLE_KEY'],
    [simple.replace('Title', 'T'.repeat(121)), 'TABLE_HEADER'],
    [
      simple.replace('</table>', '<tr hidden><td></td></tr>'.repeat(1000) + '</table>'),
      'TABLE_LIMIT',
    ],
    [simple.replace('<td>Seaside</td>', ''), 'TABLE_ROW_SHAPE'],
    [simple.replace('<td>Seaside', '<td colspan="2">Seaside'), 'TABLE_ROW_SHAPE'],
    [simple.replace('Seaside', simple), 'TABLE_STRUCTURE'],
    [
      simple.replace('</table>', '<tfoot><tr><td>total</td></tr></tfoot></table>'),
      'TABLE_STRUCTURE',
    ],
    [
      simple.replace('</table>', '<tr><td> 42 </td><td>Secret</td></tr></table>'),
      'TABLE_DUPLICATE_KEY',
    ],
    [simple.replace('<tr><td>42', '<tr hidden><td>42'), 'TABLE_EMPTY'],
    [simple.replace('<td>Seaside', '<td hidden>Seaside'), 'TABLE_CELL'],
    [simple.replace('Seaside', '<input value="secret">'), 'TABLE_CELL'],
    [simple.replace('Seaside', '<input type="hidden" value="secret">Public'), 'TABLE_CELL'],
    [simple.replace('Seaside', '<span aria-hidden="true">secret</span>Public'), 'TABLE_CELL'],
    [simple.replace('Seaside', '<span style="opacity:0">secret</span>'), 'TABLE_CELL'],
    [
      simple.replace(
        'Seaside',
        '<span style="display:block;height:0;overflow:hidden">secret</span>',
      ),
      'TABLE_CELL',
    ],
    [
      simple.replace('Seaside', '<span style="position:absolute;left:-9999px">secret</span>'),
      'TABLE_CELL',
    ],
    [simple.replace('Seaside', '<span style="color:transparent">secret</span>'), 'TABLE_CELL'],
    [simple.replace('Seaside', '<span style="clip-path:inset(100%)">secret</span>'), 'TABLE_CELL'],
    [simple.replace('Seaside', 'x'.repeat(4097)), 'TABLE_LIMIT'],
  ])
    assert.deepEqual(await check(html), { error })
  const filter = { key: 'ID', value: '42', headings: ['ID', 'Title'], caption: null }
  assert.deepEqual(await check(simple + simple, filter), { error: 'TABLE_DRIFT' })
  const captioned = simple.replace('<table>', '<table><caption>Books</caption>')
  assert.deepEqual(await check(captioned, filter), { error: 'TABLE_DRIFT' })
  assert.deepEqual(await check(captioned + captioned, { key: 'ID', caption: 'Books' }), {
    error: 'TABLE_SELECTION',
  })
  const all = await check(simple, { key: 'ID' })
  assert.equal(all.match, null)
  assert.doesNotMatch(JSON.stringify(all), /Seaside|42/)
  for (const attrs of [
    'hidden',
    'style="display:none"',
    'style="opacity:0"',
    'aria-hidden="true"',
  ]) {
    const result = await check(
      simple.replace('</table>', '<tr ' + attrs + '><td>42</td><td>Secret</td></tr></table>'),
    )
    assert.deepEqual(result.match, ['42', 'Seaside'])
  }
})
test('only canonical localhost URL targets without credentials, search or fragment are eligible', async () => {
  for (const url of [
    'https://example.com',
    'http://localhost:9999',
    'http://127.0.0.1:80',
    'http://user@127.0.0.1:1234',
    'http://127.0.0.1:1234/?q=value',
    'http://127.0.0.1:1234/#fragment',
    'http://127.0.0.1:1234/../other',
  ]) {
    await assert.rejects(discoverTable(url, 'ID'), /TABLE_TARGET/)
  }
})
