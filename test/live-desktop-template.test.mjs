import assert from 'node:assert/strict'
import test from 'node:test'
import { learnDesktopTask } from '../dist/live/desktop-task.js'
import { expandTrace, inferTrace, stepInputs } from '../dist/live/desktop-trace.js'

const controls = [
  { name: 'title', kind: 'text', label: 'Title' },
  { name: 'body', kind: 'multiline', label: 'Body' },
  { name: 'level', kind: 'range', label: 'Level' },
  { name: 'one', kind: 'press', label: '1' },
  { name: 'two', kind: 'press', label: '2' },
  { name: 'send', kind: 'menu', label: 'Send' },
]
const row = (input, ...steps) => ({ input, steps, output: 'ignored' })
const field = (input) => ({ input })
const write = (value, tool = 'body') => ({ tool, value })
const template = (parts, tool = 'body') => ({ kind: 'template', tool, parts })
const samples = (render, values = ['a', 'b']) => values.map((x) => row({ x }, render(x)))

test('a multiline template binds variable-width fields in the order written', () => {
  const record = ({ topic, host }) => [write('会议 ' + topic + '\n主持 ' + host), { tool: 'send' }]
  const training = [
    { topic: '春', host: 'Zoë' },
    { host: '张', topic: '夏日计划 🌅' },
  ].map((input) => row(input, ...record(input)))
  const plan = inferTrace(training, controls)
  assert.deepEqual(plan, {
    steps: [
      template(['会议 ', field('topic'), '\n主持 ', field('host')]),
      { kind: 'fixed', tool: 'send' },
    ],
    digits: {},
  })
  assert.deepEqual(plan.steps.flatMap(stepInputs), ['topic', 'host'])
  assert.deepEqual(inferTrace([...training].reverse(), controls), plan)
  for (const t of training) assert.deepEqual(expandTrace(plan, t.input), t.steps)
  const fresh = { topic: '📌 $& ${host} 主持 ?', host: 'e\u0301' }
  assert.deepEqual(expandTrace(JSON.parse(JSON.stringify(plan)), fresh), record(fresh))
  for (const bad of [{ topic: 'missing' }, { ...fresh, extra: 'unused' }, { ...fresh, host: 1 }])
    assert.throws(() => expandTrace(plan, bad), /TRACE_INPUT/)
})

test('templates coexist with whole assignments, ranges and variable-width digit runs', () => {
  const record = ({ title, level, code }) => [
    write('〔' + title + '〕', 'title'),
    write(level, 'level'),
    ...Array.from(code, (c) => ({ tool: c === '1' ? 'one' : 'two' })),
    write(code + title + level),
    write(title, 'title'),
  ]
  const training = [
    { title: 'Blue', level: '7', code: '1' },
    { title: '夜', level: '30', code: '21' },
  ].map((input) => row(input, ...record(input)))
  const plan = inferTrace(training, controls)
  assert.deepEqual(plan.steps, [
    template(['〔', field('title'), '〕'], 'title'),
    { kind: 'value', tool: 'level', input: 'level' },
    { kind: 'keys', input: 'code' },
    template([field('code'), field('title'), field('level')]),
    { kind: 'value', tool: 'title', input: 'title' },
  ])
  const fresh = { title: '星✨', level: '4', code: '212' }
  assert.deepEqual(expandTrace(plan, fresh), record(fresh))
})

test('ambiguous offsets and field orders need distinguishing training examples', () => {
  const prefix = (x) => write('a' + x)
  assert.throws(() => inferTrace(samples(prefix, ['a', 'aa']), controls), /TRACE_AMBIGUOUS/)
  const plan = inferTrace(samples(prefix, ['a', 'aa', 'b']), controls)
  assert.deepEqual(plan.steps, [template(['a', field('x')])])

  const pair = ['a', 'bb'].map((x) => row({ x, y: x }, write(x + '-' + x)))
  assert.throws(() => inferTrace(pair, controls), /TRACE_AMBIGUOUS/)
  const extra = row({ x: 'A', y: 'B' }, write('B-A'))
  assert.deepEqual(inferTrace([...pair, extra], controls).steps, [
    template([field('y'), '-', field('x')]),
  ])
})

test('an alternative to a whole value counts only if the full plan uses every input', () => {
  const rows = ['a', 'b'].map((x) => row({ x, y: x + '!' }, write(x + '!'), write(x)))
  const plan = inferTrace(rows, controls)
  assert.deepEqual(
    plan.steps.map((step) => step.kind),
    ['value', 'value'],
  )
  for (const t of rows) t.steps.push(write(t.input.y))
  assert.throws(() => inferTrace(rows, controls), /TRACE_AMBIGUOUS/)
})

