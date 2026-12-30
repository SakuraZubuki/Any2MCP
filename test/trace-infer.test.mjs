import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { learned, strings } from '../dist/capability.js'
import { inferTrace } from '../dist/trace/infer.js'
import { planWorkflow } from '../dist/workflows/index.js'

const field = (name, min = 1, max = 64, choices) => ({
  name,
  min,
  max,
  ...(choices ? { choices } : {}),
})
function tool(name, inputs, outputs) {
  return learned({
    name,
    path: '/' + name,
    origin: 'plugin:mcp',
    contract: {
      provider: 'peer',
      name,
      operation: name,
      sourceDigest: 'a'.repeat(64),
      schemaDigest: 'b'.repeat(64),
      server: { name: 'fixture', version: '1' },
      training: 2,
      heldOut: 1,
      inputs,
      outputs,
    },
  })
}
const lookup = tool(
  'lookup',
  [field('sku'), field('region', 1, 8, ['eu', 'us', 'jp'])],
  [field('part')],
)
const merge = tool(
  'merge',
  [
    field('left'),
    field('right'),
    field('market', 2, 4, ['us', 'eu', 'uk']),
    field('style', 1, 12, ['regular', 'compact']),
  ],
  [field('line')],
)
const tools = [lookup, merge]
const schema = (fields) => z.toJSONSchema(strings(fields), { target: 'draft-7' })
const peer = {
  listTools: async () => ({
    tools: tools.map(({ name, contract }) => ({
      name,
      annotations: { readOnlyHint: true, destructiveHint: false },
      inputSchema: schema(contract.inputs),
      outputSchema: schema(contract.outputs),
    })),
  }),
  callTool: async () => assert.fail('inference and planning execute no tool'),
}
function purchase(region, id, first = 'First' + id, second = 'Second' + id) {
  const a = 'Left' + id,
    b = 'Right' + id,
    line = first + ' ' + second
  return {
    input: { a, b, region },
    steps: [
      { tool: 'lookup', input: { sku: a, region }, output: { part: first } },
      { tool: 'lookup', input: { region, sku: b }, output: { part: second } },
      {
        tool: 'merge',
        input: { right: second, left: first, style: 'regular', market: region },
        output: { line },
      },
    ],
    output: { label: line, part: first },
  }
}
const pair = () => [purchase('eu', 1), purchase('us', 2)]
function reject(traces, catalog, code) {
  assert.throws(() => inferTrace(traces, catalog), { message: code })
}

test('repeated operation, fan-out, fan-in, output aliases and constant redaction survive workflow planning', async () => {
  const traces = pair()
  const copy = structuredClone(traces)
  const { workflow, evidence } = inferTrace(traces, tools)
  assert.deepEqual(traces, copy)
  assert.deepEqual(workflow.inputs.region, {
    type: 'string',
    minLength: 2,
    maxLength: 4,
    enum: ['eu', 'us'],
  })
  assert.deepEqual(workflow.steps, [
    { id: 'step1', tool: 'lookup', args: { sku: 'input.a', region: 'input.region' } },
    { id: 'step2', tool: 'lookup', args: { sku: 'input.b', region: 'input.region' } },
    {
      id: 'step3',
      tool: 'merge',
      args: {
        left: 'step1.part',
        right: 'step2.part',
        market: 'input.region',
        style: { constant: 'regular' },
      },
    },
  ])
  assert.deepEqual(workflow.outputs, { label: 'step3.line', part: 'step1.part' })
  assert.equal(evidence.training, 2)
  assert.equal(evidence.steps, 3)
  assert.equal(evidence.bindings.length, 10)
  assert.deepEqual(
    evidence.bindings.find((b) => b.target === 'step3.style'),
    { target: 'step3.style', source: 'constant' },
  )
  assert.doesNotMatch(JSON.stringify(evidence), /First1|Second2|Left1|Right2|regular|"us"|"eu"/)
  const plan = await planWorkflow(peer, workflow)
  assert.deepEqual(plan.steps[2].dependsOn, ['step1', 'step2'])
  assert.deepEqual(plan.steps[2].args.style, { constant: true })
})

