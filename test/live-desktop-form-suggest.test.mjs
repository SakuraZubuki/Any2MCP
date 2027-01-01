import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { formPlanner } from '../dist/live/desktop-form-suggest.js'

const goal = '将色相、饱和度、明度三个数转换成十六进制颜色代码'
function item(id, kind, label, details = {}) {
  const groups = details.groups ?? []
  return {
    name: 'private_tool_' + id,
    title: [...groups, label].join(' › '),
    control: {
      kind,
      label,
      groups,
      ...details,
      identifier: 'private_id',
      path: [891, 642],
      value: 'private_contents',
      selected: 'private_selection',
      disabled: false,
    },
  }
}
const hue = item(1, 'range', 'Hue:', { min: 0, max: 360 })
const saturation = item(2, 'range', 'Saturation:', { min: 0, max: 100 })
const value = item(3, 'range', 'Value:', { min: 0, max: 100 })
const result = item(4, 'text', 'Color Name:')
const source = item(5, 'multiline', 'Notes')
const button = item(6, 'press', 'Compute')
const one = {
  fit: 'supported',
  output: 'o1',
  input1: 'i1',
  input2: 'none',
  input3: 'none',
  button: 'none',
}

async function fixture(t, replies) {
  const calls = []
  const server = createServer(async (req, res) => {
    const body = await json(req)
    const reply = replies[calls.length]
    calls.push(body)
    const { inputs, outputs, buttons } = JSON.parse(body.messages.at(-1).content)
    const byCode = new Map(
      [...inputs, ...outputs, ...buttons].map(({ id }) => [id.match(/\(([iob]\d+)\)$/)?.[1], id]),
    )
    const content =
      typeof reply === 'string'
        ? reply
        : JSON.stringify(reply, (_, v) => (typeof v === 'string' ? (byCode.get(v) ?? v) : v))
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const endpoint = 'http://127.0.0.1:' + server.address().port
  return { calls, planner: (task = goal) => formPlanner(task, endpoint, 'test-alias') }
}

test('form planning requires an explicit goal, local model and exact loopback origin', () => {
  const endpoint = 'http://127.0.0.1:12345'
  for (const url of [undefined, endpoint + '/v1', 'https://localhost:12345'])
    assert.throws(() => formPlanner(goal, url, 'test'), /LIVE_AGENT_ENDPOINT/)
  assert.throws(() => formPlanner(goal, endpoint), /LIVE_AGENT_OPTIONS/)
  assert.throws(() => formPlanner(' ', endpoint, 'test'), /LIVE_AGENT_OPTIONS/)
})

test('a three-input proposal preserves semantic order and sends only transient IDs and labels with domains', async (t) => {
  const { calls, planner } = await fixture(t, [
    { ...one, input1: 'i3', input2: 'i4', input3: 'i1', output: 'o2' },
  ])
  const red = item(7, 'range', 'Red:', { min: 0, max: 255 })
  const proposal = await planner()(
    [value, red, hue, saturation],
    [hue, result, value, saturation, red],
    [],
  )
  assert.deepEqual(proposal, { inputs: [hue, saturation, value], output: result })
  assert.equal(calls.length, 1)
  const request = calls[0]
  const data = JSON.parse(request.messages.at(-1).content)
  assert.equal(data.goal, goal)
  assert.deepEqual(data.inputs[2], {
    id: 'range Hue: (i3)',
    kind: 'range',
    label: 'Hue:',
    min: 0,
    max: 360,
  })
  assert.deepEqual(data.outputs[1], {
    id: 'text Color Name: (o2)',
    kind: 'text',
    label: 'Color Name:',
  })
  assert.doesNotMatch(JSON.stringify(request), /private_|identifier|disabled|selected|\[891,642\]/)
  const { strict, schema } = request.response_format.json_schema
  assert.ok(strict && !schema.additionalProperties)
  assert.deepEqual(schema.required, Object.keys(one))
  assert.deepEqual(schema.properties.output.enum, ['stop', ...data.outputs.map((c) => c.id)])
  assert.deepEqual(schema.properties.button.enum, ['none'])
})

test('one or two inputs can feed a distinct read-only field, with at most one final button', async (t) => {
  const { planner, calls } = await fixture(t, [one, { ...one, input2: 'i2', button: 'b1' }])
  const share = item(7, 'range', 'Share', { min: 0, max: 1 })
  const other = item(8, 'multiline', 'Notes', { groups: ['Appendix'] })
  assert.deepEqual(await planner('估算正文占比')([source], [share], []), {
    inputs: [source],
    output: share,
  })
  assert.deepEqual(calls[0].response_format.json_schema.schema.properties.input2.enum, ['none'])
  assert.deepEqual(await planner('用正文和附录算出占比')([source, other], [share], [button]), {
    inputs: [source, other],
    output: share,
    button,
  })
  assert.equal(JSON.parse(calls[1].messages.at(-1).content).inputs[1].label, 'Appendix › Notes')
})

test('cross-pool substitutions, repeated fields, gaps and malformed replies are never retried', async (t) => {
  const invalid = [
    { ...one, input1: 'stop', output: 'stop' },
    { ...one, fit: 'unsupported' },
    { ...one, input1: 'o1' },
    { ...one, input2: 'i1' },
    { ...one, input3: 'i3' },
    { ...one, output: 'o2' }, // Same underlying field as i1
    { ...one, output: 'i3' },
    { ...one, button: 'b2' },
    { ...one, button: button.name },
    { ...one, input4: 'i1' },
    { ...one, output: undefined },
    '{"input1":"i1","input2":"none","input3":"none","output":"o2","output":"o1","button":"none"}',
  ]
  const { planner, calls } = await fixture(t, invalid)
  for (const _ of invalid)
    assert.equal(
      await planner()([source, value, hue], [result, structuredClone(source)], [button]),
      null,
    )
  assert.equal(calls.length, invalid.length)
})

test('form suggestions omit navigation, external commands and sensitive labels', async (t) => {
  const { planner, calls } = await fixture(t, [{ ...one, button: 'b1' }])
  const save = item(9, 'press', 'Save')
  const menu = item(10, 'press', 'Menu')
  const account = item(11, 'text', 'Account')
  assert.deepEqual(await planner()([account, source], [result, account], [menu, save, button]), {
    inputs: [source],
    output: result,
    button,
  })
  assert.doesNotMatch(JSON.stringify(calls), /Menu|Account|Save/)
})

test('ambiguous or infeasible candidate sets are refused before contacting the model', async (t) => {
  const { planner, calls } = await fixture(t, [])
  for (const [inputs, outputs, buttons] of [
    [[], [source]],
    [[source], []],
    [[source], [source]],
    [[source, source], [result]],
    [[source], [result, result]],
    [[source], [result], [button, button]],
    [[source], [{ ...result, name: source.name }]],
    [[source], [item(7, 'text', 'ＮＯＴＥＳ')]],
    [[button], [source]],
    [[source], [button]],
    [[source], [result], [item(7, 'menu', 'Compute')]],
    [[item(8, 'range', 'Fraction', { min: 0.5, max: 6 })], [result]],
  ])
    assert.equal(await planner()(inputs, outputs, buttons ?? []), null)
  assert.equal(calls.length, 0)
})
