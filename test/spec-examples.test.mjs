import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { authorizedTools } from '../dist/catalog.js'
import { capability, learned, loadTools } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'
import {
  describeSpec,
  isSpecIdentity,
  learnSpecExamples,
  prepareSpecExamples,
  runSpec,
  specContract,
} from '../dist/spec/index.js'
import { catalogue, document, samples, candidates } from '../examples/spec-examples/catalogue.mjs'
import { generate } from '../dist/generate/index.js'
import { inspect } from '../dist/generate/inspect.js'
import { commands } from '../examples/walkthrough/support.mjs'

const name = 'exhibit_location'
const one = ['museum_inventory']
const request = { key: 'J64' }
const expected = { item: '深海', hall: 'H-40' }
const clone = structuredClone
const problem = (code) => ({ message: 'SPEC_EXAMPLES_' + code })
const learn = (app, data = samples, approved = candidates, doc = document) =>
  learnSpecExamples(doc, app.origin, name, data, approved)
async function live(t) {
  const app = await catalogue()
  app.routes = () => app.requests.map((r) => r.url)
  t.after(app.close)
  return app
}
async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-spec-examples-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, ...commands(root) }
}
const file = resolve('examples/spec-examples/openapi.json')
const sampleFile = resolve('examples/spec-examples/samples.json')
const base = (app) => [
  'import-spec',
  file,
  '--origin',
  app.origin,
  '--tools',
  'tools',
  '--name',
  name,
  '--examples',
  sampleFile,
]
const selected = candidates.flatMap((id) => ['--candidate', id])

test('CLI learns one documented operation, local key and nested aliases, then a real SDK client can query an unseen record', async (t) => {
  const app = await live(t)
  const { root, run } = await sandbox(t)
  const args = [...base(app), ...selected, '--confirm-read']
  const report = await run(...args)
  assert.equal(report.authorization, 'none')
  assert.equal(report.name, name)
  assert.equal(report.operation, 'museum_inventory')
  assert.deepEqual(report.lookup, { key: 'code', minItems: 1, maxItems: 64 })
  assert.deepEqual(report.examples.bindings, [
    { column: 'title', alias: 'item' },
    { column: 'display_hall', alias: 'hall' },
  ])
  assert.deepEqual(app.routes(), ['/museum', '/reserve', '/museum'])
  const dir = join(root, 'tools')
  const [spec] = await loadTools(dir)
  const c = spec.contract
  assert.deepEqual(c.examples, report.examples)
  assert.deepEqual(c.examples.candidates, candidates)
  assert.equal(c.examples.training, 2)
  assert.equal(c.examples.heldOut, 1)
  assert.equal(c.source.pointer, '#/paths/~1museum/get')
  assert.equal(c.projection.length, 5)
  assert.deepEqual(c.parameters, [])
  assert.deepEqual(c.inputs, [{ name: 'key', min: 3, max: 3 }])
  assert.deepEqual(c.outputs, [
    { name: 'item', min: 1, max: 80 },
    { name: 'hall', min: 4, max: 4 },
  ])
  assert.doesNotMatch(
    JSON.stringify([spec, report, describeSpec(c)]),
    /X17|Y38|Z12|J64|湖畔|林间|溪谷|深海|H-10|archive_inventory|Public inventory rows/,
  )
  assert.deepEqual(authorizedTools([spec], { allowOrigin: [], allowWrite: [] }), [])
  const before = await readFile(resolve(root, report.file), 'utf8')
  await assert.rejects(run(...args), /already exists/)
  assert.equal(await readFile(resolve(root, report.file), 'utf8'), before)
  assert.equal(app.requests.length, 3)
  await withClient(
    dir,
    { allowOrigin: [app.origin], allowWrite: [], only: [name] },
    async (client) => {
      const tools = (await client.listTools()).tools
      assert.deepEqual(
        tools.map((t) => t.name),
        [name],
      )
      assert.equal(tools[0].annotations.readOnlyHint, true)
      assert.deepEqual(Object.keys(tools[0].outputSchema.properties), ['item', 'hall'])
      await assert.rejects(call(client, name, { key: 'J' }))
      await assert.rejects(call(client, name, { ...request, operation: 'archive_inventory' }))
      assert.equal(app.requests.length, 3)
      assert.deepEqual(await call(client, name, request), expected)
    },
  )
  assert.deepEqual(app.routes(), ['/museum', '/reserve', '/museum', '/museum'])
  assert.ok(app.requests.every((r) => r.method === 'GET'))
})

