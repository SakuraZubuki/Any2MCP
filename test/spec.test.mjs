import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { catalogue } from '../examples/spec/catalogue.mjs'
import { loadTools } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'
import { call, pipe, withClient } from '../dist/client.js'
import { importSpec, isSpecIdentity, runSpec, specContract } from '../dist/spec/index.js'

const fixture = 'examples/spec/fastapi.json'
const doc = JSON.parse(await readFile(fixture, 'utf8'))
const origin = 'http://127.0.0.1:3002'
const route = '/exhibits/{number}'
const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
const policy = (origin) => ({ allowOrigin: [origin], allowWrite: [] })
function legacy() {
  const d = structuredClone(doc)
  const get = d.paths[route].get
  d.openapi = '3.0.3'
  d.paths = { '/works/{code}': { parameters: [{ $ref: '#/components/parameters/Code' }], get } }
  d.components.parameters = {
    Code: {
      in: 'path',
      name: 'code',
      required: true,
      schema: { $ref: '#/components/schemas/Code' },
    },
  }
  d.components.schemas.Code = { type: 'string', minLength: 2, maxLength: 20 }
  d.components.responses = { Found: get.responses['200'] }
  get.responses = { 200: { $ref: '#/components/responses/Found' } }
  get.parameters = [{ in: 'query', name: 'details', required: true, schema: { type: 'boolean' } }]
  return d
}

test('FastAPI 3.1 export installs offline, honors operation selection and serves composed real MCP calls', async (t) => {
  const app = await catalogue()
  t.after(app.close)
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-spec-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'tools')
  const args = ['import-spec', fixture, '--origin', app.origin, '--tools', dir]
  const { files, authorization, report } = await cli(
    ...args,
    '--operation',
    'exhibit_info',
    '--operation',
    'find_label',
  )
  assert.deepEqual(report.summary, { accepted: 2, rejected: 0, skipped: 1 })
  assert.equal(files.length, 2)
  assert.equal(authorization, 'none')
  const tools = await loadTools(dir)
  assert.deepEqual(authorizedTools(tools, { allowOrigin: [], allowWrite: [] }), [])
  const first = tools.find((t) => t.name === 'exhibit_info')
  assert.equal(first.evidence.source, 'compiled-get')
  assert.equal(first.path, '/exhibit_info')
  assert.equal(first.contract.source.pointer, '#/paths/~1exhibits~1{number}/get')
  assert.match(first.contract.source.documentDigest, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(
    JSON.stringify(first),
    /ValidationError|HTTPValidationError|Successful Response/,
  )
  const before = await readFile(files[0], 'utf8')
  await assert.rejects(cli(...args), /already exists/)
  assert.equal(await readFile(files[0], 'utf8'), before)
  await assert.rejects(
    cli(
      'import-spec',
      fixture,
      '--origin',
      app.origin,
      '--operation',
      'recent_exhibits',
      '--tools',
      join(root, 'empty'),
    ),
    (e) => {
      const report = JSON.parse(e.stdout)
      assert.deepEqual(report.files, [])
      assert.equal(report.report.operations.at(-1).reason, 'EXPECTED_OBJECT_RESPONSE')
      return true
    },
  )
  assert.deepEqual(await readdir(root), ['tools'])
  assert.deepEqual(app.requests, [])
  await withClient(dir, policy(app.origin), async (client) => {
    const { tools } = await client.listTools()
    const record = tools.find((t) => t.name === 'exhibit_info')
    assert.ok(record.annotations.readOnlyHint)
    assert.deepEqual(record.inputSchema.properties.language.enum, ['en', 'zh'])
    assert.deepEqual(record.outputSchema.properties.on_view.enum, ['true', 'false'])
    const input = { number: '2', language: 'en' }
    await assert.rejects(call(client, 'exhibit_info', { ...input, number: '4' }))
    await assert.rejects(call(client, 'exhibit_info', { ...input, language: 'unknown' }))
    assert.deepEqual(app.requests, [])
    assert.deepEqual(await call(client, 'exhibit_info', input), {
      title: 'Cloud study',
      gallery_name: 'East',
      gallery_level: '2',
      on_view: 'true',
    })
    assert.deepEqual(
      await pipe(client, 'exhibit_info.gallery_name', 'find_label.term', {
        number: '3',
        language: 'zh',
      }),
      { name: '东馆', level: '2' },
    )
    const term = 'ABC & 见+光?'
    assert.deepEqual(await call(client, 'find_label', { term }), { name: term, level: '2' })
  })
  assert.ok(app.requests.every((r) => r.method === 'GET'))
  assert.deepEqual(
    app.requests.map((r) => r.url),
    [
      '/exhibits/2?language=en',
      '/exhibits/3?language=zh',
      '/labels?term=' + encodeURIComponent('东馆'),
      '/labels?term=ABC+%26+%E8%A7%81%2B%E5%85%89%3F',
    ],
  )
  await withClient(dir, { ...policy(app.origin), only: ['exhibit_info'] }, async (client) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['exhibit_info'],
    )
  })
})

