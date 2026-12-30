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
import { runTable, tableContract } from '../dist/table/index.js'
import { archive, stock, studio } from '../examples/cards/app.mjs'

const cli = (...args) =>
  promisify(execFile)(process.execPath, ['dist/cli.js', ...args], { timeout: 30000 })
const card = (id, name) =>
  `<article><dl><dt>ID</dt><dd>${id}</dd><dt>Item</dt><dd>${name}</dd></dl></article>`
const pair = card('A', 'Ash') + card('B', 'Birch')
const group = (title, cards = pair) => `<section><h2>${title}</h2>${cards}</section>`
const href = (app, path) => app.origin + path

test(
  'learn-site CLI and MCP keep identical card and table keys apart',
  { timeout: 60000 },
  async (t) => {
    const app = await studio()
    t.after(app.close)
    const dir = await mkdtemp(join(tmpdir(), 'cards-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const { stdout } = await cli(
      'learn-site',
      app.origin,
      href(app, '/events'),
      '--prefix',
      'cards',
      '--confirm-read',
      '--tools',
      dir,
    )
    const { authorization, report } = JSON.parse(stdout)
    assert.equal(authorization, 'none')
    assert.deepEqual(report.summary, {
      requested: 2,
      inspected: 2,
      rejected: 0,
      tables: 1,
      cards: 2,
      generated: 3,
      skipped: 0,
    })
    const [root, events] = report.pages
    const now = root.cards[0].tool
    const then = root.tables[0].tool
    assert.notEqual(now, then)
    assert.equal(root.cards[0].rows, 2)
    assert.equal(events.cards[0].key, 'column_1')
    const tools = await loadTools(dir)
    assert.doesNotMatch(
      JSON.stringify([report, tools]),
      /Retired stock|Indigo ink|IN-03|W-15|蓝染|\/details/,
    )
    const get = (name) => tools.find((tool) => tool.name === name).contract
    assert.equal(Object.hasOwn(get(then), 'cards'), false)
    assert.deepEqual(get(now).cards, { container: 'section', grouping: 'flat' })
    assert.deepEqual(get(events.cards[0].tool).cards, { container: 'main', grouping: 'wrapped' })
    const c = get(now)
    for (const override of [
      { cards: { ...c.cards, selector: 'article' } },
      { cards: { ...c.cards, grouping: 'mixed' } },
      { headings: c.columns.map((x) => x.header) },
    ])
      assert.equal(tableContract.safeParse({ ...c, ...override }).success, false)
    await assert.rejects(
      runtimeFor(dir, { allowOrigin: [], allowWrite: [] }),
      /No tools authorized/,
    )
    assert.deepEqual(
      app.requests.map((x) => x.path),
      ['/', '/events'],
    )
    await withClient(dir, { allowOrigin: [app.origin], allowWrite: [] }, async (client) => {
      const list = (await client.listTools()).tools
      assert.equal(list.length, 3)
      assert.ok(list.every((item) => item.annotations.readOnlyHint))
      const current = () => call(client, now, { sku: 'IN-03' })
      const past = () => call(client, then, { sku: 'IN-03' })
      assert.deepEqual(await current(), { sku: 'IN-03', item: 'Indigo ink', available: '24' })
      assert.equal((await past()).available, '10')
      assert.equal(
        (await call(client, events.cards[0].tool, { column_1: 'W-23' })).column_2,
        '蓝染',
      )
      app.pages['/'] = stock.replace('24', '29')
      assert.equal((await current()).available, '29')
      await assert.rejects(past(), /TABLE_DRIFT/)
      app.pages['/'] = archive
      await assert.rejects(current(), /CARD_DRIFT/)
      app.pages['/'] = stock.replace('BR-41', 'IN-03')
      await assert.rejects(current(), /CARD_DUPLICATE_KEY/)
      app.pages['/'] = stock.replace('17', '<span hidden>other</span>17')
      await assert.rejects(current(), /CARD_VALUE/)
      app.pages['/'] = '<link rel="stylesheet" href="/private.css">' + stock
      await assert.rejects(current(), /CARD_PAGE/)
    })
    assert.ok(
      app.requests.every(
        (r) => r.method === 'GET' && !r.cookie && ['/', '/events'].includes(r.path),
      ),
    )
  },
)

test('reject ambiguous, private, malformed and partially hidden groups without guessing', async (t) => {
  const app = await studio()
  t.after(app.close)
  const invalid = [
    [card('A', 'Ash'), 'SITE_TOO_FEW_ROWS'],
    [pair.replace('<dd>B', '<dd>A'), 'SITE_NO_UNIQUE_KEY'],
    [pair.replaceAll('Item', 'SKU'), 'SITE_AMBIGUOUS_KEY'],
    [pair.replaceAll('Item', 'id'), 'CARD_HEADER'],
    [pair.replaceAll('Item', 'Password'), 'SITE_PRIVATE_FIELDS'],
    [pair.replace('Ash', '<span aria-hidden="true">secret</span>Ash'), 'CARD_VALUE'],
    [pair.replace('Ash', 'Ash</dd><dd>other'), 'CARD_STRUCTURE'],
    [pair.replace('Ash', '<span style="opacity:0">secret</span>Ash'), 'CARD_VALUE'],
    [pair.replace('Ash', '<input value="secret">'), 'CARD_STRUCTURE'],
    [pair.replace('<dl>', '<dl>stray'), 'CARD_STRUCTURE'],
    [pair.replace('Item', 'Species'), 'CARD_DRIFT'],
    [pair.replace('<dt>ID', '<dt hidden>ID'), 'CARD_HEADER'],
  ]
  app.pages['/'] = invalid.map(([html], i) => group('Title ' + i, html)).join('')
  app.pages['/duplicate'] = group('Same') + group('Same')
  app.pages['/unnamed'] = '<section>' + pair + '</section>' + group('Extra')
  app.pages['/noid'] = pair.replaceAll('ID', 'Name')
  app.pages['/none'] = '<section hidden>' + pair + '</section><form>' + group('Form') + '</form>'
  app.pages['/many'] = app.pages['/'] + group('Extra') + archive
  app.pages['/large'] = group('Large', pair + '<article hidden></article>'.repeat(999))
  const { tools, report } = await discoverSite(
    ['/', '/duplicate', '/unnamed', '/noid', '/none', '/many', '/large'].map((path) =>
      href(app, path),
    ),
    'cards',
  )
  const pages = report.pages
  assert.deepEqual(
    pages[0].cards.map((item) => item.reason),
    invalid.map(([, reason]) => reason),
  )
  assert.deepEqual(
    pages[1].cards.map((item) => item.reason),
    ['CARD_SELECTION', 'CARD_SELECTION'],
  )
  assert.equal(pages[2].cards[0].reason, 'CARD_SELECTION')
  assert.equal(pages[2].cards[1].status, 'ready')
  assert.equal(pages[3].cards[0].reason, 'SITE_AMBIGUOUS_KEY')
  assert.equal(pages[4].cards, undefined)
  assert.equal(pages[5].reason, 'CARD_GROUP_LIMIT')
  assert.equal(pages[6].cards[0].reason, 'CARD_LIMIT')
  assert.equal(tools.length, 1)
  assert.doesNotMatch(JSON.stringify([tools, report]), /secret|Password|Birch|Ash|other/)
})

test(
  'pin group, field order, wrapping and uniqueness on each read',
  { timeout: 60000 },
  async (t) => {
    const app = await studio()
    t.after(app.close)
    const data = pair.replaceAll('ID', 'Name').replace('Birch', 'Ash')
    app.pages['/'] = group('A', data) + group('B', data.replaceAll('Ash', 'Elm'))
    const { tools, report } = await discoverSite([app.origin], 'trees')
    assert.equal(report.pages[0].cards[0].reason, 'SOLE_UNIQUE_COLUMN')
    const lookup = (name = 'A') => runTable(app.origin, '/', tools[0].contract, { name })
    app.pages['/'] = group('B', data.replaceAll('Ash', 'Elm')) + group('A', data)
    assert.equal((await lookup()).item, 'Ash')
    await assert.rejects(lookup('Z'), /CARD_NOT_FOUND/)
    for (const html of [
      group('C', data),
      group('A', data).replaceAll('section', 'div'),
      group('A', data.replaceAll(/<dt>.*?<\/dd>/g, '<div>$&</div>')),
      group('A', data.replaceAll(/(<dt>Name.*?<\/dd>)(<dt>Item.*?<\/dd>)/g, '$2$1')),
      group('A', data.replace('Ash', 'Birch')),
    ]) {
      app.pages['/'] = html
      await assert.rejects(lookup(), /CARD_DRIFT/)
    }
    app.pages['/'] = group('A', data) + group('A', data)
    await assert.rejects(lookup(), /CARD_DRIFT/)
    app.pages['/'] = (res) => res.writeHead(302, { location: '/events' }).end()
    await assert.rejects(lookup(), /CARD_PAGE/)
    const count = app.requests.length
    await assert.rejects(
      runTable(app.origin, '/?path', tools[0].contract, { name: 'A' }),
      /CARD_TARGET/,
    )
    assert.equal(app.requests.length, count)
    assert.ok(app.requests.every((r) => r.path === '/'))
  },
)