test('missing or conflicting CLI approvals, invalid examples and unsupported candidates are rejected before all GET requests', async (t) => {
  const app = await live(t)
  const { root, run } = await sandbox(t)
  for (const flags of [
    selected,
    ['--confirm-read'],
    [...selected, '--confirm-read', '--operation', one[0]],
    [...selected, '--confirm-read', '--lookup-key', 'code'],
  ])
    await assert.rejects(run(...base(app), ...flags), /SPEC_EXAMPLES_OPTIONS/)
  assert.deepEqual(await readdir(root), [])
  for (const approved of [
    [],
    [...candidates, one[0]],
    ['unknown'],
    ['api_key'],
    ['PrivateEmail'],
    Array.from({ length: 9 }, (_, i) => 'op' + i),
  ])
    await assert.rejects(
      learn(app, samples, approved),
      /SPEC_(UNKNOWN_OPERATION|EXAMPLES_CANDIDATES)/,
    )
  for (const d of [
    (d, g) => {
      d.paths['/reserve'] = { post: g }
    },
    (d, g) =>
      (g.parameters = [{ name: 'kind', in: 'query', required: true, schema: { type: 'string' } }]),
    (d, g) => (g.security = [{ x: [] }]),
    (d, g) => (g.servers = [{ url: 'https://example.invalid' }]),
    (d, g) => (g.responses['401'] = { description: 'private' }),
    (d, g) => (g.responses['200'] = { $ref: './other.json' }),
    (d) => (d.paths['/other'] = clone(d.paths['/reserve'])),
    (d) => {
      const row = d.components.schemas.Exhibit
      row.properties.contactEmail = { type: 'string' }
      row.required.push('contactEmail')
    },
  ]) {
    const copy = clone(document)
    d(copy, copy.paths['/reserve'].get)
    await assert.rejects(learn(app, samples, candidates, copy), problem('CANDIDATES'))
  }
  for (const origin of ['https://example.invalid', 'http://localhost:3000', app.origin + '/museum'])
    await assert.rejects(
      learnSpecExamples(document, origin, name, samples, candidates),
      /SPEC_INVALID_ORIGIN/,
    )
  for (const edit of [
    (s) => s.pop(),
    (s) => s.push(...s, ...s, ...s, ...s),
    (s) => (s[2].input = s[0].input),
    (s) => (s[2].input.key = '   '),
    (s) => (s[1].input.other = 'extra'),
    (s) => (s[0].output.item = 5),
    (s) => delete s[2].output.item,
    (s) => s.forEach((r) => (r.output = { key: r.output.hall })),
    (s) => s.forEach((r) => (r.output = { label: r.output.item, Label: r.output.hall })),
    (s) => s.forEach((r) => (r.output.email = r.output.item)),
    (s) => s.forEach((r) => (r.output = {})),
    (s) => (s[1].output.item = s[0].output.item),
  ]) {
    const data = clone(samples)
    edit(data)
    await assert.rejects(learn(app, data), /SPEC_EXAMPLES_(INVALID|VARIATION)/)
  }
  assert.deepEqual(app.requests, [])
})

test('preparation is offline and freezes approvals, document constraints and samples before the first read', async (t) => {
  const app = await live(t)
  const doc = clone(document)
  const approved = [...candidates].reverse()
  const data = clone(samples)
  const execute = prepareSpecExamples(doc, app.origin, name, data, approved)
  assert.deepEqual(app.requests, [])
  doc.paths = {}
  doc.components.schemas.Exhibit.properties.title.maxLength = 1
  data[0].output.item = 'changed after preparation'
  data[2].input.key = 'bad'
  approved.push('archive_inventory')
  const first = await execute()
  assert.deepEqual(first.contract.examples.candidates, candidates)
  assert.deepEqual(app.routes(), ['/museum', '/reserve', '/museum'])
  const again = await learn(app)
  assert.deepEqual(first, again)
  assert.deepEqual(await runSpec(app.origin, first.contract, request), expected)
})

test('training ambiguity across operations, key columns and output columns cannot be settled by a favorable holdout', async (t) => {
  const app = await live(t)
  // The archive agrees only on training. Looking at the third answer now
  // could pick the right operation, but would invalidate the holdout.
  app.archive[0].title = '不同'
  await assert.rejects(learn(app, samples, [...one, 'archive_inventory']), problem('AMBIGUOUS'))
  assert.deepEqual(app.routes(), ['/archive', '/museum'])
  for (const attribute of ['code', 'title']) {
    const doc = clone(document)
    const row = doc.components.schemas.Exhibit
    row.properties.backup = { type: 'string' }
    row.required.push('backup')
    for (const r of app.museum) r.backup = r.code === 'Z12' ? 'new' : r[attribute]
    const before = app.requests.length
    await assert.rejects(learn(app, samples, one, doc), problem('AMBIGUOUS'))
    assert.equal(app.requests.length, before + 1)
  }
  for (const r of app.museum) delete r.backup
  const duplicates = samples.map((r) => ({
    ...r,
    output: { first: r.output.item, second: r.output.item },
  }))
  await assert.rejects(learn(app, duplicates, one), problem('NO_MATCH'))
})

