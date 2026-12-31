import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { access, mkdtemp, writeFile, readFile, rm, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { discoverFrom } from '../dist/discover/index.js'
import { parseGraph, needsGraph } from '../dist/discover/graph/request.js'
import { counters } from '../dist/discover/route.js'
import { searchGraph, executeGraph } from '../dist/discover/graph/search.js'
import { expressions, compareSignals } from '../dist/discover/graph/project.js'
import { commands, using } from '../examples/walkthrough/support.mjs'
import { compileWat } from '../examples/wasm/demo.mjs'
const base = { allowOrigin: [], allowWrite: [], confirmSamples: true, confirmHandoffs: true }
const fromFile = { kind: 'dataset' }
const math = { kind: 'catalog', name: 'difference' }
const absent = (path) => assert.rejects(access(path), { code: 'ENOENT' })
async function tmp(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-graph-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dest = join(root, 'bundle')
  const files = []
  const csv = async (name, body) => {
    const file = join(root, name + '.csv')
    await writeFile(file, body + '\n')
    files.push(file)
  }
  const { run, read } = commands(root)
  const grants = { ...base, allowDataset: files }
  async function addMath() {
    const wasm = join(root, 'math.wasm')
    await writeFile(wasm, await compileWat(await readFile('examples/wasm/stock.wat', 'utf8')))
    await run(
      'learn-wasm',
      wasm,
      '--examples',
      resolve('examples/wasm/examples.json'),
      '--confirm-wasm',
      '--name',
      math.name,
      '--tools',
      'tools',
    )
    Object.assign(grants, { only: [math.name], allowWasm: [wasm] })
  }
  return {
    dest,
    files,
    run,
    read,
    csv,
    addMath,
    discover: (q, flags) => discoverFrom(q, join(root, 'tools'), dest, { ...grants, ...flags }),
  }
}
const ids = ['JX1', 'JX2', 'JX3', 'JX4', 'JX5', 'JX6']
const values = ['83', '54', '69', '22', '71', '50']
const colors = ['Ocean', 'Snow', 'Birch', 'Dusk', 'Sun', 'Dawn']
const stock = [
  'sku,unused,count,finish',
  ...ids.map((id, i) => [id, 'secret' + i, values[i], colors[i]].join(',')),
].join('\n')
const single = {
  version: 1,
  name: 'palette',
  sources: [fromFile],
  examples: ids
    .slice(0, 4)
    .map((sku, i) => ({ input: { sku }, output: { shade: colors[i], units: values[i] } })),
}
const pair = (i, j) => ({
  input: { left: ids[i], right: ids[j] },
  output: { x: values[i], y: colors[j] },
})
const pairs = { ...single, examples: [pair(0, 1), pair(1, 2), pair(2, 3), pair(3, 4)] }
test('strict graph dispatch, field variation, reserved names, explicit probes, no positional hints', () => {
  assert.equal(needsGraph(single), true)
  assert.equal(needsGraph({ examples: [{ input: { one: 'x' }, output: { o: 'y' } }] }), false)
  assert.equal(needsGraph({ topology: 'graph' }), true)
  for (const patch of [
    { topology: 'other' },
    { maxUsesPerTool: 5 },
    { name: 'link_4' },
    { probes: ['x'] },
    { probes: [{ sku: 'JX3' }] },
    { probes: [{ sku: 'x', b: 'y' }] },
    { probes: [{ sku: 'é' }, { sku: 'e\u0301' }] },
    { sources: [{ ...fromFile, path: '/' }] },
  ])
    assert.throws(() => parseGraph({ ...single, ...patch }), /DISCOVER_/)
  for (const patch of [
    { via: ['value'] },
    { input: { sku: 'JX2' } },
    { output: { shade: 'Snow', units: '11' } },
    { input: { item: 'other' } },
  ])
    assert.throws(
      () =>
        parseGraph({
          ...single,
          examples: [{ ...single.examples[0], ...patch }, ...single.examples.slice(1)],
        }),
      /DISCOVER_/,
    )
})
test('one read returns two fields, strips unused cells and supports refresh with the approved project', async (t) => {
  const { csv, files, read, run, discover } = await tmp(t)
  await csv('stock', stock)
  await csv('unused', 'id,text\nR1,Red\nR2,Blue\nR3,Brown\nR4,Black')
  const report = await discover(single, { keepExamples: true })
  assert.equal(report.discovery.depth, 1)
  assert.equal(report.discovery.topology, 'graph')
  assert.equal(report.verification.passed, 4)
  const [step] = report.discovery.graph.steps
  assert.deepEqual(
    step.fields.map((x) => x.column),
    [3, 4],
  )
  assert.doesNotMatch(JSON.stringify(report), /JX1|Ocean|secret|JX3|Birch|JX4|Dusk|stock\.csv/)
  const saved = await read('bundle/evidence/project.json')
  assert.equal(saved.sources.length, 1)
  assert.doesNotMatch(JSON.stringify(saved), /secret/)
  const service = (await read('bundle/mcp.json')).mcpServers.any2mcp
  assert.ok(!service.args.includes(files[1]))
  await using(service, async ({ client, call, request }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['palette'],
    )
    assert.equal((await request('link_1', { key: ids[4] })).isError, true)
    for (const i of [4, 5])
      assert.deepEqual(await call('palette', { sku: ids[i] }), {
        shade: colors[i],
        units: values[i],
      })
  })
  assert.equal(
    (
      await run(
        'refresh',
        'bundle/evidence/project.json',
        '--bundle',
        'bundle',
        '--pin',
        report.pin,
        '--confirm-samples',
        '--allow-dataset',
        files[0],
      )
    ).status,
    'healthy',
  )
})
test('two independent reads of one source use distinct keys and collapse both legal schedules', async (t) => {
  const { csv, read, dest, discover } = await tmp(t)
  await csv('stock', stock)
  const report = await discover(pairs)
  const { depth, bindings, mergedOrders, graph } = report.discovery
  assert.ok(mergedOrders > 0)
  assert.equal(depth, 2)
  assert.equal(bindings, 1)
  assert.deepEqual(graph.steps.map((s) => s.args.key).sort(), ['input.left', 'input.right'])
  assert.equal(graph.steps[0].snapshot, graph.steps[1].snapshot)
  await absent(join(dest, 'evidence'))
  const service = (await read('bundle/mcp.json')).mcpServers.any2mcp
  for (const e of [pair(4, 5), pair(5, 4)])
    await using(service, async ({ call }) =>
      assert.deepEqual(await call('palette', e.input), e.output),
    )
})
test('both holdouts and branch-local freshness fail closed, and no new destination survives', async (t) => {
  const { csv, discover, dest } = await tmp(t)
  await csv('stock', stock)
  await assert.rejects(discover(pairs, { confirmHandoffs: false }), /DISCOVER_HANDOFF_CONSENT/)
  await assert.rejects(discover({ ...pairs, maxSteps: 1 }), /DISCOVER_NO_MATCH/)
  for (const [i, err] of [
    [2, /DISCOVER_HOLDOUT_FAILED/],
    [3, /GENERATE_HOLDOUT_FAILED/],
  ]) {
    const q = structuredClone(pairs)
    q.examples[i].output.x = 'wrong'
    await assert.rejects(discover(q), err)
  }
  const stale = structuredClone(pairs)
  stale.examples[2] = pair(0, 3)
  await assert.rejects(discover(stale), /DISCOVER_FRESH_HOLDOUT_REQUIRED/)
  await absent(dest)
  const repeated = structuredClone(pairs)
  repeated.examples.splice(2, 0, pair(0, 2))
  assert.equal((await discover(repeated)).verification.passed, 5)
})
test('two equal output columns keep separate explanations even when the checks could disambiguate', async (t) => {
  const { csv, discover, dest } = await tmp(t)
  await csv(
    'stock',
    stock
      .split('\n')
      .map((line, i) => line + ',' + (i === 0 ? 'other' : i <= 2 ? colors[i - 1] : 'different' + i))
      .join('\n'),
  )
  const answer = await discover({ ...single, probes: [{ sku: ids[4] }] })
  assert.equal(answer.status, 'ambiguous')
  assert.equal(answer.candidates.length, 2)
  assert.deepEqual(answer.recommendation, { probe: 1, largest: 1, groups: 2 })
  assert.doesNotMatch(JSON.stringify(answer), /JX[1-6]|Ocean|different|secret|Snow/)
  await absent(dest)
})