test('constant writes, repeated fields and changing fragments are never inferred', () => {
  const constant = [row({ x: 'A', y: 'BC' }, write('ABC')), row({ x: 'AB', y: 'C' }, write('ABC'))]
  for (const rows of [
    constant,
    samples((x) => write(x + '/' + x)),
    samples((x) => write(x + '!' + x.toUpperCase())),
    samples((x) => write(x + '!'), ['a', 'b']).concat(row({ x: 'c' }, write('c?'))),
    samples((x) => write('1' + x, 'level'), ['2', '3']),
  ])
    assert.throws(() => inferTrace(rows, controls), /TRACE_UNMATCHED/)
})

test('template text respects UTF-16 limits and forbidden characters before and after binding', () => {
  const wrapped = (x) => write('[' + x + ']')
  const plan = inferTrace(samples(wrapped), controls)
  const limit = '🌱'.repeat(255)
  assert.deepEqual(expandTrace(plan, { x: limit }), [wrapped(limit)])
  assert.throws(() => expandTrace(plan, { x: limit + 'x' }), /TRACE_LIMIT/)
  assert.throws(() => inferTrace(samples(wrapped, ['a', limit + 'x']), controls), /TRACE_LIMIT/)
  for (const c of ['\0', '\r', '\u0080', '\u202e', '\u2066', '\ud800']) {
    const invalid = samples((x) => write(c + x))
    assert.throws(() => expandTrace(plan, { x: 'a' + c }), /TRACE_INPUT/)
    assert.throws(() => inferTrace(invalid, controls), /TRACE_INPUT/)
  }
  for (const c of ['\n', '\t', '\u2028', '\u2029']) {
    const single = samples((x) => write(c + x, 'title'))
    const multi = samples((x) => write(c + x))
    assert.throws(() => inferTrace(single, controls), /TRACE_INPUT/)
    assert.deepEqual(expandTrace(inferTrace(multi, controls), { x: 'ok' }), [write(c + 'ok')])
  }
})

test('expansion rejects invalid template parts, including static or repeated bindings', () => {
  for (const parts of [
    ['static'],
    [field('x'), field('x')],
    ['a', 'b', field('x')],
    ['\0', field('x')],
    ['', field('x')],
    [field('x'), null],
  ])
    assert.throws(
      () => expandTrace({ steps: [template(parts)], digits: {} }, { x: 'x' }),
      /TRACE_INPUT/,
    )
})

test('long repetitive strings do not require enumerating all field placements', () => {
  const training = ['a', 'aa'].map((x, i) =>
    row({ x, y: x, z: x }, write('a'.repeat(511) + (i ? '!' : '?'))),
  )
  assert.throws(() => inferTrace(training, controls), /TRACE_UNMATCHED/)
})

test('a held-out example cannot pick the order of ambiguous template fields', async () => {
  const editor = { start: { title: 'Editor' }, actions: ['body'], locate: () => controls[1] }
  const lesson = {
    name: 'label',
    repeat: true,
    training: ['a', 'b'].map((x) => ({
      input: { x, y: x },
      steps: [write(x + '-' + x)],
      output: x + '-' + x,
    })),
    heldOut: [{ input: { x: 'c', y: 'd' }, output: 'c-d' }],
  }
  await assert.rejects(learnDesktopTask(editor, lesson), /TRACE_AMBIGUOUS/)
})

test('a learned task rejects extra lines and oversized writes before resetting the editor', async () => {
  const start = { title: 'Editor', controls: [{ kind: 'multiline', label: 'Body', value: '' }] }
  let view = start
  const events = []
  const editor = {
    start,
    actions: ['body'],
    locate: (v, i) => v.controls[i],
    readings: (v) => ({ text: v.controls[0].value }),
    read: async () => view,
    next: async () => {
      events.push('reset')
      view = start
      return view
    },
    perform: async (before, control, value) => {
      events.push(value)
      view = { ...before, controls: [{ ...control, value }] }
      return { after: view, applied: true }
    },
    close: async () => {},
  }
  const example = (topic, host) => ({ input: { topic, host }, output: topic + '\n主持 ' + host })
  const app = await learnDesktopTask(editor, {
    name: 'meeting',
    repeat: true,
    training: [example('a', 'A'), example('b', 'B')].map((t) => ({
      ...t,
      steps: [write(t.output)],
    })),
    heldOut: [example('c', 'C')],
  })
  const task = app.tools[1]
  events.length = 0
  for (const host of ['A\nB', 'A\u2028B', 'A\tB'])
    await assert.rejects(task.run({ topic: 'd', host }), /TASK_INPUT/)
  await assert.rejects(task.run({ topic: '🌱'.repeat(254), host: 'A' }), /TRACE_LIMIT/)
  assert.deepEqual(events, [])
  const fresh = example('春日', '小林')
  assert.equal((await task.run(fresh.input)).text, fresh.output)
  assert.deepEqual(events, [fresh.output, 'reset', fresh.output])
  await app.close()
})
