import test from 'node:test'
import assert from 'node:assert/strict'
import { inputDomain } from '../dist/generate/domains.js'
import { compareShortest, infer } from '../dist/generate/infer.js'

// The client double deliberately has a permissive string schema. The local
// provider, not input names or third-party metadata, sets stricter limits.
function fixture(entries) {
  const tools = entries.map(([name, provider]) => ({
    name,
    contract: { provider },
    evidence: { fingerprint: name },
  }))
  const field = { type: 'string', minLength: 1, maxLength: 32 }
  const schema = { type: 'object', properties: { value: field }, required: ['value'] }
  const listing = tools.map(({ name, contract }) => ({
    name,
    annotations: { readOnlyHint: true, destructiveHint: false },
    _meta: {
      'any2mcp.dev/fingerprint': name,
      'any2mcp.dev/provider': contract.provider,
    },
    inputSchema: schema,
    outputSchema: schema,
  }))
  const calls = []
  const client = {
    listTools: async () => ({ tools: structuredClone(listing) }),
    async callTool({ name, arguments: { value } }) {
      calls.push([name, value])
      const output = entries.find(([key]) => name === key)[2](value)
      return output === null ? { isError: true } : { structuredContent: { value: output } }
    },
  }
  const task = {
    version: 1,
    name: 'demo',
    sources: tools.map(({ name }) => ({ name, kind: 'catalog' })),
    maxSteps: 1,
    maxCalls: 2,
    training: [],
  }
  return { tools, client, task, calls }
}
const pair = (raw, result) => ({ input: { raw }, output: { result } })

test('only exact executor limits reject a field before dispatch', () => {
  for (const [contract, valid, invalid] of [
    [
      { provider: 'units' },
      ['0.000001', '999999999.999999'],
      ['0', '0.0000001', '1e3', '1000000000'],
    ],
    [
      { provider: 'wasm' },
      ['-2147483648', '0', '2147483647'],
      ['-2147483649', '2147483648', '3.5'],
    ],
    [{ provider: 'widget' }, ['普通文本', '1.2e-3'], [' X', 'X\n', 'a'.repeat(257)]],
    [
      { provider: 'rpc', inputs: [{ name: 'value', min: 1, max: 20, choices: ['汉字', 'X-1'] }] },
      ['汉字', 'X-1'],
      ['X-2', 'X/1', 'X..1'],
    ],
  ]) {
    const accepts = inputDomain(contract)
    for (const v of valid) assert.equal(accepts('value', v), true)
    for (const v of invalid) assert.equal(accepts('value', v), false)
  }
  assert.equal(inputDomain({ provider: 'peer', description: 'positive decimal only' }), undefined)
})

test('a late invalid training value prunes the whole binding before sending the first sample', async () => {
  const f = fixture([
    ['convert', 'units', () => null],
    ['label', 'peer', (s) => 'L' + s],
  ])
  f.task.training = [pair('2', 'L2'), pair('A5', 'LA5')]
  const { stats, workflow } = await infer(f.client, f.task, f.tools)
  assert.deepEqual(f.calls, [
    ['label', '2'],
    ['label', 'A5'],
  ])
  assert.equal(stats.poolSize, 2)
  assert.equal(stats.prunedByInput, 1)
  assert.equal(stats.calls, 2)
  assert.equal(workflow.steps[0].tool, 'label')
  assert.doesNotMatch(JSON.stringify(stats), /A5|LA5/)
})

test('valid numerical handoffs still select converters and count against the same budget', async () => {
  const f = fixture([
    ['convert', 'units', (s) => String(Number(s) * 1000)],
    ['table', 'dataset', (s) => s.slice(1)],
  ])
  f.task.training = [
    { ...pair('X2', '2000'), via: ['2'] },
    { ...pair('X3', '3000'), via: ['3'] },
  ]
  f.task.maxSteps = 2
  f.task.maxCalls = 4
  const { stats, workflow } = await infer(f.client, f.task, f.tools)
  assert.equal(stats.calls, 4)
  assert.equal(stats.prunedByInput, 1)
  assert.deepEqual(
    workflow.steps.map((s) => s.tool),
    ['table', 'convert'],
  )
  assert.deepEqual(f.calls.slice(2), [
    ['convert', '2'],
    ['convert', '3'],
  ])
  await assert.rejects(infer(f.client, { ...f.task, maxCalls: 3 }, f.tools), /GENERATE_CALL_LIMIT/)
})

test('overlapping numeric rules stay ambiguous and invalid probes do not decide between them', async () => {
  const scale = (s) => String(Number(s) * 10)
  const f = fixture([
    ['scale', 'units', scale],
    ['compute', 'wasm', scale],
  ])
  f.task.training = [pair('2', '20'), pair('3', '30')]
  f.task.maxCalls = 6
  await assert.rejects(infer(f.client, f.task, f.tools), /GENERATE_AMBIGUOUS/)
  f.calls.length = 0
  const { predictions, candidates, stats } = await compareShortest(f.client, f.task, f.tools, [
    { raw: '-1' },
    { raw: '5' },
  ])
  assert.equal(candidates, 2)
  assert.deepEqual(predictions, [null, [{ result: '50' }, { result: '50' }]])
  assert.equal(stats.prunedByInput, 1)
  assert.equal(stats.probeCalls, 2)
  assert.ok(f.calls.every(([, v]) => v !== '-1'))
})
