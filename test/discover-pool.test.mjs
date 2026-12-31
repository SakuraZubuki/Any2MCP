import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { learned, saveTool } from '../dist/capability.js'
import { openCatalog, openPoolCatalog } from '../dist/discover/catalog.js'
import { counters } from '../dist/discover/route.js'
import { withEdges, withPool } from '../dist/discover/sources.js'
import { importRpc } from '../dist/rpc/index.js'
import { learnWasm } from '../dist/wasm/index.js'
import { startLibrary } from '../examples/rpc/service.mjs'
import { compileWat } from '../examples/wasm/demo.mjs'

const base = { allowOrigin: [], allowWrite: [], confirmHandoffs: true, confirmSamples: true }
const catalog = (name) => ({ kind: 'catalog', name })
async function tmp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-pool-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('real WASM over stdio: validate every domain, memoize whole argument tuples and preserve the scalar API', async (t) => {
  const dir = await tmp(t)
  const file = join(dir, 'stock.wasm')
  await writeFile(file, await compileWat(await readFile('examples/wasm/stock.wat', 'utf8')))
  const name = 'available_units'
  const examples = JSON.parse(await readFile('examples/wasm/examples.json', 'utf8'))
  const wasm = await learnWasm(file, name, examples)
  const cap = learned({ ...wasm, origin: 'file:wasm', path: '/' + name })
  await saveTool(dir, cap)
  const policy = { ...base, allowWasm: [file], only: [name] }
  const request = { sources: [catalog(name)], maxCalls: 2 }
  const stats = counters()
  await assert.rejects(
    withEdges(request, dir, policy, stats, assert.fail),
    /DISCOVER_SCALAR_REQUIRED/,
  )
  await withPool(request, dir, policy, stats, async (edges, tools) => {
    assert.deepEqual(edges, [])
    assert.equal(tools.length, 1)
    const [tool] = tools
    assert.equal(tool.id, 1)
    assert.equal(tool.fingerprint, cap.evidence.fingerprint)
    assert.deepEqual(tool.inputs, ['held', 'inventory'])
    assert.deepEqual(tool.outputs, ['result'])
    const args = { inventory: '65', held: '12' }
    assert.ok(tool.accepts(args))
    for (const invalid of [
      { held: '12' },
      { ...args, other: '1' },
      { ...args, held: 12 },
      { ...args, held: '01' },
      { ...args, inventory: '2147483648' },
    ]) {
      assert.equal(tool.accepts(invalid), false)
      await assert.rejects(tool.run(invalid), /DISCOVER_ARGUMENTS/)
    }
    assert.equal(stats.calls, 0)
    const first = tool.run(args)
    args.held = '13'
    const second = tool.run({ held: '12', inventory: '65' })
    assert.deepEqual(await Promise.all([first, second]), [{ result: '53' }, { result: '53' }])
    assert.equal(stats.calls, 1)
    assert.equal(stats.cacheHits, 1)
    assert.deepEqual(await tool.run(args), { result: '52' })
    assert.deepEqual(await tool.run({ inventory: '65', held: '12' }), { result: '53' })
    await assert.rejects(tool.run({ inventory: '12', held: '65' }), /DISCOVER_CALL_LIMIT/)
    assert.equal(stats.calls, 2)
    assert.equal(stats.cacheHits, 2)
  })
})

async function library(t) {
  const dir = await tmp(t)
  const app = await startLibrary()
  t.after(app.close)
  const only = ['formatTitle', 'lookupBook']
  const { tools } = importRpc(await readFile('examples/rpc/openrpc.json'), app.url, [
    ...only,
    'lookupHall',
  ])
  for (const tool of tools) await saveTool(dir, learned(tool))
  const request = {
    sources: [catalog('lookupBook'), { kind: 'dataset' }, catalog('formatTitle')],
    maxCalls: 2,
  }
  const policy = {
    ...base,
    only,
    allowRpc: [...only, 'lookupHall'],
    allowOrigin: [app.origin],
    allowDataset: [resolve('examples/routes/tickets.csv')],
  }
  return { dir, app, request, policy }
}