test('ties remain explicit until a distinguishing demonstration is recorded', () => {
  const traces = [purchase('us', 1, 'Twin1', 'Twin1'), purchase('eu', 2, 'Twin2', 'Twin2')]
  assert.throws(
    () => inferTrace(traces, tools),
    (error) => {
      assert.equal(error.message, 'TRACE_AMBIGUOUS')
      assert.deepEqual(error.diagnostic, {
        target: 'step3.left',
        candidates: ['step1.part', 'step2.part'],
      })
      assert.doesNotMatch(JSON.stringify(error), /Twin|regular|Left1/)
      return true
    },
  )
  traces.push(purchase('us', 3))
  const { workflow } = inferTrace(traces, tools)
  assert.equal(workflow.steps[2].args.left, 'step1.part')
  assert.equal(workflow.steps[2].args.right, 'step2.part')
  assert.equal(workflow.outputs.part, 'step1.part')
  for (const t of traces) {
    t.steps[2].output.line = t.output.label = t.steps[0].output.part
  }
  assert.throws(
    () => inferTrace(traces, tools),
    (error) => {
      assert.deepEqual(error.diagnostic, {
        target: 'output.label',
        candidates: ['step1.part', 'step3.line'],
      })
      return true
    },
  )
})

test('do not infer per-example rewiring, implicit literals, future references, or input passthrough', () => {
  for (const patch of [
    (t) => {
      t.steps[1].input.sku = t.input.a
    },
    (t) => {
      t.steps[0].input.sku = t.steps[1].output.part
    },
    (t) => {
      t.steps[2].input.style = 'compact'
    },
    (t) => {
      t.output.label = t.input.a
    },
    (t) => {
      t.output.label = t.steps[0].output.part
    },
  ]) {
    const traces = pair()
    patch(traces[0])
    reject(traces, tools, 'TRACE_UNMATCHED')
  }
  for (const style of [field('style'), field('style', 1, 24, ['normal mode', 'simple'])]) {
    const value = style.choices?.[0] ?? 'unapproved'
    const altered = tool(
      'merge',
      [...merge.contract.inputs.slice(0, -1), style],
      merge.contract.outputs,
    )
    const traces = pair()
    for (const t of traces) t.steps[2].input.style = value
    reject(traces, [lookup, altered], 'TRACE_UNMATCHED')
  }
  const traces = pair()
  const extra = tool('lookup', lookup.contract.inputs, [field('part'), field('style')])
  for (const t of traces) {
    t.steps[0].output.style = 'regular'
    t.steps[1].output.style = 'other'
  }
  assert.throws(
    () => inferTrace(traces, [extra, merge]),
    (error) => {
      assert.equal(error.message, 'TRACE_AMBIGUOUS')
      assert.deepEqual(error.diagnostic, {
        target: 'step3.style',
        candidates: ['step1.style', 'constant'],
      })
      return true
    },
  )
  traces.push(purchase('us', 3))
  for (const step of traces[2].steps.slice(0, 2)) step.output.style = 'different'
  assert.deepEqual(inferTrace(traces, [extra, merge]).workflow.steps[2].args.style, {
    constant: 'regular',
  })
})

