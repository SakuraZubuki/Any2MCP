import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseProject } from '../dist/generate/project.js'
import { unitQuestions, confirmDirections } from '../dist/generate/conversions.js'
import { commands, using } from '../examples/walkthrough/support.mjs'

const live = {
  skip:
    process.platform !== 'darwin' || !existsSync('/usr/share/misc/units.lib')
      ? 'Requires Darwin units'
      : false,
}
const direction = { step: 1, from: 'kg', to: 'gram' }
const other = { step: 1, from: 'liter', to: 'milliliter' }
const examples = [
  ['1.2', '1200'],
  ['2.25', '2250'],
  ['4', '4000'],
].map(([x, y]) => ({ input: { x }, output: { y } }))
const project = {
  version: 1,
  name: 'weight',
  sources: 'granted',
  examples,
  conversions: [direction],
}
test('unit constraints require supported directions and a consistent observed chain', () => {
  assert.deepEqual(parseProject(project).conversions, [direction])
  for (const conversions of [
    [],
    [direction, direction],
    [{ ...direction, step: 0 }],
    [{ ...direction, step: 2 }],
    [{ ...direction, from: 'KG' }],
    [{ ...direction, to: 'liter' }],
    [{ ...direction, tool: 'guess' }],
  ])
    assert.throws(() => parseProject({ ...project, conversions }), /GENERATE_INVALID_/)
  const traced = {
    ...project,
    examples: examples.map((e, i) => (i === 2 ? e : { ...e, via: [e.output.y] })),
  }
  assert.throws(
    () => parseProject({ ...traced, conversions: [{ ...other, step: 2 }, direction] }),
    /INVALID_CONVERSIONS/,
  )
  assert.deepEqual(
    parseProject({ ...traced, conversions: [direction, { step: 2, from: 'gram', to: 'kg' }] })
      .conversions.length,
    2,
  )
})

