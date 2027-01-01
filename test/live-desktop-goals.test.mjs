import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { inferFields } from '../dist/live/desktop-field-groups.js'
import { goalPlanner } from '../dist/live/desktop-goals.js'

function item(id, kind, label, groups = []) {
  return {
    name: 'private_tool_' + id,
    title: [...groups, label].join(' › '),
    control: {
      kind,
      label,
      groups,
      ...(kind === 'range' && { min: 5, max: 400 }),
      identifier: 'private_id',
      path: [236, 342],
      value: 'private_contents',
      disabled: false,
    },
  }
}
const document = item(1, 'multiline', 'Draft')
const size = item(2, 'range', 'Font Size')
const all = item(3, 'menu', 'Select All', ['Edit'])
const upper = item(4, 'menu', 'Upper Case', ['Edit', 'Case'])
const lower = item(5, 'menu', 'Lower Case', ['Edit', 'Case'])
const zoom = item(6, 'menu', 'Zoom In', ['View'])
const shrink = item(7, 'press', 'Shrink')
const result = item(8, 'text', 'Caption')
const keypad = [
  { name: 'desktop_add', label: 'Add left and right', tools: ['private_1'] },
  { name: 'desktop_multiply', label: 'Multiply left by right', tools: ['private_2'] },
]
const route = (route) => ({ route })
const command = (field, command, helper = 'none') => ({ field, helper, command })

