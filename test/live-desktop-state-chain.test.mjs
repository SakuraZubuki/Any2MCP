import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { chainDesktop } from '../dist/live/desktop-chain.js'
import { bindState } from '../dist/live/desktop-state-chain.js'
import { stateStamp, stateView, documentView } from '../dist/live/desktop-state.js'

const select = 'desktop_select_time'
const speed = 'desktop_set_bpm'
const bold = 'desktop_set_bold'
const write = 'desktop_set_document'
const schema = {
  [select]: z.enum(['4/4 Time', '6/8 Time']),
  [speed]: z.int().min(88).max(112),
  [bold]: z.boolean(),
  [write]: z.string().max(512),
}

function app(view) {
  const window = { view, calls: [] }
  const read = {
    name: 'desktop_read',
    description: 'Observe',
    mutates: false,
    inputSchema: {},
    async run() {
      const observed = structuredClone(window.view)
      window.onRead?.(observed)
      return observed
    },
  }
  const actions = view.controls.map(({ tool }, i) => ({
    name: tool,
    description: 'Adjust ' + tool,
    mutates: true,
    inputSchema: { value: schema[tool] },
    async run(input) {
      window.calls.push([tool, input])
      const { value } = input
      if (tool === write) view.title = '* Draft'
      view.controls[i].value = tool === speed ? String(value) + (view.text ? '' : '.0') : value
      if (view.text) view.text = view.controls.map((c) => c.value).join('\n')
      const response = { ...structuredClone(view), applied: true }
      window.onWrite?.(response)
      return response
    },
  }))
  return Object.assign(window, { identity: {}, tools: [read, ...actions], close: async () => {} })
}

function setup(setting) {
  const first = app({
    title: 'Source',
    text: setting ? '' : '4/4 Time\n100',
    controls: [
      setting
        ? { kind: 'check', label: 'Bold', tool: bold, value: false }
        : { kind: 'choice', label: 'Time', tool: select, value: '4/4 Time' },
      { kind: 'range', label: 'BPM', tool: speed, value: setting ? '100.0' : '100' },
    ],
  })
  const second = app({
    title: 'Draft',
    text: '',
    controls: [{ kind: 'multiline', label: 'Document', tool: write, value: '' }],
  })
  // Reverse the field order relative to the observed controls.
  const fields = setting
    ? [{ tool: setting, parameter: 'setting' }]
    : [
        { tool: speed, parameter: 'tempo' },
        { tool: select, parameter: 'meter' },
      ]
  const plan = {
    start: stateStamp(stateView.parse(first.view)),
    blank: stateStamp(documentView.parse(second.view)),
    fields,
    ...(setting && { read: setting }),
  }
  return { first, second, plan, bind: () => bindState(first, second, plan, write) }
}

const sample = { meter: '6/8 Time', tempo: 104 }
const expected = '6/8 Time\n104'

test('state chains recheck both windows, export UTF-8 and bind every setting on reconnect', async () => {
  const plan = {
    name: 'desktop_chain_meter',
    mode: 'state',
    first: speed,
    second: write,
    state: setup().plan,
  }
  const pairs = []
  const app = await chainDesktop(plan, async () => {
    const pair = setup()
    pairs.push(pair)
    if (pairs.length === 3) pair.first.tools[1].description = 'Changed choice'
    return pair
  })
  const [read, apply] = app.tools
  assert.equal((await read.run({})).text, '')
  for (const input of [sample, { ...sample, tempo: 100 }]) {
    const value = input.meter + '\n' + input.tempo
    const { applied, ...result } = await apply.run(input)
    assert.equal(applied, true)
    assert.equal(result.text, value)
    assert.equal(result.handoffSha256, result.document.sha256)
    assert.deepEqual(await read.run({}), result)
    assert.deepEqual(app.exports[0].read(), Buffer.from(value))
  }
  await assert.rejects(apply.run(sample), /CHAIN_SCOPE/)
  assert.deepEqual(pairs[2].first.calls, [])
  assert.throws(() => app.exports[0].read(), /CHAIN_MISSING/)
  await app.close()

  const pair = setup()
  pair.second.onWrite = () => {
    pair.first.view.title = 'Drift after handoff'
  }
  const changed = await chainDesktop(plan, async () => pair)
  await assert.rejects(changed.tools[1].run(sample), /CHAIN_READBACK/)
  assert.throws(() => changed.exports[0].read(), /CHAIN_MISSING/)
  await changed.close()
})

