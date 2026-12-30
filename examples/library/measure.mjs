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
    // Two explicitly labelled synthetic scenarios. Nothing about the observed
    // scalar ratio decides which of these business meanings is intended.
    assert.equal(tie.unitQuestions[0].step, 1)
    const resolved = []
    for (const [name, from, to] of [
      ['mass_in_grams', 'kg', 'gram'],
      ['volume_in_ml', 'liter', 'milliliter'],
    ]) {
      assert.ok(tie.unitQuestions[0].choices.some((c) => c.from === from && c.to === to))
      const conversions = [{ step: 1, from, to }]
      const answer = await call('a2m_learn', { ...scaled, name, conversions, maxCalls: 2 })
      assert.equal(answer.search.poolSize, approved)
      assert.equal(answer.search.calls, 2)
      assert.equal(answer.verification.passed, 3)
      assert.equal(answer.selected.length, 1)
      const proof = answer.confirmedConversions[0]
      assert.equal(proof.from, from)
      assert.equal(proof.to, to)
      assert.equal(proof.fingerprint, answer.selected[0].fingerprint)
      resolved.push({ name, proof, pin: answer.pin, config: answer.config })
    }
    assert.notEqual(resolved[0].pin, resolved[1].pin)
    return { approved, task, tie, resolved, refused: 'GENERATE_AMBIGUOUS' }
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
  const confirmed = []
  for (const scenario of evidence.resolved) {
    const service = (await read('tasks/' + scenario.config)).mcpServers.any2mcp
    assert.deepEqual(
      service.args.filter((_, i) => service.args[i - 1] === '--only'),
      [scenario.proof.tool],
    )
    const actual = await using(service, async ({ call }) => call(scenario.name, { x: '0.375' }))
    assert.deepEqual(actual, { y: '375' })
    confirmed.push({ ...scenario, input: '0.375', output: actual.y })
  }
  const report = { width, scaled, probes, ...evidence, observations, confirmed }
  await save('measure.json', report)
  return {
    candidates: evidence.approved,
    selected: evidence.task.selected[0].name,
    calls: evidence.task.search.calls,
    trials: observations.length,
    explanations: evidence.tie.candidates,
    confirmed,
    recommendation: evidence.tie.recommended,
    refused: evidence.refused,
  }
}