test('two plausible balances need a crossed training tuple, not a peek at the holdouts', async (t) => {
  const { addMath, csv, dest, discover, read } = await tmp(t)
  await addMath()
  await csv('lots', 'lot,x,y\nLA,70,71\nLB,92,97\nLC,53,63\nLD,68,77\nLE,99,107')
  await csv('orders', 'job,x,y\nJA,14,15\nJB,27,32\nJC,11,19\nJD,16,38\nJE,13,20')
  const row = (a, b, answer) => ({
    input: { lot: 'L' + a, job: 'J' + b },
    output: { balance: String(answer) },
  })
  const q = {
    ...single,
    maxSteps: 3,
    sources: [math, fromFile],
    examples: [row('A', 'A', 56), row('B', 'B', 65), row('C', 'C', 42), row('D', 'D', 52)],
  }
  const challenge = await discover(q)
  assert.equal(challenge.status, 'ambiguous')
  assert.equal(challenge.candidates.length, 2)
  assert.equal(challenge.recommendation, null)
  const changed = structuredClone(q)
  changed.examples[2].output.balance = 'wrong'
  changed.examples[3].output.balance = 'different'
  assert.deepEqual(await discover(changed), challenge)
  const cross = row('A', 'B', 43)
  const probe = await discover({ ...q, probes: [{ lot: 'unknown', job: 'JB' }, cross.input] })
  assert.deepEqual(probe.recommendation, { probe: 2, groups: 2, largest: 1 })
  assert.equal(probe.checked, 1)
  assert.doesNotMatch(JSON.stringify(probe), /"(LA|JA|LB|JB|LC|JC|LD|JD|56|65|43|42|52)"/)
  const suggested = await discover(q, { suggestKeys: true })
  assert.deepEqual(suggested.recommendation, { input: cross.input, groups: 2, largest: 1 })
  await absent(dest)
  q.examples.splice(2, 0, cross)
  const { discovery: d } = await discover(q)
  assert.equal(d.depth, 3)
  assert.equal(d.bindings, 1)
  assert.ok(d.mergedOrders > 0 && d.memoHits > 0 && d.cacheHits > 0)
  const service = (await read('bundle/mcp.json')).mcpServers.any2mcp
  await using(service, async ({ call }) => {
    for (const e of [row('E', 'E', 86), row('B', 'E', 79)])
      assert.deepEqual(await call(q.name, e.input), e.output)
  })
})
test('repeated real Wasm tool uses distinct invocation IDs, permission and a shared budget', async (t) => {
  const { addMath, discover, read, dest } = await tmp(t)
  await addMath()
  const example = (n, m) => ({
    input: { initial: String(n), size: String(m) },
    output: { once: String(n - m), twice: String(n - 2 * m) },
  })
  const q = {
    ...single,
    sources: [math],
    maxSteps: 2,
    examples: [example(76, 12), example(68, 25), example(93, 18), example(102, 23)],
  }
  await assert.rejects(discover(q), /DISCOVER_NO_MATCH/)
  q.maxUsesPerTool = 2
  await assert.rejects(discover({ ...q, maxCalls: 1 }), /DISCOVER_CALL_LIMIT/)
  await assert.rejects(discover(q, { only: [] }), /DISCOVER_ONLY_REQUIRED/)
  await absent(dest)
  const {
    discovery: { graph },
  } = await discover(q)
  assert.deepEqual(
    graph.steps.map((s) => s.id),
    ['call1', 'call2'],
  )
  assert.equal(graph.steps[1].args.inventory, 'call1.result')
  assert.deepEqual(graph.outputs, { once: 'call1.result', twice: 'call2.result' })
  await using((await read('bundle/mcp.json')).mcpServers.any2mcp, async ({ call }) => {
    const e = example(87, 18)
    assert.deepEqual(await call(q.name, e.input), e.output)
  })
})
const stats = () => ({ ...counters(), bindings: 0, memoHits: 0, mergedOrders: 0 })
const operation = (index, inputs, outputs, read) => ({
  index,
  inputs,
  outputs,
  read,
  accepts: () => true,
})
test('compare named arguments and source fields independently of topological order and IDs', () => {
  const a = { tool: 'foo', id: 'a', args: { sku: 'input.left' } }
  const b = { tool: 'bar', id: 'b', args: { sku: 'input.right' } }
  const c = { tool: 'sub', id: 'c', args: { x: 'a.units', y: 'b.used' } }
  const graph = (steps, outputs = { result: 'c.delta' }) => expressions({ steps, outputs })
  const key = graph([a, b, c])
  assert.deepEqual(
    graph([b, { ...a, id: 'd' }, { ...c, args: { y: 'b.used', x: 'd.units' } }]),
    key,
  )
  assert.notDeepEqual(graph([a, b, { ...c, args: { x: 'b.used', y: 'a.units' } }]), key)
  assert.notDeepEqual(graph([a, b, c], { result: 'c.amount' }), key)
  assert.throws(() => graph([a, c, b]), /DISCOVER_GRAPH_CHANGED/)
  assert.throws(() => graph([a, a, b, c]), /DISCOVER_GRAPH_CHANGED/)
})
test('generalizes across source order, parameter labels, varying data and simultaneous outputs', async () => {
  for (let seed = 1; seed <= 12; seed++) {
    const row = (i) => ({
      input: { p: 'A' + i, q: 'B' + i },
      output: { finish: String(i * 31 + seed - i * seed), caption: 'tag' + (seed + i) },
    })
    const a = operation(0, ['x'], ['a', 'b'], ({ x }) =>
      x.startsWith('A')
        ? { a: String(+x.slice(1) * 31 + seed), b: 'tag' + (seed + +x.slice(1)) }
        : undefined,
    )
    const b = operation(1, ['x'], ['v'], ({ x }) =>
      x.startsWith('B') ? { v: String(+x.slice(1) * seed) } : undefined,
    )
    const c = operation(2, ['m', 'n'], ['out'], ({ m, n }) =>
      Number.isFinite(m - n) ? { out: String(m - n) } : undefined,
    )
    const order = seed % 2 ? [c, b, a] : [a, b, c]
    const counter = stats()
    const found = await searchGraph(
      order,
      [1, 2, 3].map(row),
      { maxSteps: 3, maxUsesPerTool: 1 },
      counter,
    )
    assert.equal(found.length, 1)
    assert.equal(counter.depth, 3)
    const fresh = row(17)
    assert.deepEqual((await executeGraph(found[0], fresh.input)).output, fresh.output)
    assert.equal(await executeGraph(found[0], { p: 'removed', q: 'B1' }), undefined)
  }
})
test('stop on ambiguity overflow, exhausted budgets, unconsumed inputs and incomplete trials', async () => {
  const ops = Array.from({ length: 65 }, (_, i) =>
    operation(i, ['x'], ['y'], ({ x }) => ({ y: x + '!' })),
  )
  const data = ['a', 'b'].map((x) => ({ input: { x }, output: { y: x + '!' } }))
  const limits = { maxSteps: 1, maxUsesPerTool: 1 }
  await assert.rejects(searchGraph(ops, data, limits, stats()), /DISCOVER_SEARCH_LIMIT/)
  await assert.rejects(
    searchGraph(ops.slice(0, 1), data, limits, { ...stats(), proposals: 200000 }),
    /DISCOVER_SEARCH_LIMIT/,
  )
  const extra = data.map((e) => ({ ...e, input: { ...e.input, unused: e.input.x + '2' } }))
  await assert.rejects(searchGraph(ops, extra, limits, stats()), /DISCOVER_NO_MATCH/)
  const failure = operation(1, ['x'], ['y'], () => {
    throw new Error('offline')
  })
  await assert.rejects(searchGraph([ops[0], failure], data, limits, stats()), /offline/)
})

