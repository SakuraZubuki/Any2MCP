import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { launch } from '../dist/browser.js'
import { call, withClient } from '../dist/client.js'
import { observeSearch } from '../dist/search/dom.js'
import { discoverSearch, runSearch, searchContract } from '../dist/search/index.js'
import { exhibitions } from '../examples/search/serve.mjs'

test('learn-search CLI and MCP submit new GETs for zero, one and multiple visible matches', async (t) => {
  const app = await exhibitions()
  t.after(app.close)
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-search-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { stdout } = await promisify(execFile)(process.execPath, [
    'dist/cli.js',
    'learn-search',
    app.origin,
    '--form',
    '展览检索',
    '--examples',
    'examples/search/queries.json',
    '--name',
    'search_art',
    '--tools',
    dir,
  ])
  const file = await readFile(join(dir, 'search_art.json'), 'utf8')
  assert.doesNotMatch(file + stdout, /山谷|海岸|南馆|西馆|%E6%B5%B7|%E5%B1%B1/)
  const { contract } = JSON.parse(file)
  assert.equal(contract.action, '/results')
  assert.deepEqual(contract.inputs, [{ name: 'q', min: 1, max: 60 }])
  assert.equal(contract.caption, '展览列表')
  assert.throws(() => searchContract.parse({ ...contract, action: '//other' }))
  assert.throws(() => searchContract.parse({ ...contract, labels: [] }))
  assert.throws(() => searchContract.parse({ ...contract, outputs: contract.outputs.slice(1) }))
  await withClient(dir, { allowOrigin: [app.origin], allowWrite: [] }, async (client) => {
    const { tools } = await client.listTools()
    assert.equal(tools[0].annotations.readOnlyHint, true)
    const query = (q) => call(client, 'search_art', { q })
    const row = { column_1: '冬夜星图', column_2: '北馆' }
    assert.deepEqual(await query('星图'), { count: '1', rows: JSON.stringify([row]), ...row })
    const several = await query('展')
    assert.equal(several.count, '3')
    assert.equal(several.column_1, '')
    assert.equal(several.column_2, '')
    assert.deepEqual(
      JSON.parse(several.rows).map((r) => r.column_1),
      ['海岸拓印展', '山谷风物展', '玻璃器物展'],
    )
    assert.deepEqual(await query('不存在'), { count: '0', rows: '[]', column_1: '', column_2: '' })
  })
})

const form =
  '<form aria-label="Books" method="get" action="/matches">' +
  '<label>Author <input name="author" minlength="2"></label>' +
  '<input name="shelf" aria-label="Shelf" maxlength="16">' +
  '<input type="submit" value="Find"></form>'
const table =
  '<table><caption>Books</caption><tr><th>Book Title</th><th>Count</th></tr>' +
  '<tr><td><strong>Horizon</strong></td><td>3</td></tr></table>'
const options = {
  form: 'Books',
  examples: [
    { author: 'César', shelf: '12' },
    { shelf: '16', author: '山本' },
  ],
}
async function fixture(t) {
  const log = []
  const state = { form, table, constant: false, redirect: false }
  const server = createServer((req, res) => {
    log.push([req.method, req.url])
    const u = new URL(req.url, 'http://127.0.0.1')
    let body
    if (req.url === '/catalog')
      body =
        '<a href="/unexpected">more</a><script>document.forms[0].submit()</script>' +
        '<form aria-label="Other" method="post"><button>Skip</button></form>' +
        state.form
    if (u.pathname === '/matches') {
      if (state.redirect) return res.writeHead(302, { Location: '/unexpected' }).end()
      const title = state.constant
        ? 'Constant'
        : u.searchParams.get('author') === '山本'
          ? 'Blue'
          : 'Horizon'
      body = state.table.replace('Horizon', title)
    }
    if (!body) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html>' + body)
  })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return { origin, url: origin + '/catalog', log, state }
}
test('independent two-field site preserves native query order and encoding, checks drift before and after submission', async (t) => {
  const { url, log, state } = await fixture(t)
  const { origin, path, contract } = await discoverSearch(url, options)
  assert.deepEqual(log, [
    ['GET', '/catalog'],
    ['GET', '/matches?author=C%C3%A9sar&shelf=12'],
    ['GET', '/catalog'],
    ['GET', '/matches?author=%E5%B1%B1%E6%9C%AC&shelf=16'],
  ])
  assert.doesNotMatch(JSON.stringify(contract), /César|山本|Horizon|Blue/)
  const lookup = () => runSearch(origin, path, contract, { shelf: 'A & B', author: 'René+Jane' })
  state.table = table.replace('Horizon', 'Wind')
  const row = { book_title: 'Wind', count_2: '3' }
  assert.deepEqual(await lookup(), { count: '1', rows: JSON.stringify([row]), ...row })
  assert.equal(log.at(-1)[1], '/matches?author=Ren%C3%A9%2BJane&shelf=A+%26+B')
  state.table = table.replace('Book Title', 'Book ID')
  await assert.rejects(lookup(), /SEARCH_RESULT_DRIFT/)
  state.form = form.replace('/matches', '/different')
  await assert.rejects(lookup(), /SEARCH_FORM_DRIFT/)
  assert.deepEqual(log.at(-1), ['GET', '/catalog'])
  assert.ok(!log.some(([, path]) => path === '/unexpected' || path.startsWith('/different')))
  const requests = log.length
  for (const bad of [
    { author: 'A', shelf: '2' },
    { author: 'Aa', shelf: '  ' },
    { author: 'Aa', extra: 'x', shelf: '12' },
  ])
    await assert.rejects(runSearch(origin, path, contract, bad), /SEARCH_INPUT/)
  assert.equal(log.length, requests)
})