test('suggest only supported choices on a common chain and check graph bindings independently of reports', () => {
  const mass = {
    name: 'mass',
    contract: { provider: 'units', dimension: 'mass', from: 'kg', to: 'gram' },
    evidence: { fingerprint: 'A' },
  }
  const volume = {
    name: 'volume',
    contract: { provider: 'units', dimension: 'volume', from: 'liter', to: 'milliliter' },
    evidence: { fingerprint: 'B' },
  }
  const plain = { name: 'plain', contract: { provider: 'peer' } }
  const graph = (name) => ({
    steps: [
      { tool: 'plain', id: 'start', args: {} },
      { tool: name, id: 'finish', args: { value: 'start.amount' } },
    ],
  })
  const tools = [mass, volume, plain]
  const graphs = [graph('mass'), graph('volume')]
  assert.deepEqual(unitQuestions(graphs, tools, 0), [])
  assert.deepEqual(unitQuestions([...graphs, graph('plain')], tools, 1), [])
  assert.equal(unitQuestions(graphs, tools, 1)[0].choices.length, 2)
  const chosen = [{ ...direction, step: 2 }]
  assert.equal(confirmDirections(chosen, 1, graphs[0], tools)[0].input, 'start.amount')
  assert.throws(() => confirmDirections(chosen, 1, graphs[1], tools), /MISMATCH/)
  const detached = graph('mass')
  detached.steps[1].args.value = 'input.x'
  assert.throws(() => confirmDirections(chosen, 1, detached, tools), /MISMATCH/)
})

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-direction-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { run, read, save } = commands(root)
  await run('discover-units', '--tools', 'tools')
  const flags = ['--allow-units', '--tools', 'tools', '--confirm-samples']
  const pair = ['--only', 'units_kg_to_gram', '--only', 'units_liter_to_ml']
  return { root, run, read, save, flags, pair }
}
test(
  'a real MCP comparison elicits the missing unit and cannot authorize absent methods or train on the holdout',
  live,
  async (t) => {
    const { root, run, read, save, flags, pair } = await setup(t)
    const config = await run('studio-config', '--workspace', 'tasks', ...flags, ...pair)
    const lesson = { name: project.name, examples, maxSteps: 1, maxCalls: 16 }
    const selected = await using(
      config.mcpServers.any2mcp_studio,
      async ({ call, request, client }) => {
        const catalog = await call('a2m_catalog', {})
        assert.equal(catalog.approved, 2)
        assert.deepEqual(catalog.tools.map((t) => t.conversion.dimension).sort(), [
          'mass',
          'volume',
        ])
        const livePage = await client.readResource({ uri: 'any2mcp://catalog/units' })
        assert.deepEqual(JSON.parse(livePage.contents[0].text).tools, catalog.tools)
        const tie = await call('a2m_compare', { ...lesson, probes: [{ x: '0.015' }] })
        assert.equal(tie.candidates, 2)
        assert.equal(tie.recommended, null)
        assert.equal(tie.unitQuestions[0].step, 1)
        assert.deepEqual(tie.unitQuestions[0].choices.map((c) => c.from).sort(), ['kg', 'liter'])
        const failed = async (patch, reason) => {
          const r = await request('a2m_learn', { ...lesson, ...patch })
          assert.ok(r.isError)
          assert.match(r.content[0].text, reason)
        }
        await failed({}, /GENERATE_AMBIGUOUS/)
        await failed(
          { candidates: ['units_liter_to_ml'], conversions: [direction] },
          /CONVERSION_UNAVAILABLE/,
        )
        await failed(
          { conversions: [{ step: 1, from: 'inch', to: 'cm' }] },
          /CONVERSION_UNAVAILABLE/,
        )
        await failed(
          {
            conversions: [direction],
            examples: [...examples.slice(0, 2), { input: { x: '4' }, output: { y: '4001' } }],
          },
          /HOLDOUT_FAILED/,
        )
        assert.deepEqual(await readdir(join(root, 'tasks')), [])
        const resolved = await call('a2m_learn', {
          ...lesson,
          conversions: [direction],
          maxCalls: 2,
        })
        assert.deepEqual(resolved.search.constrainedSteps, [1])
        assert.equal(resolved.search.poolSize, 2)
        assert.equal(resolved.search.calls, 2)
        assert.equal(resolved.confirmedConversions[0].fingerprint, resolved.selected[0].fingerprint)
        assert.equal(resolved.confirmedConversions[0].input, 'input.x')
        assert.equal(resolved.verification.passed, 3)
        return resolved
      },
    )
    const bundle = 'tasks/weight'
    const consumer = (await read(bundle + '/mcp.json')).mcpServers.any2mcp
    assert.deepEqual(
      consumer.args.filter((v, i) => consumer.args[i - 1] === '--only'),
      ['units_kg_to_gram'],
    )
    await using(consumer, async ({ call }) =>
      assert.deepEqual(await call('weight', { x: '3.035' }), { y: '3035' }),
    )
    const args = ['--bundle', bundle, '--pin', selected.pin, '--allow-units', '--confirm-samples']
    await save('review.json', project)
    const ok = await run('refresh', 'review.json', ...args)
    assert.equal(ok.status, 'healthy')
    await save('conflict.json', { ...project, conversions: [other] })
    await assert.rejects(run('refresh', 'conflict.json', ...args), /CONVERSION_MISMATCH/)
    await assert.rejects(run('refresh', 'review.json', '--recorded', ...args), /RECORDING_ONLY/)
  },
)
test(
  'a demonstrated table to conversion handoff is resolved by step, never by its numeric multiplier',
  live,
  async (t) => {
    const { root, run, read, save, flags, pair } = await setup(t)
    await writeFile(join(root, 'data.csv'), 'id,amount\nA,1.2\nB,2.25\nC,4\nD,0.05\n')
    await run('learn-dataset', 'data.csv', '--name', 'source_data', '--tools', 'tools')
    const lesson = {
      ...project,
      examples: examples.map((e, i) => ({
        input: { code: 'ABC'[i] },
        output: e.output,
        ...(i === 2 ? {} : { via: [e.input.x] }),
      })),
      conversions: [{ ...direction, step: 2 }],
    }
    await save('task.json', lesson)
    const opts = [
      ...flags,
      ...pair,
      '--only',
      'source_data',
      '--allow-dataset',
      'data.csv',
      '--discover',
    ]
    const report = await run('generate', 'task.json', '--out', 'weight', ...opts)
    assert.equal(report.confirmedConversions[0].input, 'source_data.value')
    assert.equal(report.confirmedConversions[0].tool, 'units_kg_to_gram')
    assert.equal(report.selected.length, 2)
    const cfg = (await read('weight/mcp.json')).mcpServers.any2mcp
    await using(cfg, async ({ call }) =>
      assert.deepEqual(await call('weight', { code: 'D' }), { y: '50' }),
    )
  },
)
