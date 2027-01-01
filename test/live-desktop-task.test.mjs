import assert from 'node:assert/strict'
import test from 'node:test'
import { learnDesktopTask } from '../dist/live/desktop-task.js'
import { desktopLesson, taskExamples } from '../dist/live/local.js'
import { describe } from '../dist/live/manifest.js'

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
  for (const n of ['11', '-1', '-0', '01', '3.0', '3.5', '3\n', '', 1])
    await assert.rejects(run.run({ n }), /TASK_INPUT/)
  assert.deepEqual(b.log, [[]])
  assert.equal((await run.run({ n: '0' })).text, 'R0')
  assert.equal((await run.run({ n: '9' })).text, 'R9')
  assert.deepEqual(
    b.log.map((l) => l[0]),
    [undefined, 3, 0, 0, 9, 9],
  )
  assert.equal(file.read().toString(), 'R9')
  assert.equal((await read.run({})).text, 'R9')
  await app.close()
  assert.throws(() => file.read(), /TASK_MISSING/)
})

test('range tasks need a demonstration before accepting fractional input', async () => {
  const fractional = structuredClone(form)
  fractional.heldOut[0] = { input: { n: '3.5' }, output: 'R3.5' }
  const b = application()
  await assert.rejects(learnDesktopTask(b, fractional), /TASK_INPUT/)
  assert.deepEqual(b.log, [[]])
  fractional.training[0] = {
    input: { n: '2.5' },
    steps: [{ tool: 'Scale', value: '2.5' }, 'Edit › Render'],
    output: 'R2.5',
  }
  const app = await learnDesktopTask(b, fractional)
  assert.equal((await app.tools[1].run({ n: '4.5' })).text, 'R4.5')
  await app.close()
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
  assert.deepEqual(b.log, [[], [3, 'Render']])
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

const examples = {
  ...form,
  training: form.training.map(({ input, output }) => ({ input, output })),
}
const discovery = { ...taskExamples.parse(examples), discover: true }

test('integer bounds require explicit steps and two ordered safe integers', async () => {
  const b = application()
  const integerRange = { min: 0, max: 10 }
  assert.equal(taskExamples.safeParse({ ...examples, integerRange }).success, false)
  await assert.rejects(learnDesktopTask(b, { ...discovery, integerRange }), /TASK_INPUT/)
  assert.deepEqual(b.log, [[]])
  for (const max of [0, -1, 1.5, Infinity, 2 ** 53, '10'])
    assert.equal(desktopLesson.safeParse({ ...form, integerRange: { min: 0, max } }).success, false)
})

test('integer bounds apply to every template argument before trials or replay', async () => {
  const b = application()
  b.start.controls[0] = { kind: 'text', label: 'Entry', value: '' }
  const row = (x, y) => ({ input: { x, y }, output: 'R' + x + '|' + y })
  const lesson = desktopLesson.parse({
    name: 'pair',
    repeat: true,
    integerRange: { min: -4, max: 4 },
    training: [row('-2', '1'), row('3', '-4')].map((r) => ({
      ...r,
      steps: [{ tool: 'Entry', value: r.output.slice(1) }, 'Edit › Render'],
    })),
    heldOut: [row('2', '4')],
  })
  for (const integerRange of [
    { min: -3, max: 4 },
    { min: -4, max: 3 },
  ])
    await assert.rejects(learnDesktopTask(b, { ...lesson, integerRange }), /TASK_INPUT/)
  assert.deepEqual(b.log, [[]])
  const { identity } = await learnDesktopTask(b, lesson)
  const wider = { ...lesson, integerRange: { min: -5, max: 4 } }
  await assert.rejects(learnDesktopTask(b, wider, identity), /TASK_PROOF/)
  const app = await learnDesktopTask(b, lesson, identity)
  const tool = app.tools[1]
  const before = structuredClone(b.log)
  for (const key of ['x', 'y']) {
    assert.match(describe(app)[1].inputSchema.properties[key].description, /Integer.*-4 to 4/)
    for (const value of ['-5', '5', '-0', '+1', '01', '-01', '1.0', '1e0', ' 1', '1\n', 1])
      await assert.rejects(tool.run({ x: '0', y: '0', [key]: value }), /TASK_INPUT/)
  }
  assert.deepEqual(b.log, before)
  assert.equal((await tool.run({ x: '-4', y: '4' })).text, 'R-4|4')
  await app.close()
})

function withCommands(...commands) {
  const b = application()
  for (const label of commands) {
    b.actions.push('press_' + label)
    b.start.controls.push({ kind: 'press', label })
  }
  return b
}

test('task discovery keeps losing controls out of runtime calls and verifies proof on reconnect', async () => {
  assert.equal(taskExamples.safeParse(form).success, false)
  assert.equal(desktopLesson.safeParse(examples).success, false)
  const host = () => {
    const b = withCommands('Rose', 'Mint')
    b.start.controls[1].disabled = true
    b.render = ([n, op]) => [op === 'Mint' ? 'R' + n : 'other']
    return b
  }
  const b = host()
  const { identity } = await learnDesktopTask(b, discovery)
  const { attempts, selected } = identity.task.search
  assert.equal(selected, 3)
  assert.equal(attempts.length, 4)
  assert.equal(attempts[1].trials[0].disabled, true)
  assert.deepEqual(
    attempts.map((a) => a.trials.length),
    [1, 1, 1, 2],
  )
  assert.deepEqual(
    b.log.filter((l) => l[0] === 3),
    [
      [3, 'Mint'],
      [3, 'Mint'],
    ],
  )
  const live = host()
  for (const mutate of [
    (s) => {
      s.selected = 0
    },
    (s) => s.attempts.pop(),
    (s) => {
      s.attempts[2].plan.steps[1].tool = 'another'
    },
    (s) => s.attempts[0].trials[0].states.pop(),
    (s) => s.attempts[1].trials[0].matches.push('line:0'),
  ]) {
    const changed = structuredClone(identity)
    mutate(changed.task.search)
    await assert.rejects(learnDesktopTask(live, discovery, changed), /TASK_PROOF/)
  }
  const app = await learnDesktopTask(live, discovery, structuredClone(identity))
  assert.equal((await app.tools[0].run({})).text, '')
  assert.deepEqual(live.log, [[]])
  assert.equal((await app.tools[1].run({ n: '6' })).text, 'R6')
  assert.deepEqual(live.log, [[], [3, 'Mint'], [6, 'Mint'], [6, 'Mint']])
})

test('task discovery rejects tied paths before seeing a distinguishing challenge', async () => {
  const b = withCommands('Twin')
  b.render = ([n, op]) => [op === 'Twin' && n === 3 ? 'wrong' : 'R' + n]
  await assert.rejects(learnDesktopTask(b, discovery), /TASK_AMBIGUOUS/)
  assert.equal(
    b.log.some(([n]) => n === 3),
    false,
  )
})

test('task discovery cannot switch to a longer path after a failed challenge', async () => {
  const b = withCommands('Longer')
  b.render = ([n, op, more]) => [more || (op === 'Render' && n !== 3) ? 'R' + n : 'other']
  await assert.rejects(learnDesktopTask(b, discovery), /TASK_OUTPUT/)
  assert.ok(b.log.every((steps) => steps.length <= 2))
  assert.deepEqual(b.log.at(-1), [3, 'Render'])
})

test('task discovery fails closed on a drifting winner, invalid domain, or trial failure', async () => {
  const b = application()
  b.render = () => ['no']
  await assert.rejects(learnDesktopTask(b, discovery), /TASK_NO_MATCH/)
  const drift = application()
  let seen = false
  drift.render = ([n]) => {
    if (n === 2) {
      if (seen) return ['stale']
      seen = true
    }
    return ['R' + n]
  }
  await assert.rejects(learnDesktopTask(drift, discovery), /TASK_OUTPUT/)
  assert.equal(
    drift.log.some(([n]) => n === 3),
    false,
  )
  const invalid = application()
  invalid.start.controls[0].max = 4
  await assert.rejects(learnDesktopTask(invalid, discovery), /TASK_NO_MATCH/)
  assert.deepEqual(invalid.log, [[]])
  const failed = application()
  failed.perform = async () => {
    throw Error('DRIVER_STOP')
  }
  await assert.rejects(learnDesktopTask(failed, discovery), /DRIVER_STOP/)
  assert.equal(failed.log.length, 1)
})

test('task discovery rejects direct echoes and does not publish a partial search', async () => {
  const b = application()
  const training = discovery.training.map(({ input }) => ({ input, output: input.n }))
  await assert.rejects(learnDesktopTask(b, { ...discovery, training }), /TASK_ECHO/)
  assert.deepEqual(b.log, [[]])
  const wide = withCommands(...'abcdef')
  wide.render = ([n, op, end]) => [op === 'Render' && end === 'Render' ? 'R' + n : 'other']
  await assert.rejects(learnDesktopTask(wide, discovery), /TASK_LIMIT/)
  assert.ok(wide.log.every((steps) => steps.length < 3))
  assert.equal(
    wide.log.some(([n]) => n === 3),
    false,
  )
})

test('task discovery finds opaque keypad actions and uses only training digits', async () => {
  const b = application()
  b.start.controls = [...'01234XYZ'].map((label) => ({ kind: 'press', label }))
  b.actions = b.start.controls.map((c) => 'key_' + c.label)
  b.render = ([a, op, c, end]) => (op === 'Y' && end === 'X' ? [String(+a - +c)] : [])
  const row = (alpha, beta, output) => ({ input: { alpha, beta }, output })
  const lesson = {
    name: 'balance',
    discover: true,
    training: [row('2', '3', '1'), row('1', '4', '3')],
    heldOut: [row('3', '1', '-2')],
  }
  const app = await learnDesktopTask(b, lesson)
  assert.deepEqual(
    app.identity.task.plan.steps.map((s) => s.input ?? s.tool),
    ['beta', 'key_Y', 'alpha', 'key_X'],
  )
  assert.equal(Object.hasOwn(app.identity.task.plan.digits, '0'), false)
  await assert.rejects(app.tools[1].run({ alpha: '0', beta: '3' }), /TASK_INPUT/)
  assert.equal((await app.tools[1].run({ alpha: '4', beta: '2' })).text, '-2')
  assert.deepEqual(b.log.at(-1), ['2', 'Y', '4', 'X'])
})

const multiply = {
  name: 'multiply',
  discover: true,
  training: [
    { input: { a: '2', b: '3' }, output: '6' },
    { input: { a: '4', b: '2' }, output: '8' },
  ],
  heldOut: [{ input: { a: '3', b: '4' }, output: '12' }],
}
function calculator(labels = '0123456789*+=') {
  const b = application()
  b.start.controls = [...labels].map((label) => ({ kind: 'press', label, identifier: '' }))
  b.actions = b.start.controls.map((c) => 'key_' + c.label)
  b.render = ([a, op, c, end]) => (op === '*' && end ? [String(+a * +c)] : [])
  return b
}

test('only a reviewed final key narrows ambiguous keypad paths and it cannot be a separator', async () => {
  await assert.rejects(learnDesktopTask(calculator(), multiply), /TASK_AMBIGUOUS/)
  for (const finish of ['key_2', 'unknown']) {
    const b = calculator()
    await assert.rejects(learnDesktopTask({ ...b, finish }, multiply), /TASK_SCOPE/)
    assert.deepEqual(b.log, [[]])
  }
  const b = calculator()
  b.finish = 'key_='
  const app = await learnDesktopTask(b, multiply)
  assert.equal(app.identity.task.search.attempts.length, 2)
  for (const keys of b.log.filter((l) => l.length)) {
    assert.equal(keys.at(-1), '=')
    assert.equal(keys.filter((key) => key === '=').length, 1)
  }
  assert.equal((await app.tools[1].run({ a: '4', b: '4' })).text, '16')
  const copy = calculator()
  await assert.rejects(
    learnDesktopTask({ ...copy, finish: 'key_+' }, multiply, app.identity),
    /TASK_PROOF/,
  )
  assert.deepEqual(copy.log, [[]])
})

test('a task proposal seals examples, image, window and approved controls independently of training coverage', async () => {
  const { proposeTask } = await import('../dist/live/desktop-task-proposal.js')
  const { inspect } = await import('../dist/live/desktop.js')
  const source = {
    file: '/usr/bin/example',
    digest: 'a'.repeat(64),
    image: 'sha256:' + '1'.repeat(64),
  }
  const window = 'c'.repeat(64)
  const candidates = inspect(calculator().start)
  const proposal = proposeTask(source, window, candidates, multiply)
  assert.deepEqual(
    proposal.controls.map((c) => c.title),
    ['2', '3', '4', '*', '='],
  )
  assert.equal(proposal.finish, proposal.controls.at(-1).name)
  const changed = proposeTask(source, window, candidates, {
    ...multiply,
    heldOut: [{ input: { a: '7', b: '8' }, output: '56' }],
  })
  assert.deepEqual(changed.controls, proposal.controls)
  assert.notEqual(changed.approval, proposal.approval)
  for (const variant of [
    proposeTask({ ...source, image: 'sha256:' + '2'.repeat(64) }, window, candidates, multiply),
    proposeTask(source, 'd'.repeat(64), candidates, multiply),
    proposeTask(source, window, candidates, { ...multiply, repeat: true }),
    proposeTask(source, window, candidates, { ...multiply, name: 'renamed' }),
  ])
    assert.notEqual(variant.approval, proposal.approval)
  for (const label of ['result', 'multiply']) {
    const b = calculator()
    b.start.controls.push({ kind: 'press', label, identifier: '' })
    assert.equal(proposeTask(source, window, inspect(b.start), multiply), null)
  }
  for (const labels of ['0123456789*', '0123456789=', '012345678*='])
    assert.equal(proposeTask(source, window, inspect(calculator(labels).start), multiply), null)
})