test('OpenAPI 3.0 references resolve offline, path-level parameters are encoded and constrained', async (t) => {
  const app = await catalogue()
  t.after(app.close)
  app.state.reply = (_req, res) =>
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ title: 'New', gallery: { name: 'Main', level: 2 }, on_view: false }))
  const { tools, report } = importSpec(legacy(), app.origin)
  assert.equal(report.version, '3.0.3')
  assert.equal(report.summary.accepted, 1)
  const { contract } = tools[0]
  const input = { code: '西馆-12', details: 'false' }
  assert.deepEqual(await runSpec(app.origin, contract, input), {
    title: 'New',
    gallery_name: 'Main',
    gallery_level: '2',
    on_view: 'false',
  })
  assert.equal(app.requests[0].url, '/works/' + encodeURIComponent(input.code) + '?details=false')
  for (const bad of [
    { ...input, details: 'yes' },
    { ...input, extra: 'x' },
    { code: 'short' },
    { ...input, code: 'x' },
    { ...input, code: 'a/b' },
    { ...input, code: 'a?b' },
    { ...input, code: '%20' },
    { ...input, code: 'a'.repeat(21) },
  ])
    await assert.rejects(runSpec(app.origin, contract, bad), /SPEC_INVALID_INPUT/)
  assert.equal(app.requests.length, 1)
})

test('classifies rejected operations, missing references and ambiguous paths without leaking descriptions or values', () => {
  const cases = [
    ['AUTH_REQUIRED', (d) => (d.security = [{ example: [] }])],
    ['AUTH_REQUIRED', (_, g) => (g.security = [{}])],
    ['REQUEST_BODY', (_, g) => (g.requestBody = {})],
    ['UNSUPPORTED_STATUS', (_, g) => (g.responses['302'] = {})],
    ['SERVER_OVERRIDE', (d) => (d.servers = [{ url: 'https://example.invalid' }])],
    ['SERVER_OVERRIDE', (_, g) => (g.servers = [])],
    ['UNSUPPORTED_PARAMETER_LOCATION', (_, g) => (g.parameters[1].in = 'header')],
    ['SENSITIVE_FIELD', (_, g) => (g.parameters[1].name = 'api_key')],
    [
      'SENSITIVE_FIELD',
      (d) =>
        (d.components.schemas.Exhibit.properties.title = {
          type: 'object',
          properties: { password: { type: 'string' } },
          required: ['password'],
        }),
    ],
    ['OPTIONAL_PARAMETER', (_, g) => (g.parameters[1].required = false)],
    ['UNSUPPORTED_CONSTRAINT', (_, g) => (g.parameters[1].schema.pattern = 'secret-value')],
    ['UNSUPPORTED_CONSTRAINT', (_, g) => (g.parameters[0].schema.minimum = 6)],
    ['INVALID_ENUM', (_, g) => (g.parameters[1].schema.enum = [true])],
    ['PATH_PARAMETER_MISMATCH', (_, g) => (g.parameters[0].name = 'other')],
    ['DUPLICATE_PARAMETER', (_, g) => (g.parameters[1].name = 'number')],
    [
      'DUPLICATE_OPERATION_ID',
      (d) => (d.paths['/other'] = { get: { operationId: 'exhibit_info' } }),
    ],
    ['AMBIGUOUS_ROUTE', (d) => (d.paths['/exhibits/all'] = { get: { operationId: 'all' } })],
    [
      'UNSUPPORTED_REFERENCE',
      (d) => (d.components.schemas.Gallery = { $ref: 'https://example.invalid/external' }),
    ],
    ['UNRESOLVED_REFERENCE', (d) => delete d.components.schemas.Gallery],
    [
      'REFERENCE_LIMIT',
      (d) => (d.components.schemas.Gallery = { $ref: '#/components/schemas/Gallery' }),
    ],
    [
      'PROJECTION_LIMIT',
      (d) =>
        (d.components.schemas.Gallery.properties.name = { $ref: '#/components/schemas/Exhibit' }),
    ],
    ['OPTIONAL_RESPONSE_FIELD', (d) => d.components.schemas.Gallery.required.pop()],
    [
      'AMBIGUOUS_PROJECTION',
      (d) => {
        const s = d.components.schemas.Exhibit
        s.properties.gallery_name = { type: 'string' }
        s.required.push('gallery_name')
      },
    ],
  ]
  for (const [expected, change] of cases) {
    const d = structuredClone(doc)
    d.info.description = 'secret-value'
    change(d, d.paths[route].get)
    const { tools, report } = importSpec(d, origin, ['exhibit_info'])
    assert.deepEqual(tools, [], expected)
    assert.equal(report.operations[0].reason, expected)
    assert.doesNotMatch(JSON.stringify(report), /secret-value|example.invalid/)
  }
  const mixed = structuredClone(doc)
  mixed.paths['/labels'].post = { operationId: 'edit_label' }
  assert.deepEqual(importSpec(mixed, origin).report.summary, {
    accepted: 2,
    rejected: 2,
    skipped: 0,
  })
  assert.equal(
    importSpec(mixed, origin).report.operations.find((r) => r.operation === 'edit_label').reason,
    'METHOD_NOT_GET',
  )
})

