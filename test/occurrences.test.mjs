import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, writeFile, realpath, readdir, rm } from 'node:fs/promises'
import { learned, saveTool } from '../dist/capability.js'
import { learnDataset } from '../dist/dataset/index.js'
import { structuralKey } from '../dist/generate/occurrences.js'
import { parseProject } from '../dist/generate/project.js'
import { refresh } from '../dist/generate/refresh.js'
import { generate } from '../dist/generate/index.js'
import { studioConfig } from '../dist/studio/index.js'
import { using } from '../examples/walkthrough/support.mjs'

const lookup = (id, key) => ({ id, tool: 'price', args: { key } })
const read = async (f) => JSON.parse(await readFile(f, 'utf8'))
const pair = (left, right, a, b) => ({ input: { left, right }, output: { first: a, second: b } })
const prices = 'id,cents\nA,12\nB,19\nC,22\nD,31\nE,33\nF,41'
const lesson = {
  version: 1,
  name: 'quotes',
  sources: [{ kind: 'catalog', name: 'price', from: ['input.left', 'input.right'] }],
  maxSteps: 2,
  maxUsesPerTool: 2,
  examples: [pair('A', 'B', '12', '19'), pair('D', 'C', '31', '22'), pair('F', 'E', '41', '33')],
}
async function fixture(t, body = prices, name = 'price') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'a2m-reuse-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const data = join(root, 'values.csv'),
    tools = join(root, 'tools'),
    file = join(root, 'project.json'),
    out = join(root, 'published')
  await writeFile(data, body)
  const spec = await learnDataset(data, name)
  await saveTool(tools, learned({ ...spec, origin: 'file:dataset', path: '/' + name }))
  const grants = {
    allowOrigin: [],
    allowWrite: [],
    allowDataset: [data],
    confirmSamples: true,
    discover: true,
  }
  const save = async (p) => writeFile(file, JSON.stringify(p))
  const run = async (p) => {
    await save(p)
    return generate(file, tools, out, grants)
  }
  return { root, tools, grants, out, file, save, run }
}

test('only independent scheduling and invocation names disappear from the graph identity', () => {
  const key = structuralKey()
  const sub = (id, left, right) => ({ id, tool: 'delta', args: { left, right } })
  const a = lookup('p', 'input.a'),
    b = lookup('q', 'input.b')
  const first = key([a, b, sub('d', 'p.value', 'q.value')])
  assert.equal(
    first,
    key([lookup('x', 'input.b'), lookup('y', 'input.a'), sub('e', 'y.value', 'x.value')]),
  )
  assert.notEqual(first, key([a, b, sub('d', 'q.value', 'p.value')]))
  assert.notEqual(first, key([a, b, sub('d', 'p.other', 'q.value')]))
  assert.notEqual(first, key([a, b, sub('d', { constant: 'a' }, 'q.value')]))
  assert.equal(key([a, lookup('other', 'input.a')]), undefined)
  assert.throws(() => key([lookup('x', 'future.value')]), /INVALID_FLOW/)
})
test('paired read requires an explicit bound and independent holdout, then deploys exactly one permission', async (t) => {
  const { run, out, save, file, grants } = await fixture(t)
  for (const maxUsesPerTool of [0, 5, 2.5, '2'])
    assert.throws(() => parseProject({ ...lesson, maxUsesPerTool }), /INVALID_PROJECT/)
  await assert.rejects(run({ ...lesson, maxUsesPerTool: undefined }), /NO_MATCH/)
  await assert.rejects(run({ ...lesson, maxCalls: 3 }), /CALL_LIMIT/)
  const wrong = structuredClone(lesson)
  wrong.examples[2].output.first = '40'
  await assert.rejects(run(wrong), /HOLDOUT_FAILED/)
  const report = await run(lesson)
  assert.equal(report.search.calls, 4)
  assert.equal(report.search.maxUsesPerTool, 2)
  assert.equal(report.verification.passed, 3)
  assert.deepEqual(
    report.selected.map((s) => s.name),
    ['price'],
  )
  assert.deepEqual(await readdir(join(out, 'tools')), ['price.json'])
  const graph = await read(join(out, 'quotes.json'))
  assert.deepEqual(graph.steps, [lookup('call1', 'input.left'), lookup('call2', 'input.right')])
  assert.deepEqual(graph.outputs, { first: 'call1.value', second: 'call2.value' })
  const service = (await read(join(out, 'mcp.json'))).mcpServers.any2mcp
  assert.deepEqual(
    service.args.filter((_, i) => service.args[i - 1] === '--only'),
    ['price'],
  )
  await using(service, async ({ call, request }) => {
    for (const row of [
      pair('B', 'A', '19', '12'),
      pair('C', 'C', '22', '22'),
      pair('D', 'E', '31', '33'),
    ])
      assert.deepEqual(await call('quotes', row.input), row.output)
    assert.equal((await request('quotes', { left: 'A', right: 'X' })).isError, true)
    assert.equal((await request('price', { key: 'B' })).isError, true)
  })
  const check = () => refresh(file, out, { ...grants, pin: report.pin })
  assert.equal((await check()).status, 'healthy')
  await save({ ...lesson, sources: [{ ...lesson.sources[0], from: ['input.left'] }] })
  await assert.rejects(check(), /REFRESH_SCOPE/)
  await save({ ...lesson, maxUsesPerTool: 1 })
  await assert.rejects(check(), /REFRESH_READ_ONLY/)
  await save(lesson)
  await writeFile(join(out, 'report.json'), '{}')
  assert.equal((await check()).status, 'healthy')
})

