import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { parse } from 'graphql'
import { sdl, timetable } from '../examples/graphql/service.mjs'
import { learned, loadTools } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'
import { call, pipe, withClient } from '../dist/client.js'
import {
  graphqlContract,
  importGraphql,
  isGraphqlIdentity,
  runGraphql,
} from '../dist/graphql/index.js'

const fixture = 'examples/graphql/timetable.graphql'
const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
const endpoint = 'http://127.0.0.1:5100/graphql'
const filter = {
  filter_region: 'COAST',
  filter_criteria_limit: '2',
  filter_criteria_includeFull: 'true',
  filter_criteria_minRating: '4.1',
}

test('CLI compiles offline and an authorized MCP caller can use fixed GraphQL operations and a cross-tool edge', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-graphql-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const app = await timetable()
  t.after(app.close)
  const dir = join(root, 'tools')
  const args = ['import-graphql', fixture, '--url', app.url]
  const { report, files, authorization } = await cli(...args, '--tools', dir)
  assert.equal(authorization, 'none')
  assert.deepEqual(report.summary, { accepted: 4, rejected: 3, skipped: 0 })
  assert.deepEqual(
    report.operations.slice(-3).map((r) => [r.kind, r.reason]),
    [
      ['query', 'UNSUPPORTED_LIST'],
      ['mutation', 'NOT_A_QUERY'],
      ['subscription', 'NOT_A_QUERY'],
    ],
  )
  assert.equal(files.length, 4)
  const raw = await readFile(files[0], 'utf8')
  assert.doesNotMatch(raw, /Any2MCPRead|Timetable|reservations/i)
  await assert.rejects(cli(...args, '--tools', dir), /already exists/)
  assert.equal(await readFile(files[0], 'utf8'), raw)
  const subset = await cli(
    ...args,
    '--tools',
    join(root, 'subset'),
    '--operation',
    'directions',
    '--operation',
    'trip',
  )
  assert.deepEqual(subset.report.summary, { accepted: 2, rejected: 0, skipped: 5 })
  await assert.rejects(
    cli(...args, '--tools', join(root, 'empty'), '--operation', 'reserve'),
    (e) => {
      assert.deepEqual(JSON.parse(e.stdout).files, [])
      return true
    },
  )
  assert.deepEqual((await readdir(root)).sort(), ['subset', 'tools'])
  const tools = await loadTools(dir)
  assert.deepEqual(authorizedTools(tools, { allowOrigin: [], allowWrite: [] }), [])
  assert.equal(app.requests.length, 0)
  const policy = { allowOrigin: [app.origin], allowWrite: [] }
  await withClient(dir, policy, async (client) => {
    const { tools } = await client.listTools()
    assert.ok(tools.every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint))
    assert.ok(tools.every((t) => t._meta['any2mcp.dev/provider'] === 'graphql'))
    const departures = tools.find((t) => t.name === 'graphql_departures')
    assert.deepEqual(departures.inputSchema.properties.filter_region.enum, ['COAST', 'HILLS'])
    assert.deepEqual(departures.inputSchema.properties.filter_criteria_includeFull.enum, [
      'true',
      'false',
    ])
    const matches = await call(client, 'graphql_departures', filter)
    assert.equal(matches.count, '2')
    assert.equal(matches.title, '')
    assert.deepEqual(
      JSON.parse(matches.rows).map((r) => [r.code, r.start_platform, r.available]),
      [
        ['T1', 3, true],
        ['T2', 2, false],
      ],
    )
    assert.deepEqual(app.requests[0].variables, {
      filter: { region: 'COAST', criteria: { minRating: 4.1, limit: 2, includeFull: true } },
    })
    const one = await call(client, 'graphql_departures', {
      ...filter,
      filter_criteria_includeFull: 'false',
    })
    assert.equal(one.count, '1')
    assert.equal(one.start_station, '海港')
    assert.equal(one.available, 'true')
    const none = await call(client, 'graphql_departures', {
      ...filter,
      filter_criteria_minRating: '5',
    })
    assert.equal(none.rows, '[]')
    assert.equal(none.start_station, '')
    assert.equal(none.count, '0')
    const linked = await pipe(client, 'graphql_trip.start_station', 'graphql_directions.station', {
      code: 'T3',
    })
    assert.deepEqual(linked, { value: '竹林 · 5 号站台' })
    const routes = await call(client, 'graphql_routes', {})
    assert.equal(routes.count, '3')
    assert.deepEqual(JSON.parse(routes.rows)[1], { value: '灯塔慢车' })
    await assert.rejects(call(client, 'graphql_trip', { code: 'no such trip' }), /GRAPHQL/)
  })
  assert.ok(
    app.requests.every((r) => {
      const doc = parse(r.query)
      return (
        doc.definitions.length === 1 &&
        doc.definitions[0].operation === 'query' &&
        doc.definitions[0].selectionSet.selections.length === 1 &&
        !r.query.includes('__')
      )
    }),
  )
  await withClient(dir, { ...policy, only: ['graphql_trip'] }, async (client) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['graphql_trip'],
    )
  })
})

