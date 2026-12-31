import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, realpath, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { discoverFrom } from '../dist/discover/index.js'
import { parseGraph } from '../dist/discover/graph/request.js'
import { openFlow, previewDiscovery } from '../dist/discover/graph/flow.js'
import {
  matchObservations,
  observationQuestion,
  observationReport,
} from '../dist/discover/graph/observations.js'
import { learned, saveTool } from '../dist/capability.js'
import { importRpc } from '../dist/rpc/index.js'
import { startLibrary } from '../examples/rpc/service.mjs'
import { commands, using } from '../examples/walkthrough/support.mjs'
import { allowed, venue, hints } from '../examples/routes/venue.mjs'

const hash = (text) => createHash('sha256').update(text).digest('hex')
const absent = (file) => assert.rejects(access(file), { code: 'ENOENT' })
const base = { allowOrigin: [], allowWrite: [], confirmSamples: true }
const rules = [
  { from: 'input.item', to: 1, argument: 'key' },
  { from: 1, to: 2, field: 2 },
  { from: 1, to: 2, field: 3 },
  { from: 2, to: 'output.room', field: 2 },
]
const pair = (n) => ({ input: { item: 'key-' + n }, output: { room: 'Room-' + n } })
const witness = { name: 'stamp', source: 1, values: ['Blue-1', null, 'Blue-3'] }
async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-flow-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const samples = [1, 2, 3, 4, 5, 6, 7]
  const a =
    'id,first,second,draft\n' +
    samples.map((n) => ['key-' + n, 'Red-' + n, 'Blue-' + n, 'draft-' + n].join(',')).join('\n') +
    '\n'
  const b =
    'ref,answer\n' +
    samples
      .flatMap((n) => [
        'Red-' + n + ',' + (n === 7 ? 'Wrong' : 'Room-' + n),
        'Blue-' + n + ',Room-' + n,
      ])
      .join('\n') +
    '\n'
  const files = [join(root, 'a.csv'), join(root, 'b.csv')]
  await writeFile(files[0], a)
  await writeFile(files[1], b)
  const request = {
    version: 1,
    name: 'locate',
    topology: 'graph',
    maxSteps: 2,
    sources: [a, b].map((data) => ({ kind: 'dataset', snapshot: hash(data) })),
    examples: samples.slice(0, 5).map(pair),
  }
  const tools = join(root, 'tools')
  const dest = join(root, 'bundle')
  const path = join(root, 'policy.json')
  const lesson = join(root, 'lesson.json')
  const preview = async (q = request) => {
    await writeFile(lesson, JSON.stringify(q))
    return previewDiscovery(lesson, tools)
  }
  const view = await preview()
  const policy = { ...view.policy, rules }
  const approve = (raw) => writeFile(path, typeof raw === 'string' ? raw : JSON.stringify(raw))
  await approve(policy)
  const grants = { ...base, allowDataset: files, flowPolicy: path }
  const learn = (q = request, p) => discoverFrom(q, tools, dest, { ...grants, ...p })
  return {
    root,
    request,
    files,
    tools,
    dest,
    path,
    policy,
    view,
    approve,
    learn,
    preview,
    ...commands(root),
  }
}