test('the chosen route must pass a new independent read without any fallback to another candidate', async (t) => {
  const app = await live(t)
  const respond = app.state.reply
  for (const [change, reason] of [
    [() => (app.museum[0].title = 'changed holdout'), 'HOLDOUT'],
    [() => (app.museum[1].title = 'changed training'), 'DRIFT'],
    [() => delete app.museum[2].display.open, 'UNAVAILABLE'],
  ]) {
    let count = 0
    const original = clone(app.museum)
    app.state.reply = (req, res) => {
      if (req.url === '/museum' && ++count === 2) change()
      respond(req, res)
    }
    await assert.rejects(learn(app), problem(reason))
    assert.deepEqual(app.routes().slice(-3), ['/museum', '/reserve', '/museum'])
    app.museum.splice(0, app.museum.length, ...original)
  }
  app.state.reply = respond
  const wrong = clone(samples)
  wrong[2].output.hall = 'X-12'
  await assert.rejects(learn(app, wrong), problem('HOLDOUT'))
  assert.deepEqual(app.routes().slice(-3), ['/museum', '/reserve', '/museum'])
})

test('an unavailable competitor or an invalid row is never treated as proof of a unique explanation', async (t) => {
  const app = await live(t)
  const respond = app.state.reply
  const valid = JSON.stringify(app.reserve)
  for (const [status, headers, body = valid] of [
    [302, { location: '/archive' }],
    [401, {}],
    [200, { 'Set-Cookie': 'test=1' }],
    [200, { Link: '</archive>; rel="next"' }],
    [200, {}, '[]'],
    [200, {}, valid.replace('"serial":2', '"serial":"2"')],
    [200, {}, valid.replace('"serial":2', '"serial":3,"serial":2')],
    [200, {}, valid.replace('"open":true', '"unexpected":true')],
    [200, {}, Buffer.alloc(513 * 1024, 65)],
  ]) {
    app.state.reply = (req, res) =>
      req.url === '/reserve'
        ? res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(body)
        : respond(req, res)
    const count = app.requests.length
    await assert.rejects(learn(app), problem('UNAVAILABLE'))
    assert.deepEqual(app.routes().slice(count), ['/museum', '/reserve'])
  }
  app.state.reply = respond
  // Even a duplicate entirely outside the training keys invalidates the index.
  app.museum[2].code = app.museum[0].code
  await assert.rejects(learn(app, samples, one), problem('NO_MATCH'))
})

test('integer keys, nested booleans and reordered rows retain exact types through runtime reads', async (t) => {
  const app = await live(t)
  const data = [
    { input: { key: '1' }, output: { available: 'true', label: '溪谷' } },
    { input: { key: '2' }, output: { available: 'false', label: '湖畔' } },
    { input: { key: '3' }, output: { available: 'true', label: '深海' } },
  ]
  const { contract } = await learn(app, data)
  assert.equal(contract.lookup.key, 'serial')
  assert.deepEqual(contract.outputs[0].choices, ['true', 'false'])
  const n = app.requests.length
  for (const key of ['04', '4.0', '0', '5001', 'x', '4 '])
    await assert.rejects(runSpec(app.origin, contract, { key }), /SPEC_INVALID_INPUT/)
  assert.equal(app.requests.length, n)
  app.museum.reverse()
  assert.deepEqual(await runSpec(app.origin, contract, { key: '4' }), {
    available: 'false',
    label: '林间',
  })
  app.museum.at(-1).serial = 4
  await assert.rejects(runSpec(app.origin, contract, { key: '4' }), /SPEC_INVALID_RESPONSE/)
  app.museum.at(-1).serial = 1
  delete app.museum.at(-1).display.hall
  await assert.rejects(runSpec(app.origin, contract, { key: '4' }), /SPEC_INVALID_RESPONSE/)
  assert.ok(
    app
      .routes()
      .slice(n)
      .every((url) => url === '/museum'),
  )
})