test('variable conversion checks every field before transport and never splices client text into a document', async (t) => {
  const app = await timetable()
  t.after(app.close)
  const { tools } = importGraphql(sdl, app.url)
  const spec = (name) => tools.find((t) => t.contract.operation === name).contract
  const departures = spec('departures')
  for (const changes of [
    { filter_region: 'OTHER' },
    { filter_criteria_limit: '1.5' },
    { filter_criteria_limit: '2147483648' },
    { filter_criteria_limit: '01' },
    { filter_criteria_limit: '-2147483649' },
    { filter_criteria_minRating: 'Infinity' },
    { filter_criteria_minRating: '1e9999' },
    { filter_criteria_includeFull: '1' },
    { filter_criteria_includeFull: true },
    { filter_criteria_minRating: undefined },
    { extra: 'x' },
  ])
    await assert.rejects(
      runGraphql(app.url, departures, { ...filter, ...changes }),
      /GRAPHQL_INVALID_INPUT/,
    )
  await assert.rejects(
    runGraphql(app.url + '/other', departures, filter),
    /GRAPHQL_INVALID_BINDING/,
  )
  await assert.rejects(
    runGraphql(app.url, spec('directions'), { station: '\0' }),
    /GRAPHQL_INVALID_INPUT/,
  )
  assert.equal(app.requests.length, 0)
  const note = '海港 “站”\nA & B { east } "$"'
  await runGraphql(app.url, spec('directions'), { station: note })
  await runGraphql(app.url, spec('directions'), { station: '白沙' })
  assert.deepEqual(app.requests[0].variables, { station: note })
  assert.equal(app.requests[0].query, app.requests[1].query)
  assert.ok(!app.requests[0].query.includes(note))
})

test('classify unsupported fields without echoing directives, SDL descriptions or protected field names', () => {
  const schema = [
    'directive @internal on FIELD_DEFINITION',
    'scalar Currency',
    'type Item { amount: Currency }',
    'type Recursive { child: Recursive }',
    'type Entry { labels: [String!]! }',
    'type Extra { price(currency:String!): Int! }',
    'type Part { section: String! }',
    'type Collision { area: Part!, area_section:String! }',
    'type Protected { apiKey:String! }',
    'type Query {',
    '  "private note" readable(author: String): String',
    '  restricted: Int @internal',
    '  obsolete: Int @deprecated(reason:"private note")',
    '  fee: Item',
    '  loop: Recursive',
    '  nested: Entry',
    '  extra: Extra',
    '  collision: Collision',
    '  hidden: Protected',
    '  sessionToken: String',
    '  list: [[String!]!]!',
    '}',
  ].join('\n')
  const { tools, report } = importGraphql(schema, endpoint)
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'graphql_readable')
  assert.deepEqual(
    report.operations.slice(1).map((r) => r.reason),
    [
      'DIRECTIVE_NOT_SUPPORTED',
      'DIRECTIVE_NOT_SUPPORTED',
      'CUSTOM_SCALAR',
      'RECURSIVE_TYPE',
      'UNSUPPORTED_LIST',
      'NESTED_ARGUMENTS',
      'AMBIGUOUS_MAPPING',
      'RESTRICTED_NAME',
      'RESTRICTED_NAME',
      'UNSUPPORTED_LIST',
    ],
  )
  assert.doesNotMatch(
    JSON.stringify({ tools, report }),
    /private note|sessionToken|apiKey|@internal/,
  )
  assert.throws(() => importGraphql(sdl, endpoint, ['missing']), /GRAPHQL_UNKNOWN_OPERATION/)
  assert.throws(() => importGraphql(sdl, endpoint, ['trip', 'trip']), /GRAPHQL_INVALID_SELECTION/)
  for (const bad of [
    'type Query { bad: Undefined }',
    sdl + '\nquery Other { routes }',
    'type Query { missing:',
    'x'.repeat(524289),
  ])
    assert.throws(() => importGraphql(bad, endpoint), { message: 'GRAPHQL_INVALID_SDL' })
  for (const url of [
    endpoint + '?a=1',
    endpoint + '#part',
    'https://example.invalid/graphql',
    'http://localhost:8000/graphql',
    'http://127.0.0.1:80/graphql',
  ])
    assert.throws(() => importGraphql(sdl, url), /GRAPHQL_INVALID_ENDPOINT/)
})

