import assert from 'node:assert/strict'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { using } from '../walkthrough/support.mjs'

const pair = ([x, y]) => ({ input: { x }, output: { y } })
const lesson = (name, values) => ({
  name,
  maxSteps: 1,
  maxCalls: 512,
  examples: values.map(pair),
})
const width = lesson('panel_width', [
  ['2', '5.08'],
  ['3.5', '8.89'],
  ['8.125', '20.6375'],
])
const scaled = lesson('scaled_amount', [
  ['2', '2000'],
  ['3.5', '3500'],
  ['8.125', '8125'],
])
const probes = [{ x: '1.001' }, { x: '12' }]
const trials = [
  ['0.01', '0.0254'],
  ['0.25', '0.635'],
  ['1.25', '3.175'],
  ['7', '17.78'],
  ['12.5', '31.75'],
  ['100', '254'],
].map(pair)

export async function measure({ root, studio, read, save }) {
  const evidence = await using(studio, async ({ call, request }) => {
    const { approved, tools } = await call('a2m_catalog', {})
    assert.ok(tools.some((t) => t.name === 'units_inch_to_cm'))
    const task = await call('a2m_learn', width)
    assert.equal(task.search.poolSize, approved)
    assert.deepEqual(
      task.selected.map((t) => t.name),
      ['units_inch_to_cm'],
    )
    assert.equal(task.verification.passed, 3)
    const tie = await call('a2m_compare', { ...scaled, probes })
    assert.equal(tie.stats.poolSize, approved)
    assert.ok(tie.candidates > 1)
    assert.equal(tie.recommended, null)
    assert.deepEqual(
      tie.probes.map((p) => p.status),
      ['same', 'same'],
    )
    const attempted = await request('a2m_learn', scaled)
    assert.equal(attempted.isError, true)
    assert.match(attempted.content[0].text, /GENERATE_AMBIGUOUS/)
    await assert.rejects(lstat(join(root, 'tasks', scaled.name)), { code: 'ENOENT' })
    return { approved, task, tie, refused: 'GENERATE_AMBIGUOUS' }
  })
  const config = (await read('tasks/' + evidence.task.config)).mcpServers.any2mcp
  const args = config.args
  assert.deepEqual(
    args.filter((v) => v.startsWith('--allow-')),
    ['--allow-units'],
  )
  assert.deepEqual(
    args.filter((_, i) => args[i - 1] === '--only'),
    ['units_inch_to_cm'],
  )
  const observations = await using(config, async ({ client, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [width.name],
    )
    const rows = []
    for (const { input, output } of trials) {
      const actual = await call(width.name, input)
      assert.deepEqual(actual, output)
      rows.push({ input, expected: output, actual })
    }
    return rows
  })
  const report = { width, scaled, probes, ...evidence, observations }
  await save('measure.json', report)
  return {
    candidates: evidence.approved,
    selected: evidence.task.selected[0].name,
    calls: evidence.task.search.calls,
    trials: observations.length,
    explanations: evidence.tie.candidates,
    recommendation: evidence.tie.recommended,
    refused: evidence.refused,
  }
}
