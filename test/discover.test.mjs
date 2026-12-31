import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { access, mkdtemp, writeFile, readFile, readdir, rm, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { discoverFrom } from '../dist/discover/index.js'
import { parseDiscovery } from '../dist/discover/request.js'
import { counters, searchRoutes, distinguish } from '../dist/discover/route.js'
import { commands, using } from '../examples/walkthrough/support.mjs'
import { venue, hints, answers, allowed } from '../examples/routes/venue.mjs'
const sample = (ticket, hall) => ({ input: { ticket }, output: { hall } })
const policy = { allowOrigin: [], allowWrite: [], confirmSamples: true, confirmHandoffs: true }
const route = (name) => resolve('examples/routes', name)
const files = ['halls.json', 'tickets.csv', 'sections.tsv'].map(route)
const grants = { ...policy, allowDataset: files }
const alternate = route('alternate.tsv')
const extra = { ...policy, allowDataset: [...files, alternate] }
const flags = [
  '--confirm-samples',
  '--confirm-handoffs',
  ...files.flatMap((f) => ['--allow-dataset', f]),
]
const absent = (path) => assert.rejects(access(path), { code: 'ENOENT' })
async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-discover-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dest = join(root, 'bundle')
  const discover = (q = hints, p = grants) => discoverFrom(q, join(root, 'tools'), dest, p)
  return { root, dest, discover, ...commands(root) }
}
test('endpoints only: learn the order and columns of three unordered files, verify fresh callers, narrow grants, support refresh', async (t) => {
  const { root, run, read } = await setup(t)
  const unused = resolve('examples/labels/stock.csv')
  const report = await run(
    'discover',
    route('find.json'),
    ...flags,
    '--allow-dataset',
    unused,
    '--keep-examples',
    '--out',
    'bundle',
  )
  assert.deepEqual(report, await read('bundle/report.json'))
  assert.equal(report.status, 'published')
  assert.equal(report.verification.passed, 4)
  assert.equal(report.discovery.depth, 3)
  assert.equal(report.discovery.training, 2)
  assert.equal(report.discovery.observedHandoffs, 0)
  assert.doesNotMatch(JSON.stringify(report), /T16|east-wing|T38|水墨厅|T49|林间厅|tickets\.csv/)
  const service = (await read('bundle/mcp.json')).mcpServers.any2mcp
  assert.ok(!service.args.includes(unused))
  const derived = await read('bundle/evidence/project.json')
  assert.equal((await stat(join(root, 'bundle/evidence/project.json'))).mode & 0o777, 0o600)
  assert.deepEqual(derived.examples[0].via, ['east-wing', 'H42'])
  assert.deepEqual(derived.examples[2].via, ['ink-lane', 'H27'])
  assert.equal(derived.examples[3].via, undefined)
  for (const rows of [answers.slice(0, 2), answers.slice(2)])
    await using(service, async ({ client, call, request }) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ['locate_hall'],
      )
      assert.equal((await request('link_2', { key: 'east-wing' })).isError, true)
      for (const [ticket, hall] of rows)
        assert.deepEqual(await call('locate_hall', { ticket }), { hall })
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
        ...files.flatMap((f) => ['--allow-dataset', f]),
      )
    ).status,
    'healthy',
  )
})
test('identical initial routes stay ambiguous even if the held-out answers would break the tie. Recommend a probe without revealing values', async (t) => {
  const { discover, dest, read } = await setup(t)
  const query = { ...hints, probes: ['missing', 'T61', 'T50'] }
  const challenge = await discover(query, extra)
  assert.equal(challenge.status, 'ambiguous')
  assert.equal(challenge.candidates.length, 2)
  assert.deepEqual(challenge.recommendation, { probe: 3, groups: 2, largest: 1 })
  assert.doesNotMatch(JSON.stringify(challenge), /T16|T38|T50|水墨厅|林间厅|星空厅|山谷厅/)
  assert.deepEqual(
    await discover(
      {
        ...query,
        examples: [...query.examples.slice(0, 2), sample('T38', 'x'), sample('T49', 'y')],
      },
      extra,
    ),
    challenge,
  )
  assert.equal((await discover(hints, extra)).recommendation, null)
  const ask = await discover(hints, { ...extra, suggestKeys: true })
  assert.equal(ask.recommendation.input, 'T50')
  await absent(dest)
  const next = structuredClone(hints)
  next.examples.splice(-2, 0, sample(...answers[0]))
  const learned = await discover(next, extra)
  assert.equal(learned.discovery.training, 3)
  assert.equal(learned.verification.passed, 5)
  await absent(join(dest, 'evidence'))
  assert.ok(!(await read('bundle/mcp.json')).mcpServers.any2mcp.args.includes(alternate))
})
test('ambiguous CLI returns machine-readable advice with code 2, does not create the target', async (t) => {
  const { text, dest } = await setup(t)
  await assert.rejects(
    text('discover', route('find.json'), ...flags, '--allow-dataset', alternate, '--out', 'bundle'),
    (e) => {
      const result = JSON.parse(e.stdout)
      return (
        e.code === 2 &&
        result.status === 'ambiguous' &&
        !result.recommendation &&
        result.candidates.length === 2
      )
    },
  )
  await absent(dest)
})
test('separate stage and task holdouts fail closed. No second choice or abandoned workspace', async (t) => {
  const { root, discover } = await setup(t)
  for (const [i, code] of [
    [2, /DISCOVER_HOLDOUT_FAILED/],
    [3, /GENERATE_HOLDOUT_FAILED/],
  ]) {
    const q = structuredClone(hints)
    q.examples[i].output.hall = 'Wrong'
    await assert.rejects(discover(q), code)
    assert.deepEqual(await readdir(root), [])
  }
})
test('partial observations constrain connections. A stale or different intermediate cannot be excused by a correct answer', async (t) => {
  const { discover } = await setup(t)
  const q = structuredClone(hints)
  q.examples[0].via = ['wrong', 'H42']
  await assert.rejects(discover(q), /DISCOVER_NO_MATCH/)
  q.examples[0].via = ['east-wing', 'H42']
  assert.equal((await discover(q)).discovery.observedHandoffs, 1)
})
test('strict observations reject repeated probes, hidden hints, executable paths and writes', () => {
  for (const patch of [
    { sources: [{ kind: 'dataset', path: '/unapproved' }] },
    { sources: [{ kind: 'table', url: 'https://remote.invalid' }] },
    { sources: [{ kind: 'write' }] },
    { maxSteps: 5 },
    { name: 'link_3' },
    { probes: ['T49'] },
    { probes: ['a', 'a'] },
    { maxCalls: 513 },
  ])
    assert.throws(() => parseDiscovery({ ...hints, ...patch }), /DISCOVER_/)
  for (const i of [2, 3]) {
    const q = structuredClone(hints)
    q.examples[i].via = ['not a hint']
    assert.throws(() => parseDiscovery(q), /DISCOVER_HOLDOUT/)
  }
})
test('validate every authority and the full destination before the first read', async (t) => {
  const { discover, dest } = await setup(t)
  const app = await venue()
  t.after(app.close)
  const spec = app.request.sources[0]
  const opts = { ...grants, allowOrigin: [app.origin], allowOperation: allowed, confirmRead: true }
  const q = { ...hints, sources: [spec, { kind: 'dataset' }] }
  for (const [bad, code] of [
    [{ confirmHandoffs: false }, /HANDOFF_CONSENT/],
    [{ allowWrite: ['a'] }, /READ_ONLY/],
    [{ allowOrigin: [] }, /ORIGIN_REQUIRED/],
    [{ allowOperation: allowed.slice(0, 1) }, /OPERATION_REQUIRED/],
    [{ allowDataset: [] }, /DATASET_REQUIRED/],
    [{ confirmRead: false }, /CONFIRM_READ/],
  ]) {
    await assert.rejects(discover(q, { ...opts, ...bad }), code)
  }
  await assert.rejects(discover(app.request, opts), /ONLY_REQUIRED/)
  await assert.rejects(discover({ ...q, sources: [spec, spec] }, opts), /DUPLICATE_SOURCE/)
  await writeFile(dest, 'untouched')
  await assert.rejects(discover(q, opts), /DESTINATION_EXISTS/)
  assert.equal(await readFile(dest, 'utf8'), 'untouched')
  assert.ok(Object.values(app.counts).every((n) => n === 0))
})
test('a dangerous false shortcut on the first two rows fails the first holdout and never falls back to a longer path', async (t) => {
  const { root, discover, dest } = await setup(t)
  const file = join(root, 'shortcut.csv')
  await writeFile(file, 'id,hall\nT16,晨光厅\nT27,溪流厅\nT38,错误\nT49,林间厅\n')
  await assert.rejects(
    discover(hints, { ...grants, allowDataset: [file, ...files] }),
    /DISCOVER_HOLDOUT_FAILED/,
  )
  await absent(dest)
})
test('budget exhaustion after finding a match cannot silently turn it into a unique answer', async () => {
  const edge = { source: { kind: 'dataset' }, group: 'a', read: (k) => k }
  const rows = [
    { input: 'A', output: 'A' },
    { input: 'B', output: 'B' },
  ]
  await assert.rejects(
    searchRoutes([edge, edge], rows, 1, undefined, { ...counters(), proposals: 199999 }),
    /LIMIT/,
  )
  await assert.rejects(searchRoutes(Array(65).fill(edge), rows, 1, undefined, counters()), /LIMIT/)
})
test('only all-source probes are considered and the most balanced partition wins', async () => {
  const routes = ['A', 'B', 'C', 'D'].map((letter, i) => ({
    path: [
      {
        read: (key) =>
          key === 'missing' && i === 2 ? undefined : key === 'tie' && i > 0 ? 'B' : letter,
      },
    ],
  }))
  const choice = await distinguish(routes, ['missing', 'tie', 'split'], new Set(), false)
  assert.deepEqual(choice, { checked: 2, recommendation: { probe: 3, groups: 4, largest: 1 } })
})
test('scope-specific hashes allow a subset of file approvals and forbid a missing digest', async (t) => {
  const { discover } = await setup(t)
  const hash = async (f) =>
    createHash('sha256')
      .update(await readFile(f))
      .digest('hex')
  const sources = await Promise.all(
    files.map(async (f) => ({ kind: 'dataset', snapshot: await hash(f) })),
  )
  await assert.rejects(
    discover({ ...hints, sources }, { ...extra, allowDataset: files.slice(0, 2) }),
    /DATASET_REQUIRED/,
  )
  assert.equal((await discover({ ...hints, sources }, extra)).status, 'published')
})