test('offline review needs no source access. Scope survives more evidence but not reordered sources or changed identities', async (t) => {
  const { view, request, preview, files, run } = await setup(t)
  await Promise.all(files.map((f) => rm(f)))
  assert.deepEqual(await run('preview-discovery', 'lesson.json'), view)
  assert.deepEqual(view.policy, { version: 1, scope: view.scope, rules: [] })
  assert.doesNotMatch(JSON.stringify(view), /key-1|Blue-1|Room-1|draft|a\.csv/)
  assert.equal((await preview({ ...request, observations: [witness] })).scope, view.scope)
  assert.equal(
    (await preview({ ...request, examples: [...request.examples, pair(6)] })).scope,
    view.scope,
  )
  for (const changed of [
    { name: 'other' },
    { sources: request.sources.toReversed() },
    { sources: [{ kind: 'dataset', snapshot: 'b'.repeat(64) }] },
    { examples: request.examples.map((e) => ({ ...e, input: { other: e.input.item } })) },
  ])
    assert.notEqual((await preview({ ...request, ...changed })).scope, view.scope)
  await assert.rejects(
    preview({ ...request, sources: [{ kind: 'dataset' }] }),
    /DISCOVER_FLOW_SNAPSHOT/,
  )
})
test('deny incomplete authorization, unsupported port names and policies embedded in a lesson, even with broad consent', async (t) => {
  const { request, view, policy, learn, approve, dest } = await setup(t)
  await assert.rejects(learn({ ...request, flowPolicy: policy }), /DISCOVER_GRAPH_REQUEST/)
  await assert.rejects(learn(request, { flowPolicy: undefined }), /DISCOVER_HANDOFF_CONSENT/)
  await assert.rejects(
    learn(request, { confirmSamples: false }),
    /GENERATE_REQUIRES_READ_ONLY_BASE/,
  )
  await assert.rejects(learn(request, { allowDataset: [] }), /DISCOVER_DATASET_REQUIRED/)
  for (const bad of [
    view.policy,
    '{"version":1,"version":1,"scope":"' + view.scope + '","rules":[{"from":1,"to":2}]}',
    { ...policy, extra: true },
    { ...policy, rules: rules.concat(rules[0]) },
    ...[
      { from: 'input.unknown', to: 1 },
      { from: 3, to: 1 },
      { from: 1, to: 'output.room', argument: 'key' },
      { from: 'input.item', to: 'output.room' },
      { from: 1, to: 2, argument: 'bad' },
      { from: 1, to: 2, field: 'second' },
      { from: 'input.item', field: 1, to: 1 },
      { from: 2, to: 'output.unknown' },
    ].map((r) => ({ ...policy, rules: [...rules, r] })),
  ]) {
    await approve(bad)
    await assert.rejects(learn(request, { confirmHandoffs: true }), /DISCOVER_FLOW_POLICY/)
  }
  await approve({ ...policy, scope: 'c'.repeat(64) })
  await assert.rejects(learn(request, { confirmHandoffs: true }), /DISCOVER_FLOW_SCOPE/)
  await absent(dest)
})
test('missing ingress, intermediate and public output rules all deny even if broad consent is also present', async (t) => {
  const { request, policy, approve, learn, dest } = await setup(t)
  for (const slice of [rules.slice(1), [rules[0], rules.at(-1)], rules.slice(0, -1)]) {
    await approve({ ...policy, rules: slice })
    await assert.rejects(learn(request, { confirmHandoffs: true }), /DISCOVER_NO_MATCH/)
    await absent(dest)
  }
  await approve({ ...policy, rules: rules.filter((r) => r.field !== 3) })
  const report = await learn({ ...request, topology: undefined })
  assert.equal(report.discovery.graph.steps[0].fields[0].column, 2)
  assert.ok(report.discovery.flow.filtered > 0)
  assert.equal(report.discovery.flow.rules, 3)
})
test('a question identifies only rows and the source. Partial visible evidence resolves the tie and retains slot limits across refresh', async (t) => {
  const { request, files, dest, learn, view, run, read } = await setup(t)
  const q = { ...request, probes: [pair(6).input] }
  const tie = await learn(q)
  assert.equal(tie.status, 'ambiguous')
  assert.equal(tie.recommendation, null)
  assert.deepEqual(tie.observationQuestion, { source: 1, rows: [1, 2], groups: 2, largest: 1 })
  assert.equal(tie.flow.scope, view.scope)
  const changed = structuredClone(q)
  changed.examples[3].output.room = 'wrong'
  changed.examples[4].output.room = 'wrong'
  assert.deepEqual(await learn(changed), tie)
  await absent(dest)
  for (const change of [
    { source: 2 },
    { values: ['draft-1', null, 'draft-3'] },
    { values: ['Blue-1', null, 'Red-3'] },
    { values: ['key-1', null, 'key-3'] },
    { values: ['Room-1', null, 'Room-3'] },
  ]) {
    await assert.rejects(
      learn({ ...q, observations: [{ ...witness, ...change }] }),
      /DISCOVER_NO_MATCH/,
    )
  }
  await absent(dest)
  const report = await learn({ ...q, observations: [witness] }, { keepExamples: true })
  assert.equal(report.discovery.graph.steps[0].fields[0].column, 3)
  assert.deepEqual(report.discovery.observations, [
    { name: 'stamp', rows: [1, 3], compatible: [{ source: 1, step: 1, field: 3 }] },
  ])
  assert.doesNotMatch(JSON.stringify([tie, report]), /key-[1-7]|Blue-|Red-|draft-|Room-/)
  const project = await read('bundle/evidence/project.json')
  assert.deepEqual(project.bindings, {
    arguments: { link_1: { key: ['input.item'] }, link_2: { key: ['link_1.field_2'] } },
    outputs: { room: ['link_2.field_1'] },
  })
  const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
  await using(config, async ({ call }) =>
    assert.deepEqual(await call('locate', pair(7).input), pair(7).output),
  )
  const flags = [
    '--pin',
    report.pin,
    '--bundle',
    'bundle',
    '--confirm-samples',
    ...files.flatMap((f) => ['--allow-dataset', f]),
  ]
  assert.equal((await run('refresh', 'bundle/evidence/project.json', ...flags)).status, 'healthy')
})
test('a witness must correspond to two varying training records and cannot address either holdout', async (t) => {
  const { request } = await setup(t)
  for (const change of [
    { name: 'constructor' },
    { source: 3 },
    { values: [null, 'a', null] },
    { values: ['x', 'x', 'x'] },
    { values: ['a', 'b'] },
    { values: ['a', 'b', null, 'c'] },
    { values: [1, 2, 3] },
    { values: ['a', 'b', 'c\0'] },
  ]) {
    assert.throws(
      () => parseGraph({ ...request, observations: [{ ...witness, ...change }] }),
      /DISCOVER_/,
    )
  }
  assert.throws(
    () => parseGraph({ ...request, observations: [witness, witness] }),
    /DISCOVER_OBSERVATIONS/,
  )
})