// Exercise the real constrained request boundary with a loopback stub only.
async function fixture(t, replies) {
  const calls = []
  const server = createServer(async (req, res) => {
    const body = await json(req)
    const data = JSON.parse(body.messages.at(-1).content)
    const reply = replies[calls.length]
    calls.push({ body, data, schema: body.response_format.json_schema.schema })
    const answer = typeof reply === 'function' ? reply(data) : reply
    const content = typeof answer === 'string' ? answer : JSON.stringify(answer)
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const endpoint = 'http://127.0.0.1:' + server.address().port
  return { calls, planner: (...goals) => goalPlanner(goals, endpoint, 'test-model') }
}

test('goals must be distinct, finite, explicit and use only a loopback model', () => {
  const origin = 'http://127.0.0.1:3456'
  for (const invalid of [
    [],
    ['one', 'two', 'three', 'four', 'five'],
    ['one', ''],
    ['one', ' '],
    ['Ａ  B', ' a b '],
    ['a', 'a'],
    ['ok', '\u202e'],
    ['x'.repeat(8193)],
  ])
    assert.throws(() => goalPlanner(invalid, origin, 'local'), /LIVE_AGENT_OPTIONS/)
  assert.throws(() => goalPlanner(['one'], origin), /LIVE_AGENT_OPTIONS/)
  for (const endpoint of [undefined, 'http://localhost:3456', origin + '/v1', origin + '?x'])
    assert.throws(() => goalPlanner(['one'], endpoint, 'local'), /LIVE_AGENT_ENDPOINT/)
})

test('menus are deduplicated in goal order, each calibration sees only its own branch', async (t) => {
  const goals = ['增大字号', '全文转大写', '缩小字号', '全文转小写']
  const { planner, calls } = await fixture(t, [
    route('m2'),
    route('m1'),
    route('visible'),
    route('m1'),
    command('f2', 'a1'),
    command('f1', 'a2', 'a1'),
    command('f2', 'a1'),
    command('f1', 'a3', 'a1'),
  ])
  const p = planner(...goals)
  const inputs = [document, size]
  const items = [all, zoom, upper, lower, item(9, 'menu', 'Other', ['Unrelated'])]
  assert.equal(await p.plans(inputs, inputs, [shrink], items), null)
  assert.deepEqual(await p.menus(['Edit', 'View'], inputs, inputs, [shrink]), ['View', 'Edit'])
  assert.deepEqual(await p.plans(inputs, inputs, [shrink], items), [
    { kind: 'effect', controls: [size, zoom] },
    { kind: 'effect', controls: [document, all, upper] },
    { kind: 'effect', controls: [size, shrink] },
    { kind: 'effect', controls: [document, all, lower] },
  ])
  assert.deepEqual(
    calls.map((c) => c.data.goal),
    [...goals, ...goals],
  )
  const edit = [all.title, upper.title, lower.title]
  assert.deepEqual(
    calls.slice(4).map((c) => c.data.commands.map((a) => a.label)),
    [[zoom.title], edit, [shrink.title], edit],
  )
  assert.deepEqual(calls[0].schema.required, ['route'])
  assert.deepEqual(calls[0].data.inputs[1], {
    id: 'i2',
    kind: 'range',
    label: 'Font Size',
    min: 5,
    max: 400,
  })
  assert.ok(
    calls.every((c) => c.body.response_format.json_schema.strict && !c.schema.additionalProperties),
  )
  assert.doesNotMatch(JSON.stringify(calls), /private_|identifier|disabled|\[236,342\]|Unrelated/)
})

test('a form, a keypad operation and a button effect use separate calibrators in order', async (t) => {
  const { planner, calls } = await fixture(t, [
    route('form'),
    route('k2'),
    route('visible'),
    ({ inputs, outputs }) => ({
      fit: 'supported',
      input1: inputs[1].id,
      input2: inputs[0].id,
      input3: 'none',
      output: outputs[1].id,
      button: 'none',
    }),
    command('f1', 'a1'),
  ])
  const p = planner('按正文和字号生成标题', '求两个整数的积', '缩小字号')
  const inputs = [size, document]
  const outputs = [size, result]
  const buttons = [item(10, 'press', 'Save'), shrink]
  assert.deepEqual(await p.menus([], inputs, outputs, buttons, keypad), [])
  assert.deepEqual(await p.plans(inputs, outputs, buttons, []), [
    { kind: 'form', inputs: [document, size], output: result },
    { kind: 'keypad', name: 'desktop_multiply' },
    { kind: 'effect', controls: [size, shrink] },
  ])
  assert.equal(calls.length, 5)
  assert.deepEqual(calls[1].data.keypad, [
    { id: 'k1', label: keypad[0].label },
    { id: 'k2', label: keypad[1].label },
  ])
  assert.doesNotMatch(JSON.stringify(calls), /private_|desktop_multiply|desktop_add|Save/)
})

test('a keypad can stand alone without input fields, never permitting raw operation names', async (t) => {
  const { planner, calls } = await fixture(t, [
    route('k2'),
    route('k1'),
    route('desktop_add'),
    route('k1'),
    route('k1'),
  ])
  const p = planner('乘法', '加法')
  const available = () => p.menus(['Edit'], [], [], [shrink], keypad)
  assert.deepEqual(await available(), [])
  assert.deepEqual(await p.plans([], [], [shrink], []), [
    { kind: 'keypad', name: 'desktop_multiply' },
    { kind: 'keypad', name: 'desktop_add' },
  ])
  assert.deepEqual(calls[0].schema.properties.route.enum, ['k1', 'k2', 'stop'])
  assert.deepEqual(calls[0].data.buttons, [])
  assert.equal(await available(), null)
  assert.equal(await available(), null)
  assert.equal(await p.plans([], [], [shrink], []), null)
})

test('a missing, malformed, unsupported or duplicate route fails the whole request', async (t) => {
  const invalid = [
    route('form'),
    route('k1'),
    route('m2'),
    route('visible'),
    route('Edit'),
    { route: 'm1', extra: true },
    '{"route":"m1","route":"m1"}',
    'malformed',
  ]
  const { planner, calls } = await fixture(t, [
    ...invalid,
    route('m1'),
    route('stop'),
    route('m1'),
    route('m1'),
    command('f1', 'a1'),
    command('f1', 'a2'),
    route('m1'),
    route('m1'),
    command('f1', 'a1'),
    command('f1', 'a1'),
  ])
  const menus = (p) => p.menus(['Edit'], [document], [document], [])
  const plans = (p) => p.plans([document], [document], [], [upper])
  for (const _ of invalid) assert.equal(await menus(planner('全文转大写')), null)
  const p = planner('全文转大写', '全文转小写')
  assert.equal(await menus(p), null)
  assert.equal(await plans(p), null)
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await menus(p), ['Edit'])
    assert.equal(await plans(p), null)
  }
  assert.equal(calls.length, invalid.length + 10)
})

