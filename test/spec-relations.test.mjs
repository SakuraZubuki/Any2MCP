import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareSpecRelations } from '../dist/spec/relations.js'
import { learnSpecExamples } from '../dist/spec/index.js'
import { catalogue, document, samples, candidates } from '../examples/spec-examples/catalogue.mjs'

const museum = 'museum_inventory'
const reserve = 'reserve_inventory'
const paths = ['/museum', '/reserve']
async function live(t) {
  const app = await catalogue()
  t.after(app.close)
  return app
}
function edge(views, operation, key, column) {
  const selected = views.filter(
    ({ position: p }) => p.operation === operation && p.key === key && p.column === column,
  )
  assert.equal(selected.length, 1)
  return selected[0]
}

test('offline preparation fixes the approved operations, reads each once and keeps rows out of serialized views', async (t) => {
  const app = await live(t)
  const doc = structuredClone(document)
  const approved = [reserve, museum]
  const load = prepareSpecRelations(doc, app.origin, approved)
  assert.deepEqual(app.requests, [])
  assert.deepEqual(approved, [reserve, museum])
  approved.push('archive_inventory')
  doc.paths['/museum'].get.responses = {}
  doc.components.schemas.Exhibit.properties.title.maxLength = 1
  const views = await load()
  assert.equal(views.length, 24)
  const halls = edge(views, museum, 'code', 'display_hall')
  assert.deepEqual(
    [...halls.keys()],
    app.museum.map((row) => row.code),
  )
  assert.deepEqual(
    [...halls.keys()],
    app.museum.map((row) => row.code),
  )
  assert.equal(halls.read('J64'), 'H-40')
  assert.equal(halls.read('j64'), undefined)
  assert.equal(halls.read('unknown'), undefined)
  assert.equal(edge(views, reserve, 'code', 'display_hall').read('J64'), 'H-40')
  assert.equal(edge(views, museum, 'serial', 'code').read('1'), 'Z12')
  assert.equal(edge(views, museum, 'serial', 'code').read('01'), undefined)
  assert.equal(edge(views, museum, 'title', 'display_open').read('湖畔'), 'false')
  assert.ok(
    views.every(
      ({ position: p }) => p.key !== p.column && ['serial', 'title', 'code'].includes(p.key),
    ),
  )
  const serialized = JSON.stringify(views)
  assert.deepEqual(
    JSON.parse(serialized),
    views.map(({ position }) => ({ position })),
  )
  assert.doesNotMatch(serialized, /J64|Z12|湖畔|深海|H-40|archive_inventory|127\.0\.0\.1/)
  assert.ok(Object.isFrozen(halls) && Object.isFrozen(halls.position))
  assert.deepEqual(
    app.requests,
    paths.map((url) => ({ url, method: 'GET' })),
  )

  app.museum[2].display.hall = 'H-99'
  assert.equal(halls.read('J64'), 'H-40')
  const next = await load()
  assert.equal(edge(next, museum, 'code', 'display_hall').read('J64'), 'H-99')
  assert.equal(halls.read('J64'), 'H-40')
  assert.deepEqual(
    app.requests.map((r) => r.url),
    [...paths, ...paths],
  )
})

test('a chosen position agrees with the actual demonstration binding for both flat and nested outputs', async (t) => {
  const app = await live(t)
  const views = await prepareSpecRelations(document, app.origin, candidates)()
  const { contract: c } = await learnSpecExamples(
    document,
    app.origin,
    'find_exhibit',
    samples,
    candidates,
  )
  const before = app.requests.length
  for (const { column, alias } of c.examples.bindings) {
    const selected = edge(views, c.operation, c.lookup.key, column)
    for (const sample of samples)
      assert.equal(selected.read(sample.input.key), sample.output[alias])
  }
  assert.equal(before, 5)
  assert.equal(app.requests.length, before)
})

test('equal-value columns, keys and approved sources retain separate identities for ambiguity checks', async (t) => {
  const app = await live(t)
  const doc = structuredClone(document)
  const row = doc.components.schemas.Exhibit
  row.properties.label = { type: 'string' }
  row.required.push('label')
  for (const row of [...app.museum, ...app.archive]) row.label = row.title
  const operations = ['archive_inventory', museum]
  const views = await prepareSpecRelations(doc, app.origin, operations)()
  assert.equal(views.length, 40)
  const choices = views.filter(
    ({ position: p, read }) => p.key === 'code' && read('J64') === '深海',
  )
  assert.deepEqual(
    choices.map((v) => v.position),
    operations.flatMap((operation) => [
      { operation, key: 'code', column: 'title' },
      { operation, key: 'code', column: 'label' },
    ]),
  )
  for (const operation of operations)
    for (const key of ['title', 'label'])
      assert.equal(edge(views, operation, key, 'code').read('深海'), 'J64')
  assert.deepEqual(
    app.requests.map((r) => r.url),
    ['/archive', '/museum'],
  )
})