test('two changes that cancel out in the result still fail independent signal verification', () => {
  const nodes = [
    { id: 'n1', args: { key: 'input.x' }, signals: new Map([['n1.x', ['80', '76']]]) },
    { id: 'n2', args: { key: 'input.y' }, signals: new Map([['n2.y', ['20', '24']]]) },
    { id: 'n3', args: { a: 'n1.x', b: 'n2.y' }, signals: new Map([['n3.delta', ['60', '52']]]) },
  ]
  const left = { id: 's', tool: 'stock', args: nodes[0].args }
  const right = { id: 'd', tool: 'demand', args: nodes[1].args }
  const subtract = { id: 'diff', tool: 'difference', args: { a: 's.x', b: 'd.y' } }
  const graph = { steps: [left, right, subtract], outputs: { balance: 'diff.delta' } }
  const check = compareSignals(
    { nodes, outputs: { balance: 'n3.delta' } },
    graph,
    new Map([
      ['n1.x', '75'],
      ['n2.y', '25'],
      ['n3.delta', '50'],
    ]),
  )
  const fresh = { ...graph, steps: [right, left, subtract] }
  const columns = new Map([
    ['s.x', ['80', '76', '75']],
    ['d.y', ['20', '24', '25']],
    ['diff.delta', ['60', '52', '50']],
  ])
  check(fresh, columns)
  columns.get('s.x')[2] = '77'
  columns.get('d.y')[2] = '27'
  assert.throws(() => check(fresh, columns), /DISCOVER_GRAPH_CHANGED/)
})