test('alias identity, endpoint and schema bindings survive serialization and reject changed manifests offline', async (t) => {
  const app = await live(t),
    other = await live(t)
  const spec = await learn(app)
  const saved = JSON.parse(JSON.stringify(learned(spec)))
  const c = saved.contract
  const path = '/' + name
  assert.ok(isSpecIdentity(name, path, c, app.origin))
  assert.ok(!isSpecIdentity(c.operation, '/' + c.operation, c, app.origin))
  assert.ok(!isSpecIdentity(name, path, c, other.origin))
  assert.ok(!capability.safeParse({ ...saved, origin: other.origin }).success)
  await assert.rejects(runSpec(other.origin, c, request), /SPEC_INVALID_INPUT/)
  assert.deepEqual(other.requests, [])
  const n = app.requests.length
  for (const edit of [
    (c) => (c.operation = 'reserve_inventory'),
    (c) => (c.source.documentDigest = '0'.repeat(64)),
    (c) => (c.projection.at(-1).rule.choices = ['true']),
    (c) => (c.lookup.key = 'title'),
    (c) => (c.lookup.maxItems = 4),
    (c) => (c.examples.training = 3),
    (c) => (c.examples.heldOut = 2),
    (c) => (c.examples.name = 'another_location'),
    (c) => c.examples.candidates.push('archive_inventory'),
    (c) => (c.examples.bindings[0].column = 'serial'),
    (c) => (c.examples.bindings[0].alias = 'another'),
    (c) => c.examples.bindings.push(c.examples.bindings[0]),
    (c) => (c.examples.targetDigest = '1'.repeat(64)),
    (c) => (c.examples.binding = '2'.repeat(64)),
    (c) => (c.examples.source = '/archive'),
    (c) => c.outputs.shift(),
    (c) => delete c.examples,
  ]) {
    const changed = clone(c)
    edit(changed)
    assert.equal(specContract.safeParse(changed).success, false)
    await assert.rejects(runSpec(app.origin, changed, request), /SPEC_INVALID_BINDING/)
  }
  assert.equal(app.requests.length, n)
})

test('the maximum twelve demonstrations still cost one training read and one holdout read', async (t) => {
  const app = await live(t)
  const data = Array.from({ length: 12 }, (_, i) => ({
    input: { key: 'A' + (10 + i) },
    output: { label: '展品' + i },
  }))
  app.rows.set(
    '/museum',
    data.map((s, i) => ({
      code: s.input.key,
      title: s.output.label,
      serial: i + 1,
      display: { hall: 'H-10', open: true },
    })),
  )
  const { contract } = await learn(app, data, one)
  assert.equal(contract.examples.training, 11)
  assert.equal(contract.examples.heldOut, 1)
  assert.deepEqual(app.routes(), ['/museum', '/museum'])
})

test('an inline project approves each operation independently and preserves the recorded scope on inspection', async (t) => {
  const app = await live(t)
  const { root, save } = await sandbox(t)
  const source = {
    kind: 'spec-examples',
    origin: app.origin,
    name,
    candidates,
    document,
    examples: samples,
  }
  const project = {
    version: 1,
    name: 'gallery_label',
    sources: [source],
    examples: [
      { input: { id: 'X17' }, output: { label: '湖畔' } },
      { input: { id: 'Y38' }, output: { label: '林间' } },
      { input: { id: 'J64' }, output: { label: '深海' } },
    ],
  }
  await save('good.json', project)
  await save('drift.json', { ...project, sources: [{ ...source, candidates: one }] })
  const task = join(root, 'good.json')
  const target = join(root, 'published')
  const policy = {
    allowOrigin: [app.origin],
    allowWrite: [],
    confirmRead: true,
    confirmSamples: true,
    allowOperation: candidates,
  }
  const make = (patch) => generate(task, join(root, 'tools'), target, { ...policy, ...patch })
  await assert.rejects(make({ allowOperation: one }), /GENERATE_OPERATION_REQUIRED/)
  await assert.rejects(make({ allowOrigin: [] }), /GENERATE_ORIGIN_REQUIRED/)
  await assert.rejects(make({ confirmRead: false }), /GENERATE_CONFIRM_READ/)
  assert.deepEqual(app.requests, [])
  const report = await make({})
  assert.equal(report.verification.passed, 3)
  assert.ok(app.routes().every((s) => s === '/museum' || s === '/reserve'))
  const count = app.requests.length
  await inspect([task], target, { ...policy, pin: report.pin })
  await assert.rejects(
    inspect([join(root, 'drift.json')], target, { ...policy, pin: report.pin }),
    /REFRESH_SOURCE/,
  )
  assert.equal(app.requests.length, count)
})