test('reject ambiguous forms, external actions, redirects, and unchanged result rows', async (t) => {
  const { url, log, state } = await fixture(t)
  const other = await fixture(t)
  await assert.rejects(discoverSearch(url, { examples: options.examples }), /SEARCH_FORM/)
  state.form = form.replace('/matches', other.origin + '/matches')
  await assert.rejects(discoverSearch(url, options), /SEARCH_ACTION/)
  assert.deepEqual(other.log, [])
  assert.deepEqual(log, [
    ['GET', '/catalog'],
    ['GET', '/catalog'],
  ])
  state.form = form
  state.redirect = true
  await assert.rejects(discoverSearch(url, options), /SEARCH_PAGE/)
  assert.ok(!log.some(([, path]) => path === '/unexpected'))
  state.redirect = false
  state.constant = true
  await assert.rejects(discoverSearch(url, options), /SEARCH_UNVERIFIED/)
})

test('no requests for unsupported targets or indistinct example pairs', async (t) => {
  const { url, log } = await fixture(t)
  for (const bad of [
    'https://example.com',
    url + '?q=b',
    url + '#tag',
    url.replace('127.0.0.1', 'localhost'),
    url.replace('http://', 'http://user@'),
  ])
    await assert.rejects(discoverSearch(bad, options), /SEARCH_TARGET/)
  for (const examples of [
    [],
    [{ a: 'one' }],
    [{ a: 'one' }, { a: 'one' }],
    [{ a: 'one' }, { b: 'two' }],
  ])
    await assert.rejects(discoverSearch(url, { examples }), /SEARCH_EXAMPLES/)
  assert.deepEqual(log, [])
})

test('visible form and table observations reject unsupported controls and incomplete rows', async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ javaScriptEnabled: false })
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: form }))
  await page.goto('http://127.0.0.1:59999/catalog')
  async function rejects(html, phase, code) {
    await page.setContent('<!doctype html>' + html)
    assert.deepEqual(await page.evaluate(observeSearch, { phase }), { kind: 'error', code })
  }
  for (const html of [
    form.replace('name="author"', 'name="token"'),
    form.replace('Author', '密码'),
    form.replace('name="author"', 'type="password" name="author"'),
    form.replace('name="author"', 'type="hidden" name="author"'),
    form.replace('name="author"', 'autocomplete="one-time-code" name="author"'),
    form.replace('name="author"', 'value="private" name="author"'),
    form.replace('name="shelf"', 'hidden name="shelf"'),
    form.replace('name="shelf"', 'style="opacity:0" name="shelf"'),
    form.replace('type="submit"', 'formmethod="post" type="submit"'),
    form.replace('</form>', '<input type="hidden" name="extra"></form>'),
  ])
    await rejects(html, 'form', 'SEARCH_CONTROL')
  for (const html of [
    form.replace('method="get"', 'method="post"'),
    form.replace('/matches', '/catalog'),
    form.replace('/matches', '/matches?extra=hidden'),
  ])
    await rejects(html, 'form', 'SEARCH_ACTION')
  for (const [html, code] of [
    [table + table, 'SEARCH_RESULTS'],
    [table.replace('Books', ' '), 'SEARCH_RESULTS'],
    [table.replace('Book Title', '<input value="private">'), 'SEARCH_RESULTS'],
    [table.replace('Horizon', '<span style="opacity:0">hidden</span>'), 'SEARCH_CELL'],
    [table.replace('Horizon', '<input type="hidden">'), 'SEARCH_CELL'],
    [table.replace('<td>3</td>', ''), 'SEARCH_ROW'],
    [table.replace('<td>3', '<td colspan="2">3'), 'SEARCH_ROW'],
    [table.replace('Horizon', 'a'.repeat(1025)), 'SEARCH_LIMIT'],
  ])
    await rejects(html, 'results', code)
})
