import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { parse } from 'csv-parse/sync'
import { commands, using } from '../walkthrough/support.mjs'
import { checks, converter, examples, method, openMuseum, request, rules, task } from './museum.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, read, save } = commands(root, opts.installed)
for (const file of ['art.csv', 'openrpc.json'])
  await copyFile(new URL(file, import.meta.url), join(root, file), constants.COPYFILE_EXCL)
const data = await readFile(join(root, 'art.csv'))
const records = parse(data, { columns: true })
const snapshot = createHash('sha256').update(data).digest('hex')
const lesson = request(snapshot)
await save('request.json', lesson)
const { report: icu } = await run('discover-icu', '--tools', 'tools')
assert.ok(
  icu.checks.some((c) => c.name === converter && c.status === 'verified'),
  'ICU Latin-ASCII required',
)
const museum = await openMuseum()
try {
  const imported = await run(
    'import-rpc',
    'openrpc.json',
    '--url',
    museum.url,
    '--method',
    method,
    '--tools',
    'tools',
  )
  assert.equal(imported.authorization, 'none')
  assert.equal(museum.calls.length, 0)
  const grants = [
    '--allow-origin',
    museum.origin,
    '--allow-rpc',
    method,
    '--allow-icu',
    '--allow-dataset',
    'art.csv',
    '--confirm-samples',
  ]
  const discover = [
    'discover',
    'request.json',
    '--tools',
    'tools',
    '--only',
    method,
    '--only',
    converter,
    ...grants,
  ]
  museum.phase('baseline')
  const baseline = await run(...discover, '--confirm-handoffs', '--out', 'baseline')
  assert.equal(baseline.status, 'published')
  const broad = museum.calls.slice()
  const draft = ({ params }) => Object.values(params).some((v) => v.startsWith('DRAFT-'))
  assert.ok(broad.some(draft))

  museum.phase('preview')
  const preview = await run('preview-discovery', 'request.json', '--tools', 'tools')
  assert.equal(museum.calls.length, broad.length)
  assert.deepEqual(preview.policy, { version: 1, scope: preview.scope, rules: [] })
  assert.deepEqual(
    preview.sources.map((s) => s.name ?? s.snapshot),
    [method, snapshot, converter],
  )
  await save('preview.json', preview)
  const policy = { ...preview.policy, rules }
  await save('policy.json', policy)
  const scoped = ['--flow-policy', 'policy.json']

  const denied = []
  async function reject(label, code, args) {
    museum.phase(label)
    const n = museum.calls.length
    await assert.rejects(
      run(...args, '--out', label),
      (error) => error.code === 1 && error.stderr.trim() === code,
    )
    assert.equal(museum.calls.length, n)
    await assert.rejects(lstat(join(root, label)), { code: 'ENOENT' })
    denied.push({ label, code, rpcCalls: 0 })
  }
  await reject('no-consent', 'DISCOVER_HANDOFF_CONSENT', discover)
  const noRpc = discover.slice()
  noRpc.splice(noRpc.indexOf('--allow-rpc'), 2)
  await reject(
    'no-rpc-grant',
    'Each --only must refer to a learned tool with all required grants',
    [...noRpc, ...scoped],
  )
  await save('reordered.json', { ...lesson, sources: [...lesson.sources].reverse() })
  await reject('reordered', 'DISCOVER_FLOW_SCOPE', [
    'discover',
    'reordered.json',
    ...discover.slice(2),
    ...scoped,
  ])
  await save('no-hall.json', { ...policy, rules: rules.filter((r) => r.argument !== 'hall') })
  await reject('no-hall', 'DISCOVER_NO_MATCH', [...discover, '--flow-policy', 'no-hall.json'])

  museum.phase('discover')
  const report = await run(...discover, ...scoped, '--keep-examples', '--out', 'bundle')
  assert.equal(report.status, 'published')
  assert.equal(report.mode, 'team')
  assert.equal(report.verification.passed, examples.length)
  const { graph, flow, training, sourceHoldout, taskHoldout } = report.discovery
  assert.deepEqual([training, sourceHoldout, taskHoldout], [3, 1, 1])
  assert.deepEqual(graph, baseline.discovery.graph)
  assert.equal(flow.scope, preview.scope)
  assert.equal(flow.rules, rules.length)
  assert.ok(flow.filtered > 0)
  const [lookup, plaque, ascii] = graph.steps
  assert.deepEqual(
    graph.steps.map((s) => s.source),
    [2, 1, 3],
  )
  assert.equal(lookup.snapshot, snapshot)
  assert.deepEqual(lookup.args, { key: 'input.piece' })
  assert.deepEqual(
    lookup.fields.map((f) => [f.key, f.column]),
    [
      [1, 2],
      [1, 3],
    ],
  )
  assert.deepEqual(plaque.args, {
    title: lookup.id + '.' + lookup.fields[0].alias,
    hall: lookup.id + '.' + lookup.fields[1].alias,
  })
  assert.deepEqual(ascii.args, { text: plaque.id + '.caption' })
  assert.deepEqual(graph.outputs, { sign: ascii.id + '.text' })
  const projectFile = 'bundle/evidence/project.json'
  const project = await read(projectFile)
  assert.deepEqual(project.bindings, {
    arguments: {
      [lookup.tool]: { key: ['input.piece'] },
      [method]: { title: [plaque.args.title], hall: [plaque.args.hall] },
      [converter]: { text: [ascii.args.text] },
    },
    outputs: { sign: [graph.outputs.sign] },
  })
  assert.ok(!JSON.stringify(project).includes('DRAFT-'))

  const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
  assert.deepEqual(config.args.filter((x) => x.startsWith('--allow-')).sort(), [
    '--allow-dataset',
    '--allow-icu',
    '--allow-origin',
    '--allow-rpc',
  ])
  const values = (flag) => config.args.flatMap((v, i) => (v === flag ? [config.args[i + 1]] : []))
  assert.deepEqual(values('--allow-origin'), [museum.origin])
  assert.deepEqual(values('--allow-rpc'), [method])
  assert.deepEqual(values('--allow-dataset'), [join(root, 'art.csv')])
  assert.deepEqual(values('--pin'), [report.pin])
  assert.deepEqual(values('--only').sort(), [lookup.tool, method, converter].sort())

  museum.phase('deployed')
  await using(config, async ({ client, call, request }) => {
    const tools = (await client.listTools()).tools
    assert.deepEqual(
      tools.map((t) => t.name),
      [task],
    )
    assert.equal(tools[0].annotations.readOnlyHint, true)
    for (const { input, output } of checks) assert.deepEqual(await call(task, input), output)
    const n = museum.calls.length
    const bad = await request(task, { piece: 'M-00' })
    assert.equal(bad.isError, true)
    assert.equal(bad.structuredContent, undefined)
    assert.equal((await request(method, { title: 'DRAFT-BLOCKED', hall: 'H-7' })).isError, true)
    assert.equal(museum.calls.length, n)
  })
  // Reversing two individually valid string fields must not cause a single
  // trial request during maintenance. Keep the original evidence unchanged.
  const changed = structuredClone(project)
  changed.bindings.arguments[method] = { title: [plaque.args.hall], hall: [plaque.args.title] }
  await save('swapped.json', changed)
  const pinned = ['--bundle', 'bundle', '--pin', report.pin, ...grants]
  await reject('swapped-bindings', 'GENERATE_INVALID_BINDINGS', [
    'refresh',
    'swapped.json',
    ...pinned,
  ])
  museum.phase('refresh')
  const refresh = await run('refresh', projectFile, ...pinned)
  assert.equal(refresh.status, 'healthy')
  await save('refresh.json', refresh)
  assert.equal(museum.invalid, 0)

  // The evidence is observed at the receiver, independently of the
  // planner's counters. Check every parameter against its original row.
  const restricted = museum.calls.slice(broad.length)
  const expected = (items) =>
    items.map(({ input }) => {
      const { title, hall } = records.find((r) => r.piece === input.piece)
      return { title, hall }
    })
  const phases = {}
  for (const [phase, items] of [
    ['discover', examples],
    ['deployed', checks],
    ['refresh', examples],
  ]) {
    const received = restricted.filter((c) => c.phase === phase).map((c) => c.params)
    const allowed = expected(items)
    for (const { title, hall } of received)
      assert.ok(allowed.some((row) => row.title === title && row.hall === hall))
    for (const { title, hall } of allowed)
      assert.ok(received.some((row) => row.title === title && row.hall === hall))
    if (phase === 'deployed') assert.deepEqual(received, allowed)
    phases[phase] = received.length
  }
  assert.equal(
    restricted.length,
    Object.values(phases).reduce((a, b) => a + b, 0),
  )
  assert.equal(restricted.filter(draft).length, 0)
  const summary = {
    status: report.status,
    task,
    mode: report.mode,
    pin: report.pin,
    icu: icu.version,
    flow,
    graph,
    verification: report.verification,
    refresh: refresh.status,
    verified: checks,
    rejected: [
      ...denied,
      { label: 'unknown-piece', rpcCalls: 0 },
      { label: 'direct-rpc', rpcCalls: 0 },
    ],
    baseline: { discover: broad.length, withDraft: broad.filter(draft).length },
    scoped: { ...phases, withDraft: restricted.filter(draft).length },
    callsFile: 'rpc-calls.json',
  }
  await save('rpc-calls.json', museum.calls)
  await save('checks.json', summary)
  console.log(JSON.stringify(summary, null, 2))
} finally {
  await museum.close()
}
