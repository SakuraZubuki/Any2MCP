import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { capability, fingerprint, learned, loadTools } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'
import { call, pipe, withClient } from '../dist/client.js'
import { generate } from '../dist/generate/index.js'
import { compatible, inspect } from '../dist/generate/inspect.js'
import { reviewCatalogs } from '../dist/maintenance/compare.js'
import {
  describeSpec,
  importSpec,
  importSpecLookup,
  isSpecIdentity,
  runSpec,
  specContract,
} from '../dist/spec/index.js'
import { collections } from '../examples/spec-lookup/catalogue.mjs'
import { commands } from '../examples/walkthrough/support.mjs'

const origin = 'http://127.0.0.1:8401'
const recent = resolve('examples/spec/fastapi.json')
const floors = resolve('examples/spec-lookup/floors.json')
const doc = JSON.parse(await readFile(recent, 'utf8'))
const directory = JSON.parse(await readFile(floors, 'utf8'))
const operation = 'recent_exhibits'
const input = { limit: '3', key: 'Cloud study' }
const expected = { gallery_name: 'East', gallery_level: '2', on_view: 'true' }
const binding = (app) => importSpecLookup(doc, app.origin, operation, 'title').tools[0].contract
const live = async (t) => {
  const app = await collections()
  t.after(app.close)
  return app
}

test('lookup opts into exactly one array and retains both prior FastAPI tool revisions unchanged', () => {
  const plain = importSpec(doc, origin)
  assert.deepEqual(plain.report.summary, { accepted: 2, rejected: 1, skipped: 0 })
  assert.equal(plain.report.operations.at(-1).reason, 'EXPECTED_OBJECT_RESPONSE')
  assert.deepEqual(plain.tools.map(fingerprint), [
    '009db35f196629513a49b5cb7475297ddc64912b9df22583e17a592f08906295',
    'dd79c3ed855e4d343ada57316b0e1aab2dec515c35360f019342fe90b8f30a4b',
  ])
  assert.ok(plain.tools.every((t) => !Object.hasOwn(t.contract, 'lookup')))
  const { tools, report } = importSpecLookup(doc, origin, operation, 'title')
  assert.deepEqual(report.summary, { accepted: 1, rejected: 0, skipped: 2 })
  assert.deepEqual(report.operations.at(-1), { method: 'GET', operation, status: 'accepted' })
  const c = tools[0].contract
  assert.deepEqual(c.source, { ...plain.tools[0].contract.source, pointer: '#/paths/~1recent/get' })
  assert.deepEqual(c.lookup, { key: 'title', minItems: 1, maxItems: 256 })
  assert.deepEqual(c.inputs, [
    { name: 'limit', min: 1, max: 17 },
    { name: 'key', min: 1, max: 80 },
  ])
  assert.deepEqual(
    c.parameters.map((p) => p.name),
    ['limit'],
  )
  assert.deepEqual(
    c.outputs.map((p) => p.name),
    Object.keys(expected),
  )
  assert.deepEqual(
    c.projection.map((p) => p.keys.join('_')),
    ['title', ...Object.keys(expected)],
  )
  assert.match(describeSpec(c), /local only/)
  assert.equal(isSpecIdentity(operation, '/' + operation, c), true)
  const saved = learned(tools[0])
  const changed = structuredClone(saved)
  changed.contract.lookup.maxItems = 200
  assert.equal(capability.safeParse(changed).success, false)
  for (const edit of [
    (c) => delete c.lookup,
    (c) => (c.lookup.key = 'gallery_level'),
    (c) => (c.lookup.key = 'on_view'),
    (c) => (c.lookup.minItems = 0),
    (c) => (c.lookup.minItems = 257),
    (c) => (c.lookup.maxItems = 257),
    (c) => (c.lookup.source = 'other'),
    (c) => c.parameters.push({ in: 'query', name: 'key', rule: c.projection[0].rule }),
    (c) => (c.inputs.at(-1).name = 'title'),
    (c) => (c.inputs.at(-1).min = 0),
    (c) => c.outputs.push({ name: 'title', min: 1, max: 80 }),
    (c) => c.projection.shift(),
    (c) => (c.projection[0].keys = ['other', 'title']),
  ]) {
    const altered = structuredClone(c)
    edit(altered)
    assert.ok(!specContract.safeParse(altered).success)
  }
})