test('a competing GET that takes over the same business values during relearning may not silently replace the winner', async (t) => {
  const { discover, dest } = await setup(t)
  const app = await venue()
  t.after(app.close)
  app.state.rotate = true
  const q = {
    ...hints,
    sources: [app.request.sources[0]],
    examples: ['H42', 'H32', 'H27', 'H08'].map((code, i) =>
      sample(code, hints.examples[i].output.hall),
    ),
  }
  await assert.rejects(
    discover(q, {
      ...policy,
      confirmRead: true,
      allowOperation: allowed,
      allowOrigin: [app.origin],
    }),
    /DISCOVER_ROUTE_CHANGED/,
  )
  assert.equal(app.counts.unknown, 0)
  assert.ok(app.counts.previous >= 2)
  await absent(dest)
})

test(
  'use an actual approved MCP transform between a file and two live applications. Budget or missing catalog authority vetoes publication',
  { timeout: 180000 },
  async (t) => {
    const { installed } = await import('../dist/toolpacks/engine.js')
    if (!(await installed('uconv'))) return t.skip('ICU uconv required')
    const { run, discover, read, dest } = await setup(t)
    const app = await venue()
    t.after(app.close)
    const grants = {
      ...policy,
      allowIcu: true,
      allowDataset: [files[1]],
      confirmRead: true,
      allowOperation: allowed,
      allowOrigin: [app.origin],
      only: ['icu_lower', 'icu_upper'],
    }
    await run('discover-icu', '--tools', 'tools')
    await assert.rejects(discover(app.request, { ...grants, allowIcu: false }))
    assert.ok(Object.values(app.counts).every((n) => n === 0))
    await assert.rejects(discover({ ...app.request, maxCalls: 1 }, grants), /DISCOVER_CALL_LIMIT/)
    await absent(dest)
    const report = await discover(app.request, grants)
    assert.deepEqual(
      report.discovery.path.map((e) => e.kind),
      ['dataset', 'catalog', 'table', 'spec'],
    )
    assert.equal(report.discovery.path[1].name, 'icu_upper')
    assert.equal(report.discovery.path[3].operation, 'current_halls')
    assert.ok(report.discovery.calls > 0)
    assert.equal(report.discovery.observedHandoffs, 0)
    const service = (await read('bundle/mcp.json')).mcpServers.any2mcp
    assert.ok(!service.args.includes('icu_lower'))
    await using(service, async ({ call, request }) => {
      assert.deepEqual(await call('locate_hall', { ticket: 'T50' }), { hall: '星空厅' })
      app.state.drift = true
      assert.equal((await request('locate_hall', { ticket: 'T50' })).isError, true)
    })
    assert.equal(app.counts.unknown, 0)
  },
)