test('ambiguous previews never reach the model, replaced menu branches cannot fall back to buttons', async (t) => {
  const { planner, calls } = await fixture(t, [route('m1')])
  const p = planner('转大写')
  assert.equal(await p.menus(['Edit', 'ＥＤＩＴ'], [document], [], []), null)
  assert.equal(await p.menus(['Edit'], [document], [{ ...size, name: document.name }], []), null)
  assert.equal(await p.menus(['Edit'], [document], [item(11, 'text', 'ＤＲＡＦＴ')], []), null)
  assert.equal(await p.menus([], [], [], [], [keypad[0], keypad[0]]), null)
  assert.equal(
    await p.menus([], [], [], [], [keypad[0], { ...keypad[1], label: keypad[0].label }]),
    null,
  )
  assert.equal(await p.menus(['Edit'], [item(11, 'text', 'Password')], [], []), null)
  assert.equal(calls.length, 0)
  assert.deepEqual(await p.menus(['Edit'], [document], [], [shrink]), ['Edit'])
  assert.equal(await p.plans([document], [], [shrink], [zoom]), null)
  assert.equal(calls.length, 1)
})

test('two forms may share a readable output while retaining distinct ordered input sets', async (t) => {
  const labels = ['Hue:', 'Saturation:', 'Value:', 'Red:', 'Green:', 'Blue:']
  const fields = labels.map((label, i) => item(20 + i, 'range', label))
  const hex = item(27, 'text', 'Color Name:')
  const plan =
    (offset) =>
    ({ inputs, outputs }) => {
      const ids = labels
        .slice(offset, offset + 3)
        .map((label) => inputs.find((c) => c.label === label).id)
      return {
        fit: 'supported',
        input1: ids[0],
        input2: ids[1],
        input3: ids[2],
        output: outputs.find((c) => c.label === hex.title).id,
        button: 'none',
      }
    }
  const { planner, calls } = await fixture(t, [route('form'), route('form'), plan(0), plan(3)])
  const p = planner(
    '将色相、饱和度、明度转换成十六进制颜色代码',
    '将红、绿、蓝三个分量转换成十六进制颜色代码',
  )
  const inputs = [fields[5], fields[0], fields[3], fields[4], fields[2], fields[1]]
  const outputs = [hex, ...fields]
  assert.deepEqual(await p.menus([], inputs, outputs, []), [])
  assert.deepEqual(await p.plans(inputs, outputs, [], []), [
    { kind: 'form', inputs: fields.slice(0, 3), output: hex },
    { kind: 'form', inputs: fields.slice(3), output: hex },
  ])
  assert.deepEqual(calls[0].schema.properties.route.enum, ['form', 'stop'])
})

// Every control gets the same three samples. The only distinction between
// two representations is which peers move when a particular field is set.
function sweeps(inputs, changes) {
  return [0, 1, 2].flatMap((round) =>
    (round === 1 ? [...inputs].reverse() : inputs).map((tool, step) => ({
      tool,
      input: String(10 + round),
      before: round + '-' + step,
      after: round + '-' + (step + 1),
      echoes: [],
      ...changes(tool, round),
    })),
  )
}

test('two coupled representations converge on one read-only result regardless of field order', () => {
  const inputs = ['x', 'a', 'z', 'c', 'other', 'y', 'b']
  const outputs = ['display', ...inputs, 'shadow']
  const a = ['a', 'b', 'c'],
    x = ['x', 'y', 'z']
  const trials = sweeps(inputs, (tool, round) => {
    if (tool === 'other') return { changed: ['shadow'], echoes: ['shadow'] }
    const peers = a.includes(tool) ? x : a
    return { changed: round === 0 ? [...peers] : [...peers, 'display'] }
  })
  const expected = [
    { tools: a, result: 'display' },
    { tools: x, result: 'display' },
  ]
  assert.deepEqual(inferFields(inputs, outputs, trials), expected)
  assert.deepEqual(
    inferFields([...inputs].reverse(), [...outputs].reverse(), [...trials].reverse()),
    expected,
  )
})

