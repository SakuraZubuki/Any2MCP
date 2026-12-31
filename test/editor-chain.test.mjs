import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { editorChainDemo } from '../examples/editor-chain/demo.mjs'
import { commands } from '../dist/editor/bridge.js'
import { bridgeDigest, chainBridgeDigest } from '../dist/editor/host.js'
import { evaluateSequence } from '../dist/editor/search.js'
import {
  checkedSelection,
  checkedSequence,
  describeEditor,
  editorContract,
  learnEditor,
  runEditor,
} from '../dist/editor/index.js'

const available = commands.map(() => true)
const digest = (s) => createHash('sha256').update(s).digest('hex')
const index = commands.indexOf('editor.action.transformToUppercase')
const second = commands.indexOf('editor.action.removeDuplicateLines')
const id = index * commands.length + second
const witnessDigest = '1'.repeat(64)
const evidence = {
  available,
  index,
  second,
  witnessDigest,
  rounds: [[]],
  chainRounds: [[id, id + 1], [id]],
  result: 'HELD',
}
const declaration = {
  provider: 'editor',
  operation: 'distinct_upper',
  version: '1.0.0',
  programDigest: '0'.repeat(64),
  bridgeDigest: chainBridgeDigest,
  training: 2,
  heldOut: 1,
  inputs: [{ name: 'text', min: 1, max: 4096 }],
  outputs: [{ name: 'text', min: 0, max: 4096 }],
  ...checkedSequence(evidence, 2, 'HELD'),
}

test('legacy single step script stays byte-identical; pair contracts bind both actions and restrict arguments', async () => {
  assert.equal(bridgeDigest, 'af1a7cc76ad95c8e227d88f75cb9c5cc44fe788219cba0a8a3b18a6478776066')
  assert.notEqual(chainBridgeDigest, bridgeDigest)
  const c = editorContract.parse(declaration)
  assert.equal(c.candidates, 132)
  assert.match(describeEditor(c), /transformToUppercase then editor.action.removeDuplicateLines/)
  for (const patch of [
    { chain: { second: 'unknown.action', witnessDigest } },
    { chain: { ...c.chain, witnessDigest: 'invalid' } },
    { chain: { ...c.chain, third: c.command } },
    { candidates: 11 },
    { chain: undefined },
    { available: available.map((ok, i) => i !== second), candidates: 110 },
  ])
    assert.throws(() => editorContract.parse({ ...c, ...patch }))
  for (const options of [
    2,
    null,
    { maxSteps: '2' },
    { maxSteps: 3 },
    { maxSteps: 0 },
    { maxSteps: 2, command: 'unexpected' },
  ])
    await assert.rejects(learnEditor('example', [], options), /EDITOR_STEPS/)
  await assert.rejects(runEditor(c, { text: 'new', second: c.command }), /EDITOR_INPUT/)
  await assert.rejects(runEditor({ ...c, bridgeDigest }, { text: 'new' }), /EDITOR_CHANGED/)
})

test('pair evidence requires exhausted single steps, monotone survivors and an exact independent holdout', () => {
  assert.throws(() => checkedSequence(evidence, 2, 'MISMATCH'), /EDITOR_HOLDOUT_FAILED/)
  for (const patch of [
    { rounds: [[index]] },
    { rounds: [[], []] },
    { chainRounds: [[id]] },
    { chainRounds: [[id + 1], [id]] },
    { chainRounds: [[id, id], [id]] },
    { chainRounds: [[id + 1, id], [id]] },
    { second: second + 1 },
    {
      chainRounds: [
        [id, id + 1],
        [id, id + 1],
      ],
    },
    { available: available.map((ok, i) => i !== index) },
  ])
    assert.throws(
      () => checkedSequence({ ...evidence, ...patch }, 2, 'HELD'),
      /EDITOR_RESPONSE|EDITOR_AMBIGUOUS/,
    )
})