test('real RPC over stdio: source order, two outputs, positional inputs, enum and a shared session budget', async (t) => {
  const { dir, app, request, policy } = await library(t)
  const stats = counters()
  const answer = await withPool(request, dir, policy, stats, async (edges, tools) => {
    assert.ok(edges.length && edges.every((e) => e.id === 2 && e.source.kind === 'dataset'))
    assert.deepEqual(
      tools.map((tool) => [tool.id, tool.name]),
      [
        [1, 'lookupBook'],
        [3, 'formatTitle'],
      ],
    )
    const [find, format] = tools
    assert.deepEqual(format.inputs, ['title', 'style'])
    assert.deepEqual([...find.outputs].sort(), ['hall', 'title'])
    assert.ok(!format.accepts({ title: '海风', style: 'missing' }))
    assert.ok(!format.accepts({ title: ' 海风', style: 'book' }))
    assert.equal(app.requests.length, 0)
    const row = await find.run({ code: '002' })
    assert.deepEqual(row, { title: '海风', hall: 'H-20' })
    row.title = 'edited'
    const { title } = await find.run({ code: '002' })
    const result = await format.run({ style: 'book', title })
    assert.deepEqual(await format.run({ title, style: 'book' }), result)
    await assert.rejects(find.run({ code: '001' }), /DISCOVER_CALL_LIMIT/)
    return result
  })
  assert.deepEqual(answer, { formatted: '《海风》' })
  assert.deepEqual(
    app.requests.map((r) => r.params),
    [{ code: '002' }, ['海风', 'book']],
  )
  assert.equal(stats.calls, 2)
  assert.equal(stats.cacheHits, 2)
})

test('exact approvals, read consent and handoff consent precede the first read', async (t) => {
  const { dir, app, request, policy } = await library(t)
  for (const [bad, message] of [
    [{ only: [] }, /DISCOVER_ONLY_REQUIRED/],
    [{ only: ['formatTitle'] }, /DISCOVER_ONLY_REQUIRED/],
    [{ only: [...policy.only, 'lookupHall'] }, /DISCOVER_ONLY_MISMATCH/],
    [{ only: [...policy.only, 'formatTitle'] }, /DISCOVER_ONLY_MISMATCH/],
    [{ allowRpc: ['lookupBook'] }, /--only/],
    [{ allowOrigin: [] }, /--only/],
    [{ confirmSamples: false }, /READ_ONLY/],
    [{ confirmHandoffs: false }, /HANDOFF_CONSENT/],
    [{ allowWrite: ['submit'] }, /READ_ONLY/],
  ])
    await assert.rejects(
      withPool(request, dir, { ...policy, ...bad }, counters(), assert.fail),
      message,
    )
  const duplicate = { ...request, sources: [...request.sources, catalog('lookupBook')] }
  await assert.rejects(
    withPool(duplicate, dir, policy, counters(), assert.fail),
    /DUPLICATE_SOURCE/,
  )
  assert.equal(app.requests.length, 0)
})

function fields(...required) {
  return {
    type: 'object',
    required,
    additionalProperties: false,
    properties: Object.fromEntries(required.map((k) => [k, { type: 'string' }])),
  }
}
function stub() {
  const name = 'locate'
  const fingerprint = '8'.repeat(64)
  const cap = { name, contract: { provider: 'openapi' }, evidence: { fingerprint } }
  const tool = {
    name,
    annotations: { readOnlyHint: true, destructiveHint: false },
    _meta: { 'any2mcp.dev/fingerprint': fingerprint, 'any2mcp.dev/provider': 'openapi' },
    inputSchema: fields('city', 'district'),
    outputSchema: fields('building', 'room'),
  }
  const client = {
    listTools: async () => ({ tools: [tool] }),
    callTool: async ({ arguments: args }) => ({
      structuredContent: { building: args.city, room: args.district },
    }),
  }
  const stats = counters()
  const open = (budget = 2) => openPoolCatalog(client, [cap], stats, budget)
  return { name, tool, cap, client, open, stats }
}

