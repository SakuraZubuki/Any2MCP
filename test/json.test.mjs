import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { warehouse } from '../examples/json/warehouse.mjs'
import { learnJson, runJson } from '../dist/json/index.js'
import { learned, loadTools, saveTool, capability } from '../dist/capability.js'
import { catalog, authorizedTools } from '../dist/catalog.js'
import { reviewCatalogs } from '../dist/maintenance/compare.js'
import { withClient, call } from '../dist/client.js'

const examples = resolve('examples/json/examples.json')
const samples = JSON.parse(await readFile(examples, 'utf8'))
const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-learn-json-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function local(t, handle) {
  const seen = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    seen.push([req.method, url.pathname, url.searchParams])
    const value = handle(url.searchParams, res, req)
    if (!res.writableEnded)
      res
        .writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        .end(JSON.stringify(value))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  return { url: origin + '/items', origin, seen }
}
const single = {
  version: 1,
  examples: [1, 2, 3].map((i) => ({
    input: { item: 'item ' + i, locale: 'l' + i },
    query: { lang: 'l' + i, code: 'item ' + i },
    output: { quantity: 3 * i, available: i % 2 === 1, title: 'P' + i },
  })),
}
const response = (i) => ({
  meta: { audit: 'ignored-metadata' },
  data: { detail: { count: 3 * i, active: i % 2 === 1 }, display: 'P' + i },
})
test('JSON Server learns aliases, nested values and pagination, with explicit consent and no implicit grants', async (t) => {
  const dir = await setup(t)
  const app = await warehouse()
  t.after(app.close)
  const flags = [
    'learn-json',
    app.url,
    '--name',
    'inventory',
    '--examples',
    examples,
    '--tools',
    dir,
  ]
  await assert.rejects(cli(...flags), /confirm-read/)
  assert.equal(app.seen.length, 0)
  const report = await cli(...flags, '--confirm-read')
  assert.equal(report.requests, 4)
  assert.equal(report.authorization, 'none')
  assert.deepEqual(
    app.seen.map((path) => new URL(path, app.origin).searchParams.get('_page')),
    ['1', '2', '1', '1'],
  )
  await assert.rejects(cli(...flags, '--confirm-read'), /already exists/i)
  assert.equal(app.seen.length, 4)
  const tools = await loadTools(dir)
  const [tool] = tools
  assert.equal(tool.evidence.source, 'observed-json')
  assert.deepEqual(tool.contract.query, ['bin'])
  assert.equal(tool.contract.collection, '/data')
  assert.deepEqual(
    tool.contract.columns.map((c) => c.pointer),
    ['/product/details/name', '/inventory/units'],
  )
  assert.doesNotMatch(JSON.stringify(tool), /Pencil|Scissors|East|West|excluded|Envelope/)
  const grants = { allowOrigin: [app.origin], allowWrite: [], only: ['inventory'] }
  assert.equal(authorizedTools(tools, { allowOrigin: [], allowWrite: [] }).length, 0)
  assert.deepEqual(catalog(tools).tools[0].args, [
    '--allow-origin',
    app.origin,
    '--only',
    'inventory',
  ])
  await withClient(dir, grants, async (client) => {
    const listed = (await client.listTools()).tools
    assert.equal(listed[0].annotations.readOnlyHint, true)
    for (const aisle of [
      '北 & 南',
      'Drawer',
      'Missing',
      ...Array.from({ length: 20 }, (_, i) => 'Bin ' + (i + 1)),
    ]) {
      const expected = app.expected.get(aisle) ?? []
      const result = await call(client, 'inventory', { aisle })
      assert.deepEqual(JSON.parse(result.rows), expected)
      assert.deepEqual(result, {
        rows: JSON.stringify(expected),
        count: String(expected.length),
        label: expected.length === 1 ? expected[0].label : '',
        stock: expected.length === 1 ? String(expected[0].stock) : '',
      })
    }
    const before = app.seen.length
    await assert.rejects(call(client, 'inventory', { aisle: 'East', page: '2' }))
    await assert.rejects(call(client, 'inventory', { aisle: '  ' }))
    assert.equal(app.seen.length, before)
    app.products.find((item) => item.bin === 'Drawer').inventory.units = '21'
    await assert.rejects(call(client, 'inventory', { aisle: 'Drawer' }), /JSON_FIELD_DRIFT/)
  })
  const changed = structuredClone(tool)
  changed.contract.columns[0].pointer = '/product/details/newName'
  assert.ok(!capability.safeParse(changed).success)
  const diff = reviewCatalogs([tool], [learned(changed)])
  assert.ok(diff.tools[0].risks.includes('RESULT_CHECK_CHANGED'))
  assert.doesNotMatch(JSON.stringify(diff), /newName|Pencil/)
})