test('global matching assigns distinct used wires, excludes decoys and does not overstate partially matching identities', () => {
  const first = {
    id: 'n1',
    args: { x: 'input.slot' },
    op: { tool: { id: 1 }, outputs: ['a', 'b', 'discard'] },
    signals: new Map([
      ['n1.a', ['Q', 'R', 'S']],
      ['n1.b', ['Q', 'R', 'T']],
      ['n1.discard', ['D', 'E', 'F']],
    ]),
  }
  const second = {
    id: 'n2',
    args: { left: 'n1.a', right: 'n1.b' },
    op: { tool: { id: 2 }, outputs: ['output'] },
    signals: new Map([['n2.output', ['X', 'Y', 'Z']]]),
  }
  const nodes = [first, second]
  const a = { name: 'any', values: ['Q', 'R', null] }
  const b = { name: 'specific', values: ['Q', 'R', 'S'] }
  assert.equal(matchObservations(nodes, [a, b]), true)
  assert.equal(matchObservations(nodes, [b, a]), true)
  assert.equal(matchObservations(nodes, [b, { ...b, name: 'another' }]), false)
  assert.equal(matchObservations(nodes, [{ ...b, values: ['D', 'E', 'F'] }]), false)
  const report = observationReport(nodes, [a, b])
  assert.deepEqual(report[0].compatible, [{ step: 1, source: 1, field: 'b' }])
  assert.deepEqual(report[1].compatible, [{ step: 1, source: 1, field: 'a' }])
  const same = { nodes }
  assert.equal(observationQuestion([same, same], 3), null)
  const split = {
    nodes: [
      {
        ...first,
        signals: new Map([
          ['n1.a', ['Q', 'R', 'P']],
          ['n1.b', ['Q', 'R', 'U']],
        ]),
      },
      second,
    ],
  }
  assert.deepEqual(observationQuestion([same, split], 3), {
    source: 1,
    rows: [1, 3],
    groups: 4,
    largest: 1,
  })
})
test('preflight fails before any web request if approved document or parameter assignment changes', async (t) => {
  const { learn, preview, approve } = await setup(t)
  const app = await venue()
  t.after(app.close)
  const q = {
    ...hints,
    topology: 'graph',
    sources: [app.request.sources[0]],
    examples: ['H42', 'H32', 'H27', 'H08'].map((ticket, i) => ({
      input: { ticket },
      output: hints.examples[i].output,
    })),
  }
  const grant = { ...base, confirmRead: true, allowOperation: allowed, allowOrigin: [app.origin] }
  const p = await preview(q)
  const flow = {
    ...p.policy,
    rules: [
      { from: 'input.ticket', to: 1 },
      { from: 1, to: 'output.hall', field: 'tag' },
    ],
  }
  await approve(flow)
  const other = structuredClone(q)
  other.sources[0].document.info.title = 'replacement'
  await assert.rejects(learn(other, grant), /DISCOVER_FLOW_SCOPE/)
  await approve({ ...flow, rules: [...flow.rules, { from: 1, to: 1, argument: 'wrong' }] })
  await assert.rejects(learn(q, grant), /DISCOVER_FLOW_POLICY/)
  assert.ok(Object.values(app.counts).every((x) => x === 0))
  await approve(flow)
  app.state.rotate = true
  await assert.rejects(learn(q, grant), /DISCOVER_GRAPH_CHANGED/)
  assert.ok(app.counts.current > 1)
})
test('scope follows actual MCP tool identity, not a reused local name. Deny a changed origin without invoking either service', async (t) => {
  const { learn, preview, approve, tools, dest } = await setup(t)
  const app = await startLibrary()
  const other = await startLibrary()
  t.after(other.close)
  t.after(app.close)
  const doc = await readFile('examples/rpc/openrpc.json')
  const tool = 'formatTitle'
  const register = async (svc) => saveTool(tools, learned(importRpc(doc, svc.url, [tool]).tools[0]))
  const old = await register(app)
  const policy = {
    ...base,
    only: [tool],
    allowOrigin: [app.origin, other.origin],
    allowRpc: [tool],
  }
  const q = {
    version: 1,
    name: 'label',
    sources: [{ kind: 'catalog', name: tool }],
    maxSteps: 1,
    examples: ['远山', '晚霞', '山谷', '湖畔'].map((name, i) => ({
      input: { name, style: i % 2 ? 'plain' : 'book' },
      output: { title: i % 2 ? name : '《' + name + '》' },
    })),
  }
  const v = await preview(q)
  const slots = [
    { from: 'input.name', to: 1, argument: 'title' },
    { from: 'input.style', to: 1, argument: 'style' },
    { from: 1, field: 'formatted', to: 'output.title' },
  ]
  for (const invalid of [
    { from: 'input.name', to: 1, argument: 'format' },
    { from: 1, field: 'formatted2', to: 'output.title' },
  ]) {
    await approve({ ...v.policy, rules: [...slots, invalid] })
    await assert.rejects(learn(q, policy), /DISCOVER_FLOW_POLICY/)
  }
  await approve({ ...v.policy, rules: slots })
  await rm(old)
  await register(other)
  const after = await preview(q)
  assert.notEqual(v.scope, after.scope)
  await assert.rejects(learn(q, policy), /DISCOVER_FLOW_SCOPE/)
  assert.deepEqual([app.requests, other.requests], [[], []])
  await absent(dest)
  await approve({ ...after.policy, rules: slots })
  const report = await learn(q, policy)
  assert.equal(report.status, 'published')
  assert.equal(report.discovery.flow.scope, after.scope)
  assert.deepEqual(app.requests, [])
  assert.ok(other.requests.length >= 4)
  for (const rpc of other.requests)
    assert.ok(
      q.examples.some((e) => e.input.name === rpc.params[0] && e.input.style === rpc.params[1]),
    )
})
test('the reviewed policy is loaded once and remains immutable during the search', async (t) => {
  const { request, policy, approve, path } = await setup(t)
  const gate = await openFlow(path, parseGraph(request))
  const op = { lookup: [{ id: 1, position: { column: 2 } }], outputs: ['a'] }
  assert.throws(() => gate.permits('input.item', [], op, 'key'), /DISCOVER_FLOW_POLICY/)
  gate.checkScope([])
  await approve({ ...policy, rules: [{ from: 'input.item', to: 2 }] })
  assert.equal(gate.permits('input.item', [], op, 'key'), true)
  assert.equal(gate.permits('input.item', [], { tool: { id: 2 } }, 'key'), false)
  assert.equal(gate.permits('n1.a', [{ id: 'n1', op }], { tool: { id: 2 } }, 'other'), true)
  assert.equal(gate.evidence().rules, 4)
  assert.equal(gate.evidence().filtered, 1)
})
