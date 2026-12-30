import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { loadTools } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'
import { discoverSite } from '../dist/site/index.js'
import { runtimeFor } from '../dist/server.js'
import { foundry } from '../examples/site/app.mjs'
import { library } from '../examples/table/serve.mjs'

const cli = (...args) =>
  promisify(execFile)(process.execPath, ['dist/cli.js', ...args], { timeout: 30000 })
const plain = (
  headA = 'ID',
  headB = 'Title',
  a = 'XY',
  b = 'YZ',
) => `<table><tr><th>${headA}</th><th>${headB}</th></tr>
<tr><td>${a}</td><td>private_one</td></tr><tr><td>${b}</td><td>private_two</td></tr></table>`

test(
  'one approved GET per page, CLI evidence, deterministic names, real MCP on two distinct sites',
  { timeout: 60000 },
  async (t) => {
    const a = await foundry(),
      b = await library()
    t.after(a.close)
    t.after(b.close)
    const dir = await mkdtemp(join(tmpdir(), 'site-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const learn = (...args) => cli('learn-site', ...args, '--prefix', 'desk', '--tools', dir)
    await assert.rejects(learn(a.origin), /confirm-read/)
    assert.equal(a.requests.length, 0)
    const root = await discoverSite([a.origin], 'desk')
    assert.deepEqual(
      a.requests.map((r) => r.path),
      ['/'],
    )
    assert.equal(root.tools.length, 2)
    assert.deepEqual(
      root.report.pages[0].opportunities.map((h) => h.kind),
      ['search'],
    )
    const result = JSON.parse(
      (await learn(a.origin, a.origin + '/partners', a.origin + '/crosswalk', '--confirm-read'))
        .stdout,
    )
    assert.equal(result.authorization, 'none')
    assert.deepEqual(result.report.summary, {
      requested: 3,
      inspected: 3,
      rejected: 0,
      tables: 4,
      generated: 3,
      skipped: 1,
    })
    assert.deepEqual(
      a.requests.map((r) => r.path),
      ['/', '/', '/partners', '/crosswalk'],
    )
    assert.ok(a.requests.every((r) => r.method === 'GET' && r.cookie === undefined))
    const [main, partners, crosswalk] = result.report.pages
    assert.deepEqual(
      main.tables.map((table) => table.tool),
      root.tools.map((tool) => tool.name),
    )
    assert.deepEqual(
      main.tables.map((table) => [table.key, table.rows, table.reason]),
      [
        ['sku', 2, 'IDENTIFIER_HEADER'],
        ['dock_code', 2, 'IDENTIFIER_HEADER'],
      ],
    )
    assert.equal(partners.tables[0].reason, 'SOLE_UNIQUE_COLUMN')
    assert.equal(crosswalk.tables[0].reason, 'SITE_AMBIGUOUS_KEY')
    assert.deepEqual(
      crosswalk.tables[0].choices.map((c) => c.header),
      ['Part ID', 'SKU'],
    )
    const chinese = JSON.parse((await learn(b.origin, '--confirm-read')).stdout)
    assert.equal(chinese.report.pages[0].tables[0].key, 'column_1')
    assert.equal(chinese.report.pages[0].tables[0].caption, '馆藏目录')
    await assert.rejects(learn(a.origin, '--confirm-read'), /already exists/)
    const tools = await loadTools(dir)
    assert.equal(tools.length, 4)
    assert.ok(
      tools.every((t) => t.contract.provider === 'table' && t.evidence.source === 'observed-table'),
    )
    assert.doesNotMatch(
      JSON.stringify([tools, result, chinese]),
      /CL-02|Blue clay|Archived|BK-013|沿河散步|Monarch|Wren|Update|\/update|\/script-ran/,
    )
    await assert.rejects(
      runtimeFor(dir, { allowOrigin: [], allowWrite: [] }),
      /No tools authorized/,
    )
    const name = (key) => tools.find((t) => t.contract.key === key).name
    await withClient(dir, { allowOrigin: [a.origin], allowWrite: [] }, async (c) => {
      const list = (await c.listTools()).tools
      assert.equal(list.length, 3)
      assert.ok(list.every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint))
      await assert.rejects(call(c, name('column_1'), { column_1: 'BK-013' }))
      assert.deepEqual(await call(c, name('sku'), { sku: 'CL-02' }), {
        sku: 'CL-02',
        item: 'Blue clay',
        available: '21',
      })
      assert.equal((await call(c, name('name'), { name: 'Wren' })).region, 'North')
      assert.equal((await call(c, name('dock_code'), { dock_code: 'D-4' })).opens, '09:30')
      a.pages['/'] = a.pages['/'].replace('Blue clay', 'New clay')
      assert.equal((await call(c, name('sku'), { sku: 'CL-02' })).item, 'New clay')
      a.pages['/'] = a.pages['/'].replace('Available', 'Remaining')
      await assert.rejects(call(c, name('sku'), { sku: 'CL-02' }), /TABLE_DRIFT/)
    })
    await withClient(dir, { allowOrigin: [b.origin], allowWrite: [] }, async (c) => {
      assert.equal((await c.listTools()).tools.length, 1)
      assert.equal((await call(c, name('column_1'), { column_1: 'BK-013' })).column_2, '沿河散步')
    })
    assert.ok(
      a.requests.every(
        (r) => r.method === 'GET' && ['/', '/partners', '/crosswalk'].includes(r.path),
      ),
    )
  },
)

test(
  'preflight refuses an entire invalid list and forbids extra requests or interaction',
  { timeout: 35000 },
  async (t) => {
    const a = await foundry(),
      b = await foundry()
    t.after(a.close)
    t.after(b.close)
    for (const urls of [
      [],
      [a.origin, b.origin],
      [a.origin, a.origin + '/'],
      [a.origin, a.origin + '/?private=1'],
      [a.origin, a.origin + '/#private'],
      [a.origin, a.origin + '/x/../y'],
      [a.origin, a.origin.replace('127.0.0.1', 'localhost')],
      [a.origin, a.origin.replace('//', '//someone@')],
      Array.from({ length: 9 }, (_, i) => a.origin + '/' + i),
    ]) {
      await assert.rejects(discoverSite(urls, 'desk'), /SITE_/)
    }
    await assert.rejects(discoverSite([a.origin], 'unsafe prefix'), /SITE_PREFIX/)
    assert.equal(a.requests.length, 0)
    const fixtures = {
      '/redirect': (res) => res.writeHead(302, { location: b.origin }).end(),
      '/cookie': (res) =>
        res
          .writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'session=private' })
          .end(plain()),
      '/styles': '<link rel="stylesheet" href="/unapproved">' + plain(),
      '/import': '<style>@import url("' + b.origin + '/style");</style>' + plain(),
      '/frame': '<iframe src="' + b.origin + '"></iframe>' + plain(),
      '/refresh': '<meta http-equiv="refresh" content="0;url=' + b.origin + '">' + plain(),
      '/big': 'x'.repeat(513 * 1024),
      '/ok':
        '<a href="' +
        b.origin +
        '/private">next</a><img src="/asset"><script>fetch("/probe")</script><form action="/save" method="post"><button>Save</button></form>' +
        plain(),
    }
    Object.assign(a.pages, fixtures)
    const result = await discoverSite(
      Object.keys(fixtures).map((path) => a.origin + path),
      'demo',
    )
    assert.deepEqual(
      a.requests.map((r) => r.path),
      Object.keys(fixtures),
    )
    assert.equal(b.requests.length, 0)
    assert.deepEqual(
      result.tools.map((t) => t.path),
      ['/ok'],
    )
    assert.equal(result.report.summary.rejected, 7)
    assert.doesNotMatch(JSON.stringify(result), /private|probe|\/save/)
  },
)

