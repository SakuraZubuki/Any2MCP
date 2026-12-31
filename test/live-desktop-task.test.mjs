import assert from 'node:assert/strict'
import test from 'node:test'
import { learnDesktopTask } from '../dist/live/desktop-task.js'
import { desktopLesson } from '../dist/live/local.js'

const form = desktopLesson.parse({
  name: 'label',
  repeat: true,
  training: ['2', '5'].map((n) => ({
    input: { n },
    steps: [{ tool: 'Scale', value: n }, 'Edit › Render'],
    output: 'R' + n,
  })),
  heldOut: [{ input: { n: '3' }, output: 'R3' }],
})

// A button may have no visible effect until a later step.
function application() {
  const start = {
    title: 'Widget',
    lines: [],
    controls: [
      { kind: 'range', label: 'Scale', min: 0, max: 10, value: '0' },
      { kind: 'menu', groups: ['Edit'], label: 'Render' },
    ],
  }
  let view = start
  const log = [[]]
  const binding = {
    start,
    log,
    actions: ['field', 'render'],
    closed: false,
    close: async () => {
      binding.closed = true
    },
    read: async () => view,
    next: async () => {
      log.push([])
      view = start
      return view
    },
    locate: (v, i) => v.controls[i],
    perform: async (v, c, value) => {
      const steps = log.at(-1)
      steps.push(value ?? c.label)
      const after = structuredClone(v)
      if (value !== undefined) after.controls[0].value = String(value)
      else after.lines = binding.render(steps)
      view = after
      return { after, applied: false }
    },
    render: ([n]) => ['R' + n],
    readings: (v) => Object.fromEntries(v.lines.map((line, i) => ['line:' + i, line])),
  }
  return binding
}

test('learned desktop task re-derives the plan without writing on reconnect or read', async () => {
  const probe = application()
  const { identity } = await learnDesktopTask(probe, form)
  assert.deepEqual(
    probe.log.map((l) => l[0]),
    [2, 2, 5, 5, 3, 3, undefined],
  )
  const b = application()
  const app = await learnDesktopTask(b, form, structuredClone(identity))
  const [read, run] = app.tools
  const [file] = app.exports
  assert.deepEqual(
    app.tools.map((t) => t.name),
    ['desktop_read', 'desktop_task_label'],
  )
  assert.equal((await read.run({})).text, '')
  assert.throws(() => file.read(), /TASK_MISSING/)
  for (const n of ['11', '-1', '-0', '01', '3.0', '3\n', '', 1])
    await assert.rejects(run.run({ n }), /TASK_INPUT/)
  assert.deepEqual(b.log, [[]])
  assert.equal((await run.run({ n: '0' })).text, 'R0')
  assert.equal((await run.run({ n: '9' })).text, 'R9')
  assert.deepEqual(
    b.log.map((l) => l[0]),
    [3, 0, 0, 9, 9],
  )
  assert.equal(file.read().toString(), 'R9')
  assert.equal((await read.run({})).text, 'R9')
  await app.close()
  assert.throws(() => file.read(), /TASK_MISSING/)
})

test('desktop task requires exact grants, variable examples and explicit repeat before writing', async () => {
  const b = application()
  await assert.rejects(learnDesktopTask(b, { ...form, repeat: undefined }), /TASK_CHECK/)
  await assert.rejects(
    learnDesktopTask(b, { ...form, heldOut: [{ input: { n: '2' }, output: 'R2' }] }),
    /TASK_EXAMPLES/,
  )
  assert.equal(desktopLesson.safeParse({ ...form, heldOut: form.training }).success, false)
  assert.equal(desktopLesson.safeParse({ ...form, name: 'constructor' }).success, false)
  b.actions.pop()
  await assert.rejects(learnDesktopTask(b, form), /TASK_SCOPE/)
  assert.deepEqual(b.log, [[]])
})

test('a held-out result may not resolve an ambiguous training display', async () => {
  const b = application()
  b.render = ([n]) => ['R' + n, n === 3 ? 'other' : 'R' + n]
  await assert.rejects(learnDesktopTask(b, form), /TASK_AMBIGUOUS/)
  assert.deepEqual(
    b.log.map((l) => l[0]),
    [2, 2, 5, 5],
  )
  await b.next()
  b.render = ([n]) => [n === 3 ? 'other' : 'R' + n, 'R' + n]
  b.readings = (v) => ({ stable: v.lines[0], sometimes: v.lines[0] === 'other' ? v.lines[1] : '' })
  await assert.rejects(learnDesktopTask(b, form), /TASK_OUTPUT/)
})

test('desktop task rejects mismatched proof or drift even when new repetitions would agree', async () => {
  const { identity } = await learnDesktopTask(application(), form)
  const changed = structuredClone(identity)
  changed.task.proofs[0][1].states.pop()
  const b = application()
  await assert.rejects(learnDesktopTask(b, form, changed), /TASK_PROOF/)
  assert.deepEqual(b.log, [[]])
  b.render = () => ['wrong']
  const app = await learnDesktopTask(b, form, identity)
  await assert.rejects(app.tools[1].run({ n: '8' }), /TASK_CHALLENGE/)
  assert.deepEqual(b.log, [[3, 'Render']])
  assert.ok(b.closed)
})

test('a disagreement on a new input closes the session and erases the previous result', async () => {
  const b = application()
  const app = await learnDesktopTask(b, form)
  await app.tools[1].run({ n: '7' })
  let i = 0
  b.render = () => [String(i++)]
  await assert.rejects(app.tools[1].run({ n: '9' }), /TASK_REPEAT/)
  assert.throws(() => app.exports[0].read(), /TASK_MISSING/)
  await assert.rejects(app.tools[0].run({}), /SESSION/)
  assert.ok(b.closed)
})

test('a wrong integer display cannot be replaced by the inferred answer', async () => {
  const b = application()
  b.start.controls = [
    ...['1', '2', '3', '4', 'sum', 'answer'].map((label) => ({ kind: 'press', label })),
  ]
  b.actions = b.start.controls.map((c) => 'key_' + c.label)
  b.render = ([a, op, c, end]) => (end === 'answer' && op === 'sum' ? [String(+a + +c)] : [])
  const lesson = desktopLesson.parse({
    name: 'sum',
    training: [
      ['1', '2', '3'],
      ['3', '4', '7'],
    ].map(([x, y, output]) => ({ input: { x, y }, steps: [x, 'sum', y, 'answer'], output })),
    heldOut: [{ input: { x: '2', y: '4' }, output: '6' }],
  })
  await assert.rejects(
    learnDesktopTask(b, {
      ...lesson,
      repeat: true,
      heldOut: [{ input: { x: '2', y: '4' }, output: '5' }],
    }),
    /TASK_RELATION/,
  )
  assert.deepEqual(b.log, [[]])
  const app = await learnDesktopTask(b, lesson)
  const tool = app.tools[1]
  await assert.rejects(tool.run({ x: '5', y: '3' }), /TASK_INPUT/)
  assert.equal((await tool.run({ x: '1', y: '4' })).text, '5')
  assert.deepEqual(b.log.at(-1), ['1', 'sum', '4', 'answer'])
  b.render = () => ['999']
  await assert.rejects(tool.run({ x: '2', y: '3' }), /TASK_RESULT/)
  assert.ok(b.closed)
})