test('compiler binds the endpoint, operation, projected paths and query digest to a strict manifest', () => {
  const { tools } = importGraphql(sdl, endpoint)
  const source = tools[0].contract.source
  assert.match(source.documentDigest, /^[a-f0-9]{64}$/)
  assert.equal(
    importGraphql('# harmless comment\n' + sdl, endpoint).tools[0].contract.source.documentDigest,
    source.documentDigest,
  )
  assert.ok(isGraphqlIdentity('graphql_trip', tools[0].contract))
  assert.ok(!isGraphqlIdentity('other', tools[0].contract))
  assert.throws(() => learned({ ...tools[0], path: '/other' }))
  for (const mutation of [
    (c) => (c.source.queryDigest = '0'.repeat(64)),
    (c) => (c.operation = 'reserve'),
    (c) => (c.parameters[0].type = 'String'),
    (c) => (c.parameters[0].fields = []),
    (c) => (c.projection[1].keys = ['other']),
    (c) => (c.projection[1].keys = ['__typename']),
    (c) => (c.projection[1].keys = ['code']),
    (c) => (c.inputs = []),
    (c) => (c.outputs[0].max = 999),
    (c) => (c.query = 'free-form text'),
    (c) => (c.headers = {}),
    (c) => (c.endpoint = 'https://example.invalid/graphql'),
  ]) {
    const changed = structuredClone(tools[0].contract)
    mutation(changed)
    assert.equal(graphqlContract.safeParse(changed).success, false)
  }
})

test('redirects, partial GraphQL results, inconsistent nested types and oversized lists fail without exposing response contents', async (t) => {
  const log = []
  let reply
  const server = createServer((req, res) => {
    log.push(req.url)
    req.resume()
    reply(res)
  })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port + '/graphql'
  const { tools } = importGraphql(sdl, url)
  const trip = tools[0].contract
  const valid = {
    code: 'T1',
    title: 'private value',
    region: 'COAST',
    start: { station: 'West', platform: 4 },
    rating: 4.3,
    available: true,
  }
  const json = (raw) => (res) =>
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(raw))
  for (const action of [
    (res) => res.writeHead(307, { Location: '/other' }).end(),
    (res) => res.writeHead(200, { 'Content-Type': 'text/plain' }).end('private value'),
    (res) =>
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(Buffer.alloc(513 * 1024, 65)),
    json({ errors: [{ message: 'private value' }], data: { trip: valid } }),
    json({ data: { trip: null } }),
    json({ data: { trip: valid, extra: 1 } }),
    json({ data: { trip: { ...valid, region: 'unknown' } } }),
    json({ data: { trip: { ...valid, available: 'true' } } }),
    json({ data: { trip: { ...valid, start: { station: 'West' } } } }),
    json({ data: { trip: { ...valid, start: { ...valid.start, platform: 2147483648 } } } }),
    json({ data: { trip: { ...valid, start: { ...valid.start, extra: 1 } } } }),
  ]) {
    reply = action
    await assert.rejects(runGraphql(url, trip, { code: 'T1' }), {
      message: 'GRAPHQL_INVALID_RESPONSE',
    })
  }
  const routes = tools.find((tool) => tool.contract.operation === 'routes').contract
  for (const rows of [Array(51).fill('x'), ['X'.repeat(4096)], ['a', null], 'bad']) {
    reply = json({ data: { routes: rows } })
    await assert.rejects(runGraphql(url, routes, {}), { message: 'GRAPHQL_INVALID_RESPONSE' })
  }
  assert.ok(log.every((path) => path === '/graphql'))
})