test('manifest projection and route identity are validated again at load', () => {
  const { tools } = importSpec(doc, origin)
  const { name, path, contract } = tools[0]
  const reversed = { ...doc, paths: Object.fromEntries(Object.entries(doc.paths).reverse()) }
  assert.equal(
    importSpec(reversed, origin).tools[0].contract.source.documentDigest,
    contract.source.documentDigest,
  )
  assert.ok(isSpecIdentity(name, path, contract))
  assert.ok(!isSpecIdentity(name, '/another', contract))
  for (const change of [
    (c) => (c.parameters[1].in = 'path'),
    (c) => (c.route = '/new/{number}'),
    (c) => (c.parameters[0].rule.max = 0),
    (c) => c.inputs[1].choices.push('unapproved'),
    (c) => (c.outputs[1].name = 'different'),
    (c) => (c.projection[1].keys = ['title']),
    (c) => (c.source.pointer = '#/paths/no'),
    (c) => (c.url = 'http://127.0.0.1:9000/'),
  ]) {
    const altered = structuredClone(contract)
    change(altered)
    assert.equal(specContract.safeParse(altered).success, false)
  }
  for (const target of ['https://example.invalid', 'http://localhost:8000', origin + '/extra'])
    assert.throws(() => importSpec(doc, target), /SPEC_INVALID_ORIGIN/)
  assert.throws(() => importSpec({ ...doc, openapi: '2.0' }, origin), /SPEC_INVALID_DOCUMENT/)
  assert.throws(() => importSpec(doc, origin, ['missing']), /SPEC_UNKNOWN_OPERATION/)
  assert.throws(
    () => importSpec(doc, origin, ['find_label', 'find_label']),
    /SPEC_INVALID_SELECTION/,
  )
})

test('live conversion refuses redirects, non-JSON, oversized data and missing, extra or mistyped nested values', async (t) => {
  const app = await catalogue()
  t.after(app.close)
  const contract = importSpec(doc, app.origin).tools[0].contract
  const correct = { title: 'text', gallery: { name: 'Main', level: 1 }, on_view: true }
  const reply = (value) => (res) =>
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
  for (const response of [
    (res) => res.writeHead(302, { location: '/unexpected' }).end(),
    (res) => res.writeHead(200, { 'Content-Type': 'text/plain' }).end(JSON.stringify(correct)),
    (res) =>
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(Buffer.alloc(513 * 1024, 65)),
    reply({ ...correct, on_view: 1 }),
    reply({ ...correct, title: null }),
    reply({ ...correct, extra: 'private-value' }),
    reply({ ...correct, gallery: { name: 'Main' } }),
    reply({ ...correct, gallery: { name: 'Main', level: 8 } }),
    reply({ ...correct, gallery: { name: 'Main', level: 1, other: true } }),
  ]) {
    app.state.reply = (_, res) => response(res)
    await assert.rejects(runSpec(app.origin, contract, { number: '1', language: 'en' }), {
      message: 'SPEC_INVALID_RESPONSE',
    })
  }
  assert.ok(app.requests.every((req) => req.url === '/exhibits/1?language=en'))
})