test('CLI requires one explicit operation, stays offline, and joins two arrays over real MCP without forwarding keys', async (t) => {
  const app = await live(t)
  const work = await mkdtemp(join(tmpdir(), 'any2mcp-spec-lookup-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const { run } = commands(work)
  const args = ['--origin', app.origin, '--tools', 'tools']
  for (const ops of [[], ['--operation', operation, '--operation', 'find_label']])
    await assert.rejects(
      run('import-spec', recent, ...args, ...ops, '--lookup-key', 'title'),
      /SPEC_LOOKUP_OPERATION/,
    )
  await assert.rejects(
    run('import-spec', recent, ...args, '--operation', operation, '--lookup-key', 'gallery_name'),
    (e) => {
      const out = JSON.parse(e.stdout)
      assert.deepEqual(out.files, [])
      assert.equal(out.report.operations.at(-1).reason, 'INVALID_LOOKUP_KEY')
      return true
    },
  )
  assert.deepEqual(await readdir(work), [])
  await writeFile(
    join(work, 'duplicate.json'),
    JSON.stringify(doc).replace('"openapi":', '"openapi":"3.1.0","openapi":'),
  )
  await assert.rejects(
    run(
      'import-spec',
      'duplicate.json',
      ...args,
      '--operation',
      operation,
      '--lookup-key',
      'title',
    ),
    /INVALID_JSON/,
  )
  for (const [file, op, key] of [
    [recent, operation, 'title'],
    [floors, 'floor_wing', 'level'],
  ]) {
    const out = await run('import-spec', file, ...args, '--operation', op, '--lookup-key', key)
    assert.equal(out.authorization, 'none')
    assert.equal(out.files.length, 1)
    assert.equal(out.report.summary.accepted, 1)
  }
  const tools = join(work, 'tools')
  const entries = await loadTools(tools)
  assert.deepEqual(authorizedTools(entries, { allowOrigin: [], allowWrite: [] }), [])
  assert.doesNotMatch(
    JSON.stringify(entries),
    /Cloud study|River light|绘画厅|The three public floors/,
  )
  assert.deepEqual(app.requests, [])
  await withClient(
    tools,
    { allowOrigin: [app.origin], allowWrite: [], only: [operation, 'floor_wing'] },
    async (client) => {
      const listed = (await client.listTools()).tools
      assert.ok(listed.every((tool) => tool.annotations.readOnlyHint))
      assert.deepEqual(listed.find((t) => t.name === 'floor_wing').inputSchema.required, ['key'])
      assert.deepEqual(await call(client, operation, input), expected)
      assert.deepEqual(
        await pipe(client, 'recent_exhibits.gallery_level', 'floor_wing.key', input),
        { wing: '绘画厅' },
      )
      await assert.rejects(call(client, operation, { ...input, limit: '1' }), /SPEC_FAILED/)
      await assert.rejects(call(client, operation, { ...input, key: ' Cloud study' }))
      await assert.rejects(call(client, 'floor_wing', { key: '02' }))
      await assert.rejects(call(client, 'floor_wing', { key: '4' }))
    },
  )
  assert.deepEqual(
    app.requests.map((r) => r.url),
    ['/recent?limit=3', '/recent?limit=3', '/floors', '/recent?limit=1'],
  )
  assert.ok(app.requests.every((r) => r.method === 'GET'))
})

test('path and query arguments retain their declared rules while the local field keeps its enum', async (t) => {
  const app = await live(t)
  const d = structuredClone(directory)
  const item = d.paths['/floors']
  d.paths = { '/sites/{site}/floors': item }
  item.parameters = [
    { name: 'site', in: 'path', required: true, schema: { type: 'string', maxLength: 12 } },
  ]
  item.get.parameters = [
    { name: 'label', in: 'query', required: true, schema: { type: 'string', maxLength: 24 } },
  ]
  d.components.schemas.Floor.properties.level.enum = [1, 2, 3]
  const { contract } = importSpecLookup(d, app.origin, 'floor_wing', 'level').tools[0]
  assert.deepEqual(contract.lookup, { key: 'level', minItems: 3, maxItems: 3 })
  assert.deepEqual(contract.inputs.at(-1).choices, ['1', '2', '3'])
  const valid = { site: '北馆', label: 'A & B', key: '2' }
  for (const patch of [
    { site: 'a/b' },
    { label: 'a'.repeat(25) },
    { key: '01' },
    { key: '1.0' },
    { key: 1 },
    { key: '0' },
    { key: undefined },
    { extra: 'x' },
  ])
    await assert.rejects(
      runSpec(app.origin, contract, { ...valid, ...patch }),
      /SPEC_INVALID_INPUT/,
    )
  assert.deepEqual(app.requests, [])
  app.state.reply = (_, res) =>
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(app.floors))
  const promise = runSpec(app.origin, contract, valid)
  valid.key = '3'
  assert.deepEqual(await promise, { wing: '绘画厅' })
  assert.equal(
    app.requests[0].url,
    '/sites/' + encodeURIComponent('北馆') + '/floors?label=A+%26+B',
  )
})

test('only one reviewed GET with a direct scalar key and bounded required object rows can compile', () => {
  for (const value of ['gallery.name', 'api_key', 'prototype', '', 'unsafe/path', true])
    assert.throws(() => importSpecLookup(doc, origin, operation, value), /SPEC_INVALID_LOOKUP_KEY/)
  for (const invalid of [undefined, ['one', 'two'], 'bad selection'])
    assert.throws(() => importSpecLookup(doc, origin, invalid, 'title'), /SPEC_INVALID_SELECTION/)
  assert.throws(() => importSpecLookup(doc, origin, 'missing', 'title'), /SPEC_UNKNOWN_OPERATION/)
  for (const bad of [
    'http://example.invalid',
    'http://127.0.0.1:100',
    'http://localhost:8000',
    origin + '/other',
  ])
    assert.throws(() => importSpecLookup(doc, bad, operation, 'title'), /SPEC_INVALID_ORIGIN/)
  for (const key of ['gallery', 'gallery_name', 'on_view', 'unknown']) {
    const { tools, report } = importSpecLookup(doc, origin, operation, key)
    assert.deepEqual(tools, [])
    assert.equal(report.operations.at(-1).reason, 'INVALID_LOOKUP_KEY')
  }
  const parameter = { in: 'query', name: 'key', required: true, schema: { type: 'string' } }
  for (const [reason, change] of [
    ['AUTH_REQUIRED', (d) => (d.security = [{ login: [] }])],
    ['AUTH_REQUIRED', (_, g) => (g.security = [{}])],
    ['AUTH_REQUIRED', (_, g) => (g.responses['401'] = { description: 'Requires login' })],
    ['SERVER_OVERRIDE', (d) => (d.servers = [{ url: 'http://example.invalid' }])],
    ['REQUEST_BODY', (_, g) => (g.requestBody = {})],
    ['METHOD_NOT_GET', (d, g) => (d.paths['/floors'] = { post: g })],
    ['DUPLICATE_OPERATION_ID', (d) => (d.paths['/other'] = { get: { operationId: 'floor_wing' } })],
    [
      'UNSUPPORTED_REFERENCE',
      (_, g) => (g.responses['200'] = { $ref: 'https://example.invalid/other' }),
    ],
    ['UNSUPPORTED_REFERENCE', (_, __, a) => (a.items = { $ref: 'other.json#/Entry' })],
    ['OPTIONAL_PARAMETER', (_, g) => (g.parameters = [{ ...parameter, required: false }])],
    ['UNSUPPORTED_PARAMETER_LOCATION', (_, g) => (g.parameters = [{ ...parameter, in: 'header' }])],
    ['LOOKUP_PARAMETER_COLLISION', (_, g) => (g.parameters = [parameter])],
    ['LOOKUP_PARAMETER_COLLISION', (_, g) => (g.parameters = [{ ...parameter, name: 'Key' }])],
    [
      'PARAMETER_LIMIT',
      (_, g) =>
        (g.parameters = Array.from({ length: 16 }, (_, i) => ({ ...parameter, name: 'q' + i }))),
    ],
    ['EXPECTED_ARRAY_RESPONSE', (_, __, a) => (a.type = 'object')],
    ['EXPECTED_OBJECT_RESPONSE', (_, __, a) => (a.items = { type: 'string' })],
    ['UNSUPPORTED_ARRAY', (_, __, a) => (a.maxItems = 257)],
    ['UNSUPPORTED_ARRAY', (_, __, a) => (a.minItems = 4)],
    ['UNSUPPORTED_ARRAY', (_, __, a) => (a.minItems = -1)],
    ['UNSUPPORTED_ARRAY', (_, __, a) => (a.maxItems = 0)],
    ['UNSUPPORTED_ARRAY', (_, __, a) => (a.uniqueItems = 'yes')],
    ['UNSUPPORTED_ARRAY', (_, __, a) => (a.prefixItems = [])],
    ['UNSUPPORTED_CONSTRAINT', (_, __, a) => (a.minItems = 1.5)],
    ['OPTIONAL_RESPONSE_FIELD', (_, __, ___, row) => row.required.shift()],
    ['OPEN_RESPONSE', (_, __, ___, row) => (row.additionalProperties = true)],
    [
      'NO_LOOKUP_OUTPUT',
      (_, __, ___, row) => {
        delete row.properties.wing
        row.required.pop()
      },
    ],
    [
      'SENSITIVE_FIELD',
      (_, __, ___, row) => {
        row.properties.password = { type: 'string' }
        row.required.push('password')
      },
    ],
    ['INVALID_LOOKUP_KEY', (_, __, ___, row) => (row.properties.level.enum = [1, 2])],
    ['INVALID_LOOKUP_KEY', (_, __, ___, row) => (row.properties.level.maximum = 2)],
  ]) {
    const d = structuredClone(directory)
    d.info.description = 'do not publish this'
    change(d, d.paths['/floors'].get, d.components.schemas.FloorList, d.components.schemas.Floor)
    const { tools, report } = importSpecLookup(d, origin, 'floor_wing', 'level')
    assert.deepEqual(tools, [], reason)
    assert.equal(report.operations[0].reason, reason)
    assert.doesNotMatch(JSON.stringify(report), /example.invalid|other.json|do not publish this/)
  }
})

test('all rows are checked even when the first one matches, and an absent or duplicate key never leaks a partial result', async (t) => {
  const app = await live(t)
  const c = binding(app)
  const [first, second, last] = app.recent
  const args = { limit: '3', key: first.title }
  const send = (body) =>
    (app.state.reply = (_, res) =>
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(body))
  for (const response of [
    [],
    first,
    null,
    [first, null],
    [first, second, second],
    [first, { ...second, title: ' ' }],
    [first, { ...second, title: '\u200b' }],
    [first, { ...second, title: 'É' }, { ...last, title: 'E\u0301' }],
    [first, { ...second, title: 42 }],
    [first, { ...second, gallery: { name: 'East' } }],
    [first, { ...second, gallery: { ...second.gallery, extra: 'not a known property' } }],
    [first, { ...second, on_view: null }],
    [first, { ...second, gallery: { ...second.gallery, level: '2' } }],
    [first, { ...second, gallery: { ...second.gallery, level: 4 } }],
    [first, { ...second, extra: true }],
    Array.from({ length: 257 }, (_, i) => ({ ...first, title: i ? 'Title ' + i : first.title })),
  ]) {
    send(JSON.stringify(response))
    await assert.rejects(runSpec(app.origin, c, args), { message: 'SPEC_INVALID_RESPONSE' })
  }
  const encoded = JSON.stringify(app.recent)
  for (const bad of [
    encoded.replace('"level":2', '"level":1,"l\\u0065vel":2'),
    encoded.replace('"level":2', '"level":2.00000000000000001'),
    encoded.replace('"level":2', '"level":2e0'),
    encoded.replace('"level":2', '"level":9007199254740993'),
    encoded.replace('"title":"Summer"', '"title":"wrong","title":"Summer"'),
    Buffer.from([255, 254]),
    Buffer.alloc(513 * 1024, 65),
  ]) {
    send(bad)
    await assert.rejects(runSpec(app.origin, c, args), { message: 'SPEC_INVALID_RESPONSE' })
  }
  send(encoded)
  await assert.rejects(runSpec(app.origin, c, { ...args, key: 'No such item' }), {
    message: 'SPEC_INVALID_RESPONSE',
  })
  const special = '制作 / 1e3 & 2.670 ? "测试"'
  send(JSON.stringify([{ ...second, title: special }]))
  assert.deepEqual(await runSpec(app.origin, c, { ...args, key: special }), expected)
  assert.ok(app.requests.every((r) => r.url === '/recent?limit=3'))
})

test('no pagination, cookies, authentication or redirects, including when a matching array was returned', async (t) => {
  const app = await live(t)
  const c = importSpecLookup(directory, app.origin, 'floor_wing', 'level').tools[0].contract
  const base = { 'Content-Type': 'application/json' }
  for (const [status, headers, data = app.floors] of [
    [302, { location: '/unexpected' }],
    [401, {}],
    [206, {}],
    [200, { 'Content-Type': 'text/plain' }],
    [200, { 'Content-Range': 'items 0-2/6' }],
    [200, { Link: '</next>; rel="next"' }],
    [200, { 'WWW-Authenticate': 'Basic' }],
    [200, { 'Set-Cookie': 'demo=1' }],
    [200, {}, app.floors.slice(0, 2)],
    [200, {}, [...app.floors, ...app.floors]],
  ]) {
    app.state.reply = (_, res) =>
      res.writeHead(status, { ...base, ...headers }).end(JSON.stringify(data))
    await assert.rejects(runSpec(app.origin, c, { key: '1' }), { message: 'SPEC_INVALID_RESPONSE' })
  }
  assert.ok(app.requests.every((r) => r.url === '/floors' && r.method === 'GET'))
})

test('inline projects verify a held-out floor and report lookup drift even when public fields match', async (t) => {
  const app = await live(t)
  const work = await mkdtemp(join(tmpdir(), 'any2mcp-spec-project-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const task = join(work, 'task.json')
  const target = join(work, 'published')
  const project = {
    version: 1,
    name: 'find_room',
    sources: [
      {
        kind: 'spec',
        origin: app.origin,
        document: directory,
        operation: 'floor_wing',
        name: 'floor_wing',
        lookupKey: 'level',
      },
    ],
    examples: [
      { input: { floor: '1' }, output: { room: '陶艺厅' } },
      { input: { floor: '2' }, output: { room: '绘画厅' } },
      { input: { floor: '3' }, output: { room: '雕塑厅' } },
    ],
  }
  const policy = { allowOrigin: [app.origin], allowWrite: [], confirmSamples: true }
  await writeFile(task, JSON.stringify(project))
  const report = await generate(task, join(work, 'tools'), target, policy)
  assert.equal(report.verification.passed, 3)
  const [observed] = await loadTools(join(target, 'tools'))
  assert.deepEqual(observed.contract.lookup, { key: 'level', minItems: 3, maxItems: 3 })
  const alternate = structuredClone(directory)
  alternate.components.schemas.FloorList.minItems = 2
  const candidate = learned(importSpecLookup(alternate, app.origin, 'floor_wing', 'level').tools[0])
  assert.deepEqual(observed.contract.inputs, candidate.contract.inputs)
  assert.deepEqual(observed.contract.outputs, candidate.contract.outputs)
  assert.ok(!compatible(observed, candidate))
  const diff = reviewCatalogs([observed], [candidate]).tools[0]
  assert.ok(diff.risks.includes('RESULT_CHECK_CHANGED'))
  assert.ok(diff.changes.some((c) => c.field === 'check.lookupDigest'))
  const count = app.requests.length
  project.sources[0].lookupKey = 'wing'
  await writeFile(task, JSON.stringify(project))
  await assert.rejects(inspect([task], target, { ...policy, pin: report.pin }), /REFRESH_SOURCE/)
  assert.equal(app.requests.length, count)
})