test(
  'no silent fallback from duplicate IDs, uncertain keys require an explicit choice',
  { timeout: 45000 },
  async (t) => {
    const a = await foundry()
    t.after(a.close)
    const fixtures = {
      '/duplicate': plain('User ID', 'Title', 'same', 'same'),
      '/one': plain().replace('<tr><td>YZ</td><td>private_two</td></tr>', ''),
      '/ambiguous': plain('Name', 'Place'),
      '/sensitive': plain('ID', 'Access token'),
      '/masked': plain().replace('private_one', '<span hidden>private_one</span>'),
      '/twice': plain() + plain(),
      '/hidden': '<table hidden><tr><th>Private field</th></tr></table>' + plain(),
      '/large': plain().repeat(13),
    }
    Object.assign(a.pages, fixtures)
    const result = await discoverSite(
      Object.keys(fixtures).map((path) => a.origin + path),
      'desk',
    )
    assert.deepEqual(
      result.tools.map((t) => t.path),
      ['/hidden'],
    )
    assert.doesNotMatch(JSON.stringify(result), /private_|Private field|Access token/)
    const reasons = result.report.pages.map((p) => p.reason ?? p.tables[0].reason)
    assert.deepEqual(reasons, [
      'SITE_NO_UNIQUE_KEY',
      'SITE_TOO_FEW_ROWS',
      'SITE_AMBIGUOUS_KEY',
      'SITE_PRIVATE_FIELDS',
      'TABLE_CELL',
      'TABLE_SELECTION',
      'IDENTIFIER_HEADER',
      'SITE_TABLE_LIMIT',
    ])
    const dir = await mkdtemp(join(tmpdir(), 'site-choice-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await assert.rejects(
      cli('learn-site', a.origin + '/ambiguous', '--confirm-read', '--tools', dir),
      (err) => {
        assert.equal(err.code, 1)
        assert.equal(JSON.parse(err.stdout).report.summary.generated, 0)
        return true
      },
    )
    const choice = result.report.pages[2].tables[0].choices[0]
    const argv = choice.argv.slice(2).map((x) => (x === '<directory>' ? dir : x))
    await cli(...argv)
    assert.equal((await loadTools(dir))[0].contract.key, 'name')
  },
)

test('passive hints never include field values, destinations, credentials or consent flags', async (t) => {
  const app = await foundry()
  t.after(app.close)
  app.pages['/calculator'] =
    '<input type="number"><button onclick="fetch(\'/private\')">Estimate</button><output>Waiting</output>'
  app.pages['/signin'] =
    '<form method="get" action="/private"><input type="password" name="credential"><button>Enter</button></form>'
  const { report, tools } = await discoverSite(
    [app.origin + '/calculator', app.origin + '/signin'],
    'site',
  )
  assert.equal(tools.length, 0)
  assert.equal(report.pages[0].opportunities[0].kind, 'widget')
  assert.deepEqual(report.pages[1].opportunities, [])
  assert.deepEqual(
    app.requests.map((r) => r.path),
    ['/calculator', '/signin'],
  )
  assert.doesNotMatch(
    JSON.stringify(report),
    /private|credential|password|confirm-widget|confirm-write/,
  )
})