test('multi-input, multi-output tuples stay distinct, including punctuation and simultaneous calls', async () => {
  const { name, open, stats } = stub()
  const tool = (await open()).pool.get(name)(1)
  const a = { city: 'A,B', district: 'C' }
  const b = { city: 'A', district: 'B,C' }
  assert.deepEqual(await Promise.all([tool.run(a), tool.run(b)]), [
    { building: 'A,B', room: 'C' },
    { building: 'A', room: 'B,C' },
  ])
  assert.equal(stats.calls, 2)
  const last = stub()
  const runner = (await last.open(1)).pool.get(name)(1)
  const results = await Promise.allSettled([runner.run(a), runner.run(b)])
  assert.equal(last.stats.calls, 1)
  assert.match(results.find((r) => r.status === 'rejected').reason.message, /DISCOVER_CALL_LIMIT/)
})

test('invalid schemas, reads with side effects and changing or paginated catalogs are rejected', async () => {
  const many = (n) => fields(...Array.from({ length: n }, (_, i) => 'a' + i))
  for (const patch of [
    { inputSchema: fields() },
    { inputSchema: many(5) },
    { outputSchema: fields() },
    { outputSchema: many(9) },
    { inputSchema: { ...fields('x', 'y'), required: ['x'] } },
    { outputSchema: { ...fields('x'), properties: { x: { type: 'number' } } } },
  ]) {
    const { tool, open } = stub()
    Object.assign(tool, patch)
    await assert.rejects(open(), /DISCOVER_POOL_SCHEMA/)
  }
  const max = stub()
  max.tool.inputSchema = many(4)
  max.tool.outputSchema = many(8)
  assert.equal((await max.open()).pool.size, 1)
  for (const mutate of [
    ({ tool }) => {
      tool.annotations.destructiveHint = true
    },
    ({ tool }) => {
      tool.annotations.readOnlyHint = false
    },
    ({ tool }) => {
      tool._meta['any2mcp.dev/fingerprint'] = '0'.repeat(64)
    },
    ({ tool }) => {
      tool._meta['any2mcp.dev/provider'] = 'wasm'
    },
    ({ cap }) => {
      cap.contract.provider = 'form'
    },
    ({ client }) => {
      client.listTools = async () => ({ tools: [], nextCursor: 'next' })
    },
  ]) {
    const s = stub()
    mutate(s)
    await assert.rejects(s.open(), /DISCOVER_CATALOG_CHANGED/)
  }
  const s = stub()
  const { pool, stable } = await s.open()
  s.tool.inputSchema.properties.city.maxLength = 8
  await assert.rejects(
    pool.get(s.name)(1).run({ city: 'A', district: 'B' }),
    /DISCOVER_CATALOG_CHANGED/,
  )
  await assert.rejects(stable(), /DISCOVER_CATALOG_CHANGED/)
  assert.equal(s.stats.calls, 0)
})

test('execution errors and malformed results cannot be downgraded to no match or cached', async () => {
  for (const reply of [
    { isError: true, content: [{ type: 'text', text: 'private' }] },
    { structuredContent: { building: 'A' } },
    { structuredContent: { building: 'A', room: 'B', extra: 'C' } },
    { structuredContent: { building: 'A', room: 1 } },
    { structuredContent: { building: 'A', room: 'B'.repeat(4097) } },
    undefined,
  ]) {
    const { name, open, stats, client } = stub()
    client.callTool = async () => {
      if (!reply) throw new Error('private')
      return reply
    }
    const tool = (await open()).pool.get(name)(1)
    const args = { city: 'A', district: 'B' }
    for (let i = 0; i < 2; i++)
      await assert.rejects(tool.run(args), { message: 'DISCOVER_EXECUTION' })
    assert.equal(stats.calls, 2)
    assert.equal(stats.cacheHits, 0)
  }
})

test('legacy scalar edges still share one response and ignore invalid input without an MCP call', async () => {
  const { client, cap, tool, name, stats } = stub()
  tool.inputSchema = fields('city')
  tool.inputSchema.properties.city.minLength = 1
  client.callTool = async () => ({ structuredContent: { building: 'North', room: '104' } })
  const { entries } = await openCatalog(client, [cap], stats, 1)
  const [building, room] = entries.get(name)(3)
  assert.equal(await building.read(''), undefined)
  assert.equal(await building.read('A'), 'North')
  assert.equal(await room.read('A'), '104')
  assert.equal(stats.calls, 1)
  assert.equal(stats.cacheHits, 1)
})