// Exercise the exact search function serialized into the extension in isolation.
// The opt-in integration test below uses only real VS Code observations.
const active = available.map((_, i) => i === index || i === second)
const apply = async (id, s) =>
  id === index ? s.toUpperCase() : [...new Set(s.split('\n'))].join('\n')
const training = [
  { input: 'a\nA\nb', output: 'A\nB' },
  { input: 'z\nZ', output: 'Z' },
]
const task = { mode: 'learn', training, holdout: 'one\ntwo\nONE' }
test('training chooses shortest paths and never reads the holdout to resolve a tie', async () => {
  const observed = await evaluateSequence(apply, active, task, digest)
  const c = checkedSequence(observed, 2, 'ONE\nTWO')
  assert.equal(c.candidates, 6)
  assert.equal(c.command, commands[index])
  assert.equal(c.chain.second, commands[second])
  const simple = await evaluateSequence(
    apply,
    active,
    {
      ...task,
      training: [
        { input: 'a', output: 'A' },
        { input: 'z', output: 'Z' },
      ],
    },
    digest,
  )
  assert.equal(checkedSelection(simple, 2, 'ONE\nTWO\nONE').candidates, 2)
  assert.ok(!('second' in simple))
  const seen = []
  const tie = await evaluateSequence(
    async (id, input) => {
      seen.push(input)
      return apply(id, input)
    },
    active,
    {
      ...task,
      training: [
        { input: 'a\na\nb', output: 'A\nB' },
        { input: 'z\nz', output: 'Z' },
      ],
    },
    digest,
  )
  assert.deepEqual(tie, { error: 'EDITOR_AMBIGUOUS' })
  assert.ok(!seen.includes(task.holdout))
  assert.deepEqual(
    await evaluateSequence(
      apply,
      active,
      { ...task, training: [{ input: 'a', output: 'xyz' }] },
      digest,
    ),
    { error: 'EDITOR_NO_MATCH' },
  )
})

test('replay verifies action availability and both probe stages before the requested transformation', async () => {
  const selected = await evaluateSequence(apply, active, task, digest)
  const request = {
    mode: 'run',
    index,
    second,
    available: active,
    input: 'two\nTWO',
    witnessDigest: selected.witnessDigest,
  }
  const valid = await evaluateSequence(apply, active, request, digest)
  assert.equal(valid.result, 'TWO')
  const observed = []
  const drift = await evaluateSequence(
    async (i, s) => {
      observed.push(s)
      const out = await apply(i, s)
      // A changed middle string whose duplicate is removed by the second action.
      return i === index ? out + '\n' + out.split('\n')[0] : out
    },
    active,
    request,
    digest,
  )
  assert.deepEqual(drift, { error: 'EDITOR_WITNESS_CHANGED' })
  assert.ok(!observed.includes(request.input))
  assert.deepEqual(await evaluateSequence(apply, available, request, digest), {
    error: 'EDITOR_CHANGED',
  })
  for (const value of ['', 'a'.repeat(4097), '\r', '\0', '\ud800'])
    await assert.rejects(
      evaluateSequence(async () => value, active, request, digest),
      /EDITOR_INTERMEDIATE/,
    )
})

test('the bounded evaluation cache stops a broad unresolved search before holdout', async () => {
  const call = async (i, s) => {
    if (s.startsWith('input')) return 'middle' + i + '-' + s
    return 'target' + s.slice(-1)
  }
  const wide = Array.from({ length: 7 }, (_, i) => ({ input: 'input' + i, output: 'target' + i }))
  await assert.rejects(
    evaluateSequence(call, available, { ...task, training: wide }, digest),
    /EDITOR_SEARCH_LIMIT/,
  )
})

test(
  'real isolated VS Code learns two ordered operations and stdio MCP transforms unseen text',
  { skip: process.env.ANY2MCP_EDITOR_CHAIN_TEST !== '1' },
  async (t) => {
    const report = await editorChainDemo()
    t.diagnostic(JSON.stringify(report))
    assert.equal(report.training, 2)
    assert.equal(report.heldOut, 1)
    assert.equal(report.result.text, 'DELIVERY_ZONE')
  },
)