test('ambiguous paired fields survive cache hits, compare probes, refine and resume through stdio', async (t) => {
  const { tools, out, grants } = await fixture(t, 'id,cents\nA,10\nB,10\nC,22\nD,22\nE,33\nF,41')
  const { mcpServers } = await studioConfig(tools, out, grants)
  const task = {
    name: 'quotes',
    maxUsesPerTool: 2,
    maxSteps: 2,
    examples: [pair('A', 'B', '10', '10'), pair('D', 'C', '22', '22'), pair('F', 'E', '41', '33')],
  }
  const probe = pair('C', 'F', '22', '41')
  const pin = await using(mcpServers.any2mcp_studio, async ({ call, request }) => {
    const failed = await request('a2m_learn', task)
    assert.equal(failed.isError, true)
    assert.equal(failed.content[0].text, 'GENERATE_AMBIGUOUS')
    assert.deepEqual(await readdir(out), [])
    const report = await call('a2m_compare', { ...task, probes: [probe.input] })
    assert.equal(report.candidates, 2)
    assert.equal(report.recommended.probe, 1)
    assert.deepEqual(report.probes[0].partitions, [1, 1])
    assert.equal(report.stats.probeCalls, 1)
    assert.ok(report.stats.cacheHits > 0)
    const result = await call('a2m_learn', {
      ...task,
      examples: [...task.examples.slice(0, -1), probe, task.examples[2]],
    })
    assert.equal(result.verification.passed, 4)
    return result.pin
  })
  await using(mcpServers.any2mcp_studio, async ({ call }) => {
    const row = pair('F', 'A', '41', '10')
    const result = await call('a2m_run', { name: 'quotes', pin, input: row.input })
    assert.deepEqual(result.output, row.output)
    const checked = await call('a2m_check', { name: 'quotes', pin, examples: [row] })
    assert.equal(checked.verification.ok, true)
  })
})

test('a chain can reuse one earlier output when the project permits it, with per-step refresh evidence', async (t) => {
  const { run, file, out, save, grants } = await fixture(
    t,
    'id,parent\nA,G\nB,H\nC,I\nG,X\nH,Y\nI,Z\nD,J\nJ,W',
    'ancestry',
  )
  const project = {
    ...lesson,
    name: 'grandparent',
    sources: [{ kind: 'catalog', name: 'ancestry', from: ['input.child', 'ancestry.value'] }],
    examples: [
      ['A', 'G', 'X'],
      ['B', 'H', 'Y'],
      ['C', 'I', 'Z'],
    ].map(([child, mid, root], i) => ({
      input: { child },
      output: { root },
      ...(i < 2 ? { via: [mid] } : {}),
    })),
  }
  await assert.rejects(
    run({ ...project, sources: [{ ...project.sources[0], from: ['input.child'] }] }),
    /NO_MATCH/,
  )
  const report = await run(project)
  assert.equal(report.plan.steps[1].args.key, 'call1.value')
  const check = () => refresh(file, out, { ...grants, pin: report.pin })
  assert.equal((await check()).status, 'healthy')
  project.examples[1].via = ['other']
  await save(project)
  const drift = await check()
  assert.equal(drift.status, 'drift')
  assert.equal(drift.diagnosis.cases[1].handoffMismatchAt, 'call1')
  assert.deepEqual(drift.diagnosis.cases[1].completed, [])
  assert.ok(!JSON.stringify(drift).includes('other'))
})

test('four symmetric branches have one minimal explanation even for a tool named call1', async (t) => {
  const { run } = await fixture(t, prices, 'call1')
  const rows = [
    ['A', 'B', 'C', 'D'],
    ['C', 'D', 'E', 'F'],
    ['F', 'E', 'D', 'C'],
  ]
  const matrix = Object.fromEntries(
    prices
      .split('\n')
      .slice(1)
      .map((line) => line.split(',')),
  )
  const project = {
    ...lesson,
    name: 'four',
    sources: 'granted',
    maxSteps: 4,
    maxUsesPerTool: 4,
    examples: rows.map((ids) => ({
      input: Object.fromEntries(ids.map((v, i) => ['sku' + i, v])),
      output: Object.fromEntries(ids.map((v, i) => ['cents' + i, matrix[v]])),
    })),
  }
  await assert.rejects(run({ ...project, maxUsesPerTool: 3 }), /NO_MATCH/)
  const report = await run(project)
  assert.equal(report.plan.steps.length, 4)
  assert.equal(report.selected.length, 1)
  assert.equal(report.verification.passed, 3)
  assert.equal(report.search.depth, 4)
})