test('require matching sequence, exact contracts, varying task fields and fully used graph', () => {
  for (const [code, patch] of [
    [
      'TRACE_ARGUMENTS',
      (t) => {
        t.steps[2].input.style = 'other'
      },
    ],
    [
      'TRACE_ARGUMENTS',
      (t) => {
        t.steps[2].input.right = 'x'.repeat(65)
      },
    ],
    [
      'TRACE_ARGUMENTS',
      (t) => {
        delete t.steps[2].input.market
      },
    ],
    [
      'TRACE_RESULT',
      (t) => {
        t.steps[2].output.extra = 'not declared'
      },
    ],
    [
      'TRACE_FIELDS',
      (t) => {
        t.output.extra = 'wrong field'
      },
    ],
    [
      'TRACE_FIELDS',
      (t) => {
        t.steps[0].output.part = '\0'
      },
    ],
    [
      'TRACE_SEQUENCE',
      (t) => {
        t.steps.pop()
      },
    ],
    [
      'TRACE_SEQUENCE',
      (t) => {
        t.steps[0].tool = 'merge'
      },
    ],
    [
      'TRACE_VARY_TRAINING',
      (t) => {
        t.output.part = 'First2'
      },
    ],
  ]) {
    const traces = pair()
    patch(traces[0])
    reject(traces, tools, code)
  }
  const unused = pair()
  for (const t of unused) t.input.extra = t.input.a + 'extra'
  reject(unused, tools, 'TRACE_UNUSED_INPUT')
  const unusedStep = pair()
  for (const t of unusedStep)
    t.output = { first: t.steps[0].output.part, second: t.steps[1].output.part }
  reject(unusedStep, tools, 'TRACE_UNUSED_STEP')
  reject(pair(), [merge], 'TRACE_SCOPE')
  reject(pair(), [merge, lookup, lookup], 'TRACE_SCOPE')
  reject([pair()[0], pair()[0]], tools, 'TRACE_DUPLICATE_INPUT')
  const writer = learned({
    name: 'lookup',
    origin: 'http://127.0.0.1:4601',
    path: '/form',
    contract: {
      provider: 'form',
      form: 'Edit',
      button: 'Save',
      output: 'Done',
      inputs: [field('sku')],
      method: 'post',
      action: '/save',
      match: 'sku',
      labels: ['Item'],
    },
  })
  reject(pair(), [writer, merge], 'TRACE_WRITE_FORBIDDEN')
})

test('bounded demonstrations and repeated chains include exactly eleven examples and eight steps', () => {
  const repeat = tool('repeat', [field('text')], [field('text')])
  const chain = (id, count) => ({
    input: { seed: 'seed' + id },
    steps: Array.from({ length: count }, (_, i) => ({
      tool: 'repeat',
      input: { text: 'seed' + id + 'x'.repeat(i) },
      output: { text: 'seed' + id + 'x'.repeat(i + 1) },
    })),
    output: { result: 'seed' + id + 'x'.repeat(count) },
  })
  const examples = Array.from({ length: 11 }, (_, i) => chain(i, 8))
  const inferred = inferTrace(examples, [repeat])
  assert.equal(inferred.workflow.steps[7].args.text, 'step7.text')
  assert.equal(inferred.workflow.outputs.result, 'step8.text')
  reject([], [repeat], 'TRACE_NEED_EXAMPLES')
  reject([chain(1, 1)], [repeat], 'TRACE_NEED_EXAMPLES')
  reject([chain(1, 0), chain(2, 0)], [repeat], 'TRACE_SEQUENCE')
  reject([chain(1, 9), chain(2, 9)], [repeat], 'TRACE_LIMIT')
  reject([...examples, chain(11, 8)], [repeat], 'TRACE_LIMIT')
})

test('require evidence of a changing handoff and separate colliding task inputs', () => {
  const tied = pair()
  for (const trace of tied) {
    trace.input.b = trace.input.a
    trace.steps[1].input.sku = trace.input.a
  }
  assert.throws(
    () => inferTrace(tied, tools),
    (error) => {
      assert.equal(error.message, 'TRACE_AMBIGUOUS')
      assert.deepEqual(error.diagnostic, {
        target: 'step1.sku',
        candidates: ['input.a', 'input.b'],
      })
      return true
    },
  )
  tied.push(purchase('eu', 3))
  assert.equal(inferTrace(tied, tools).workflow.steps[1].args.sku, 'input.b')
  const constant = [purchase('us', 1, 'Alpha', 'same'), purchase('eu', 2, 'Beta', 'same')]
  reject(constant, tools, 'TRACE_VARY_TRAINING')
  constant.push(purchase('eu', 3, 'Gamma', 'new'))
  assert.equal(inferTrace(constant, tools).workflow.steps[2].args.right, 'step2.part')
})