test('a single overwrite in either direction disallows joint calibration', () => {
  const fields = ['a', 'b']
  for (const other of fields) {
    const trials = sweeps(fields, (tool, i) => ({
      changed: tool !== other && i === 1 ? ['total', other] : ['total'],
    }))
    assert.deepEqual(inferFields(fields, [...fields, 'total'], trials), [
      { tools: ['a'], result: 'total' },
      { tools: ['b'], result: 'total' },
    ])
  }
})

test('a writable output cannot omit an independent input coupled through a sibling result', () => {
  const fields = ['d', 'u', 'q', 'k', 'v']
  // d, k and q drive v. Only two visibly move u. Publishing just those
  // two for u would assume the third input can never matter.
  const trials = sweeps(fields, (tool) => ({
    changed: tool === 'q' ? ['v'] : ['d', 'k'].includes(tool) ? ['u', 'v'] : [],
  }))
  assert.deepEqual(inferFields(fields, fields, trials), [{ tools: ['d', 'k', 'q'], result: 'v' }])
})

test('weak changes and simple echoes never justify dropping an unexplained dependency', () => {
  const fields = ['a', 'b']
  const outputs = [...fields, 'total']
  for (const weak of [
    (i) => ({ changed: i === 1 ? ['total'] : [] }),
    () => ({ changed: ['total'], echoes: ['total'] }),
    () => ({ changed: ['total'], input: 'repeated' }),
  ]) {
    const trials = sweeps(fields, (tool, i) => (tool === 'b' ? weak(i) : { changed: ['total'] }))
    assert.deepEqual(inferFields(fields, outputs, trials), [])
  }
  const echo = sweeps(['a'], () => ({ changed: ['copy'], echoes: ['copy'] }))
  assert.deepEqual(inferFields(['a'], ['a', 'copy'], echo), [])
})

test('four independent inputs cannot be trimmed to three or replaced by a shorter alternative', () => {
  const fields = ['a', 'b', 'c', 'd']
  for (const inputs of [fields, [...fields, 'other']]) {
    const trials = sweeps(inputs, (tool, i) => ({
      changed: tool === 'other' && i === 0 ? [...fields, 'total'] : ['total'],
    }))
    assert.deepEqual(inferFields(inputs, [...inputs, 'total'], trials), [])
  }
})

test('field inference caps proposals and rejects incomplete or out-of-scope observations', () => {
  const inputs = ['q']
  const extra = ['z', 'd', 'c', 'b', 'a']
  const outputs = [...inputs, ...extra]
  const trials = sweeps(inputs, () => ({ changed: extra }))
  assert.deepEqual(
    inferFields(inputs, outputs, trials),
    ['a', 'b', 'c', 'd'].map((result) => ({ tools: inputs, result })),
  )
  for (const [names, reads, rows] of [
    [inputs, outputs, trials.slice(1)],
    [inputs, extra, trials],
    [inputs, [...outputs, 'q'], trials],
    [inputs, outputs, sweeps(inputs, () => ({ changed: ['hidden'] }))],
    [inputs, outputs, sweeps(inputs, () => ({ changed: ['a'], echoes: ['b'] }))],
    [inputs, outputs, sweeps(inputs, () => ({ changed: ['q'] }))],
  ])
    assert.deepEqual(inferFields(names, reads, rows), [])
  const tooMany = [...'abcdefghi']
  assert.deepEqual(
    inferFields(
      tooMany,
      [...tooMany, 'result'],
      sweeps(tooMany, () => ({ changed: ['result'] })),
    ),
    [],
  )
})