test('unambiguous inputs and typed nested fields are inferred before using the holdout', async (t) => {
  const { url, seen, origin } = await local(t, (q) => response(Number(q.get('code').slice(5))))
  const { spec } = await learnJson(url, single)
  assert.deepEqual(spec.contract.query, ['code', 'lang'])
  const dir = await setup(t)
  await saveTool(dir, learned({ name: 'find', ...spec }))
  await withClient(dir, { allowOrigin: [origin], allowWrite: [] }, async (client) => {
    assert.deepEqual(await call(client, 'find', { item: 'item 4', locale: 'x&code=other' }), {
      quantity: '12',
      available: 'false',
      title: 'P4',
    })
  })
  assert.ok(seen.every(([method, path]) => method === 'GET' && path === '/items'))
  assert.deepEqual(seen.at(-1)[2].getAll('code'), ['item 4'])
  assert.equal(seen.at(-1)[2].get('lang'), 'x&code=other')
  const wrong = structuredClone(single)
  wrong.examples.at(-1).output.title = 'not-the-value'
  await assert.rejects(learnJson(url, wrong), /JSON_HOLDOUT/)
  const repeated = await local(t, (q) => {
    const i = Number(q.get('code').slice(5))
    return { ...response(i), other: i === 3 ? 'different' : 'P' + i }
  })
  await assert.rejects(learnJson(repeated.url, single), /JSON_AMBIGUOUS_OUTPUT/)
  assert.equal(repeated.seen.length, 2)
})
test('invalid endpoints, unproven mappings and sensitive query fields stop before network activity', async (t) => {
  const { url, seen } = await local(t, () => ({}))
  for (const invalid of [
    url + '?k=1',
    url + '#section',
    url + '/../items',
    url.replace('127.0.0.1', 'localhost'),
    url.replace('http:', 'https:'),
  ])
    await assert.rejects(learnJson(invalid, single), /JSON_TARGET/)
  for (const change of [
    (s) => s.examples.pop(),
    (s) =>
      s.examples.forEach((e) => {
        e.query.api_key = e.input.locale
        delete e.query.lang
      }),
    (s) =>
      s.examples.forEach((e) => {
        e.input.locale = e.input.item
        e.query.lang = e.input.item
      }),
    (s) =>
      s.examples.forEach((e) => {
        e.output.quantity = 5
      }),
    (s) => (s.examples[2].query.lang = 'unseen'),
    (s) => (s.examples[1].input = s.examples[0].input),
    (s) => (s.examples[2].output.available = 'true'),
    (s) => (s.pagination = samples.pagination),
  ]) {
    const bad = structuredClone(single)
    change(bad)
    await assert.rejects(learnJson(url, bad), /JSON_/)
  }
  assert.equal(seen.length, 0)
})
test('arrays are projected only when exactly one collection explains all training records', async (t) => {
  const request = {
    version: 1,
    examples: ['one', 'two', 'three'].map((k) => ({ input: { k }, output: [{ value: k + '!' }] })),
  }
  let duplicate = false
  const { url } = await local(t, (q) => {
    const records = [{ content: q.get('k') + '!' }]
    return duplicate ? { a: records, b: records } : records
  })
  const { spec } = await learnJson(url, request)
  assert.equal(spec.contract.collection, '')
  assert.deepEqual(await runJson(url, spec.contract, { k: 'four' }), {
    count: '1',
    rows: '[{"value":"four!"}]',
    value: 'four!',
  })
  duplicate = true
  await assert.rejects(learnJson(url, request), /AMBIGUOUS_OUTPUT/)
  await assert.rejects(runJson(url, spec.contract, { k: 'five' }), /JSON_COLLECTION/)
})
test('numbered paging rejects duplicate or missing rows, variable totals and excessive pages', async (t) => {
  const real = await warehouse()
  t.after(real.close)
  const { spec } = await learnJson(real.url, samples)
  let mode = 'ok'
  const { url, seen } = await local(t, (q) => {
    const page = Number(q.get('_page'))
    const data = [
      { id: '1', product: { details: { name: 'A' } }, inventory: { units: 1 } },
      { id: '2', product: { details: { name: 'B' } }, inventory: { units: 2 } },
    ]
    if (page === 2)
      return {
        items: mode === 'changed' ? 4 : 3,
        pages: 2,
        data: mode === 'missing' ? [] : [{ ...data[0], id: mode === 'duplicate' ? '1' : '3' }],
      }
    return {
      items: mode === 'max' ? 11 : 3,
      pages: mode === 'max' ? 6 : 2,
      data,
      next: 'http://127.0.0.1:65534/unrelated',
    }
  })
  const run = () => runJson(url, spec.contract, { aisle: 'C' })
  assert.equal((await run()).count, '3')
  for (const state of ['duplicate', 'changed', 'missing', 'max']) {
    mode = state
    const n = seen.length
    await assert.rejects(run(), /JSON_(PAGINATION|DUPLICATE)/)
    assert.equal(seen.length - n, mode === 'max' ? 1 : 2)
  }
  const untested = structuredClone(samples)
  untested.pagination.size = 20
  await assert.rejects(learnJson(real.url, untested), /JSON_UNTESTED_PAGINATION/)
})
test('HTTP, encoding, budget and malformed content failures never leak response text or install a tool', async (t) => {
  const dir = await setup(t)
  for (const [status, headers, content] of [
    [302, { location: '/else' }, 'private'],
    [200, { 'set-cookie': 'x=private' }, '{}'],
    [200, { 'content-type': 'text/plain' }, 'private'],
    [200, {}, 'private'],
    [500, {}, 'private'],
    [200, {}, Buffer.from([255])],
    [200, {}, 'x'.repeat(512 * 1024 + 1)],
  ]) {
    const { url, seen } = await local(t, (_q, res) =>
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(content),
    )
    await assert.rejects(learnJson(url, single), { message: 'JSON_RESPONSE' })
    assert.equal(seen.length, 1)
  }
  const { url } = await local(t, () => ({}))
  await assert.rejects(
    cli(
      'learn-json',
      url,
      '--confirm-read',
      '--name',
      'test',
      '--examples',
      examples,
      '--tools',
      dir,
    ),
    /JSON_PAGINATION/,
  )
  await assert.rejects(access(join(dir, 'test.json')), /ENOENT/)
})