test('nonunique or empty columns cannot become keys and remain available as output fields', async (t) => {
  const app = await live(t)
  const load = prepareSpecRelations(document, app.origin, [museum])
  app.museum[0].title = 'É'
  app.museum[1].title = 'E\u0301'
  app.museum[1].code = app.museum[2].code
  const views = await load()
  assert.equal(views.length, 4)
  assert.ok(views.every(({ position: p }) => p.key === 'serial'))
  assert.equal(edge(views, museum, 'serial', 'code').read('2'), 'J64')
  assert.equal(edge(views, museum, 'serial', 'title').read('2'), 'E\u0301')
  app.museum[1].title = ' '
  app.museum[1].serial = 1
  assert.deepEqual(await load(), [])
  assert.equal(app.requests.length, 2)
})

test('all declarations and approvals are checked before a service is contacted', async (t) => {
  const app = await live(t)
  for (const approved of [
    [],
    [museum, museum],
    ['absent'],
    ['api_key'],
    Array.from({ length: 9 }, (_, i) => 'op' + i),
  ])
    assert.throws(() => prepareSpecRelations(document, app.origin, approved), /^Error: SPEC_/)
  for (const origin of [
    app.origin + '/extra',
    'http://localhost:8023',
    'https://example.invalid',
    'http://127.0.0.1:10',
  ])
    assert.throws(() => prepareSpecRelations(document, origin, candidates), /SPEC_INVALID_ORIGIN/)
  for (const edit of [
    (d, g) => (d.paths['/reserve'] = { post: g }),
    (d, g) => (g.servers = [{ url: 'https://example.invalid' }]),
    (d, g) => (g.security = [{}]),
    (d, g) => (g.responses['401'] = { description: 'login required' }),
    (d, g) => (g.responses['200'] = { $ref: 'other.json#/List' }),
    (d, g) =>
      (g.parameters = [{ in: 'query', name: 'term', required: true, schema: { type: 'string' } }]),
    (d, g) => (g.requestBody = {}),
    (d) => (d.paths['/backup'] = structuredClone(d.paths['/reserve'])),
    (d) => {
      const r = d.components.schemas.Exhibit
      r.properties.email = { type: 'string' }
      r.required.push('email')
    },
    (d) => {
      const r = d.components.schemas.Exhibit
      r.properties.display_hall = { type: 'string' }
      r.required.push('display_hall')
    },
  ]) {
    const d = structuredClone(document)
    edit(d, d.paths['/reserve'].get)
    assert.throws(() => prepareSpecRelations(d, app.origin, candidates), {
      message: 'SPEC_EXAMPLES_CANDIDATES',
    })
  }
  assert.deepEqual(app.requests, [])
})

test('a failed second GET stops the batch without exposing rows or following links, and a retry is fresh', async (t) => {
  const app = await live(t)
  const load = prepareSpecRelations(document, app.origin, candidates)
  const reply = app.state.reply
  const rows = JSON.stringify(app.reserve)
  for (const [status, headers, body = rows] of [
    [301, { location: '/archive' }],
    [401, {}],
    [200, { 'Set-Cookie': 'synthetic=1' }],
    [200, { Link: '</archive>; rel="next"' }],
    [200, { 'Content-Type': 'text/plain' }],
    [200, {}, '[]'],
    [200, {}, rows.replace('"serial":3', '"serial":1,"serial":3')],
    [200, {}, rows.replace('"open":false', '"other":"private test marker"')],
    [200, {}, rows.replace('"open":false', '"open":"false"')],
    [200, {}, JSON.stringify(Array(65).fill(app.reserve[0]))],
    [200, {}, Buffer.alloc(513 * 1024, 65)],
  ]) {
    const n = app.requests.length
    app.state.reply = (req, res) =>
      req.url === '/reserve'
        ? res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(body)
        : reply(req, res)
    await assert.rejects(load(), { message: 'SPEC_RELATIONS_UNAVAILABLE' })
    assert.deepEqual(
      app.requests.slice(n).map((r) => r.url),
      paths,
    )
  }
  app.state.reply = reply
  app.museum[2].title = '海湾'
  assert.equal(edge(await load(), museum, 'code', 'title').read('J64'), '海湾')
})