test('state chain respects parameter types and observed order, then copies only independent readback', async () => {
  const { first, second, plan, bind } = setup()
  const b = bind()
  assert.deepEqual(b.first.tool.inputSchema, { tempo: schema[speed], meter: schema[select] })
  assert.deepEqual(
    b.first.contract.map((c) => c.description),
    ['Adjust ' + speed, 'Adjust ' + select],
  )
  await b.first.blank()
  await b.second.blank()
  assert.throws(() => b.first.file.read(), /CHAIN_MISSING/)
  for (const input of [
    { ...sample, tempo: '104' },
    { ...sample, tempo: 113 },
    { ...sample, meter: '2/4 Time' },
    { ...sample, extra: 1 },
    { tempo: 100 },
  ])
    await assert.rejects(b.first.run(input), /CHAIN_INPUT/)
  assert.deepEqual(first.calls, [])
  const states = [plan.start]
  first.onWrite = () => states.push(stateStamp(stateView.parse(first.view)))
  const source = await b.first.run(sample)
  assert.equal(source.text, expected)
  assert.deepEqual(first.calls, [
    [speed, { value: 104 }],
    [select, { value: sample.meter }],
  ])
  assert.deepEqual(source.output.states, [...states, states.at(-1)])
  assert.equal(source.stamp, states.at(-1))
  await assert.rejects(b.second.run({ value: 'other' }), /CHAIN_HANDOFF/)
  assert.deepEqual(second.calls, [])
  const result = await b.second.run({ value: source.text })
  assert.deepEqual(second.calls, [[write, { value: expected }]])
  assert.equal(result.text, expected)
  assert.deepEqual(result.output.states, [plan.blank, stateStamp(documentView.parse(second.view))])
  for (const binding of [b.first, b.second]) {
    assert.equal((await binding.verify()).text, expected)
    binding.file.read().fill(0)
    assert.deepEqual(binding.file.read(), Buffer.from(expected))
  }
})

test('state chain skips unchanged steps and preserves settings rendering without other fields', async () => {
  const { first, bind, plan } = setup()
  const same = await bind().first.run({ meter: '4/4 Time', tempo: 100 })
  assert.deepEqual(same.output.states, [plan.start, plan.start])
  assert.deepEqual(first.calls, [])
  await bind().first.run({ ...sample, tempo: 100 })
  assert.deepEqual(first.calls, [[select, { value: sample.meter }]])
  for (const [tool, setting, expected] of [
    [speed, 103, '103.0'],
    [bold, true, 'true'],
    [bold, false, 'false'],
  ]) {
    const { bind, second } = setup(tool)
    const b = bind()
    const observed = await b.first.run({ setting })
    assert.equal(observed.text, expected)
    assert.equal((await b.second.run({ value: observed.text })).text, expected)
    assert.deepEqual(second.calls, [[write, { value: expected }]])
  }
})

test('state chain rejects scope expansion, missing coverage and unreviewed windows', async () => {
  for (const change of [
    ({ plan }) => plan.fields.push(plan.fields[0]),
    ({ plan }) => (plan.fields[1].parameter = plan.fields[0].parameter),
    ({ plan }) => (plan.read = bold),
    ({ first }) => first.tools.push(first.tools[2]),
    ({ first }) => (first.tools[0].mutates = true),
    ({ first }) => (first.tools[1].inputSchema = { value: z.string().optional() }),
    ({ second }) => second.tools.push(second.tools[1]),
  ]) {
    const s = setup()
    change(s)
    assert.throws(s.bind, /CHAIN_SCOPE/)
  }
  for (const change of [
    ({ plan }) => plan.fields.pop(),
    ({ first }) => (first.view.title = 'Different source'),
    ({ second }) => (second.view.controls[0].value = 'Existing text'),
  ]) {
    const s = setup()
    change(s)
    const b = s.bind()
    await assert.rejects(async () => {
      await b.first.blank()
      await b.second.blank()
    }, /CHAIN_READBACK/)
    assert.deepEqual([...s.first.calls, ...s.second.calls], [])
  }
})

test('state chain interrupts on side effects, false acknowledgements or inconsistent reads', async () => {
  for (const change of [
    (reply) => (reply.applied = false),
    (reply) => (reply.controls[1].value = '101.0'),
    (reply) => (reply.controls[0].value = true),
    (_, view) => (view.title = 'Different'),
    (_, view) => (view.controls[0].value = true),
  ]) {
    const { first, second, bind } = setup(speed)
    first.onWrite = (reply) => change(reply, first.view)
    const b = bind()
    await assert.rejects(b.first.run({ setting: 103 }), /CHAIN_READBACK/)
    assert.throws(() => b.first.file.read(), /CHAIN_MISSING/)
    assert.deepEqual(second.calls, [])
  }
  const { first, bind } = setup()
  first.onWrite = () => (first.onRead = (v) => v.controls.reverse())
  await assert.rejects(bind().first.run(sample), /CHAIN_READBACK/)
  assert.equal(first.calls.length, 1)
})

test('state chain requires a fresh blank document and invalidates stale exports on verification', async () => {
  for (const change of [
    ({ first }) => (first.view.title = 'Changed'),
    ({ second }) => (second.view.controls[0].value = 'Already filled'),
    ({ second }) => (second.onWrite = (reply) => (reply.applied = false)),
    ({ second }) => (second.onWrite = (reply) => (reply.controls[0].label = 'Other')),
    ({ second }) => (second.onWrite = () => (second.view.controls[0].value = 'Wrong')),
    ({ second }) => (second.onWrite = () => (second.view.title = 'Different title')),
  ]) {
    const s = setup()
    const b = s.bind()
    await b.first.run(sample)
    change(s)
    await assert.rejects(b.second.run({ value: expected }), /CHAIN_READBACK/)
    assert.throws(() => b.second.file.read(), /CHAIN_MISSING/)
    if (!s.second.onWrite) assert.deepEqual(s.second.calls, [])
  }
  const s = setup()
  const b = s.bind()
  await b.first.run(sample)
  await b.second.run({ value: expected })
  for (const key of ['first', 'second']) {
    s[key].view.title = 'Changed'
    await assert.rejects(b[key].verify(), /CHAIN_READBACK/)
    assert.throws(() => b[key].file.read(), /CHAIN_MISSING/)
  }
})
