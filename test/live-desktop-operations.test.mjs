import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from '../dist/live/desktop.js'
import { learnOperations } from '../dist/live/desktop-task.js'
import { operationTests, proposeOperations } from '../dist/live/desktop-operations.js'

const source = { file: '/usr/bin/demo', digest: 'e'.repeat(64), image: 'sha256:' + '1'.repeat(64) }
const window = 'a'.repeat(64)
const controls = (keys) =>
  keys.map((label, i) => ({
    kind: 'press',
    label,
    path: [i],
    role: 'TOGGLE_BUTTON',
    identifier: '',
    disabled: false,
  }))
const keypad = () => controls([...'0123456789+-*/=', 'Erase', 'Settings'])
const colors = () =>
  ['Blue:', 'Green:', 'Red:'].map((label, i) => ({
    kind: 'range',
    role: 'SPIN_BUTTON',
    label,
    path: [i],
    identifier: '',
    disabled: false,
    value: '0',
    min: 0,
    max: 255,
  }))
const proposal = (items, s = source, w = window) => {
  const view = { title: 'Unseen', lines: [], controls: items }
  return proposeOperations(s, w, inspect(view), view)
}

test('operation proposals require a coherent keypad or a complete set of unambiguous byte fields', () => {
  const p = proposal(keypad())
  assert.equal(p.kind, 'keypad')
  assert.equal(p.controls.length, 15)
  assert.equal(p.finish, p.controls.find((c) => c.title === '=').name)
  assert.ok(!p.controls.some((c) => ['Erase', 'Settings'].includes(c.title)))
  assert.notEqual(
    proposal(keypad(), { ...source, image: 'sha256:' + '2'.repeat(64) }).approval,
    p.approval,
  )
  assert.notEqual(proposal(keypad(), source, 'b'.repeat(64)).approval, p.approval)
  const mixed = keypad()
  mixed[10].role = 'PUSH_BUTTON'
  const wrong = colors()
  wrong[0].max = 100
  for (const set of [
    mixed,
    wrong,
    keypad().slice(1),
    keypad().slice(0, 14),
    colors().slice(1),
    [...keypad(), ...colors()],
    [...keypad(), ...controls(['result'])],
    [...keypad(), ...controls(['plus'])],
    [...colors(), { ...colors()[0], label: 'blue' }],
  ])
    assert.equal(proposal(set), null)
})

function device(items) {
  const start = { controls: items, lines: [], title: 'Unseen' }
  const candidates = inspect(start)
  const p = proposal(items)
  const actions = p.controls.map((c) => c.name).sort()
  const paths = actions.map((name) => candidates.find((c) => c.name === name).control.path[0])
  let view = start
  const logs = [[]]
  const binding = {
    start,
    actions,
    logs,
    finish: p.finish,
    tests: operationTests(p, candidates),
    closed: false,
    close: async () => {
      binding.closed = true
    },
    read: async () => view,
    readings: (v) => Object.fromEntries(v.lines.map((line, i) => ['line:' + i, line])),
    next: async () => {
      logs.push([])
      return (view = start)
    },
    locate: (v, i) => v.controls[paths[i]],
    perform: async (v, c, value) => {
      const log = logs.at(-1)
      log.push(c.label)
      view = structuredClone(v)
      if (value !== undefined) view.controls[c.path[0]].value = String(value)
      view.lines = binding.display(log.join(''), view)
      return { after: view, applied: true }
    },
    // The labels deliberately do not identify their operations.
    display: (sequence) => {
      const m = /^(\d+)([+*\/-])(\d+)=$/.exec(sequence)
      if (!m) return []
      const a = Number(m[1]),
        b = Number(m[3])
      const answer = { '+': a * b, '*': a + b, '-': a / b, '/': a - b }[m[2]]
      return [String(answer)]
    },
  }
  return binding
}
test('unlabelled behavior selects actual paths and four operations share one verified result', async () => {
  const first = device(keypad())
  const { identity } = await learnOperations(first, first.tests)
  // Three training rows plus one withheld row per operation. Only the
  // exploratory pass over identical training traces can be reused.
  const runs = first.logs.filter((l) => l.length).map((l) => l.join(''))
  assert.equal(runs.length, 32)
  for (const trace of new Set(runs)) assert.equal(runs.filter((t) => t === trace).length, 2)
  const [sum, sub, mul, div] = identity.operations
  for (const [proof, key] of [
    [sum, '*'],
    [sub, '/'],
    [mul, '+'],
    [div, '-'],
  ]) {
    assert.equal(proof.search.attempts.length, 4)
    assert.equal(
      proof.plan.steps[1].tool,
      proposal(keypad()).controls.find((c) => c.title === key).name,
    )
    assert.equal(proof.plan.steps.at(-1).tool, first.finish)
    assert.equal(proof.proofs.length, 4)
  }
  const b = device(keypad())
  const app = await learnOperations(b, b.tests, structuredClone(identity))
  const [read, add, subtract, multiply, divide] = app.tools
  assert.deepEqual(
    app.tools.map((t) => t.name),
    ['desktop_read', 'desktop_add', 'desktop_subtract', 'desktop_multiply', 'desktop_divide'],
  )
  assert.equal((await read.run({})).text, '')
  const pair = { left: '17', right: '3' }
  await assert.rejects(divide.run(pair), /TASK_INPUT/)
  assert.deepEqual(b.logs, [[]])
  for (const [tool, expected] of [
    [add, '20'],
    [subtract, '14'],
    [multiply, '51'],
    [add, '20'],
  ]) {
    assert.equal((await tool.run(pair)).text, expected)
    assert.equal((await read.run({})).text, expected)
    assert.equal(app.exports[0].read().toString(), expected)
  }
  assert.deepEqual(
    b.logs.map((l) => l.join('')),
    ['', '17*3=', '17/3=', '17+3=', '17*3='],
  )
  b.display = () => ['999']
  await assert.rejects(multiply.run(pair), /TASK_RESULT/)
  assert.ok(b.closed)
  await assert.rejects(read.run({}), /SESSION/)
  assert.throws(() => app.exports[0].read(), /TASK_MISSING/)
})

test('operation discovery rejects tied paths, wrong challenges, altered plans and incomplete proofs', async () => {
  const b = device(keypad())
  const display = b.display
  b.display = (s) => display(s.replace('+', '*'))
  await assert.rejects(learnOperations(b, b.tests), /TASK_AMBIGUOUS/)
  await b.next()
  b.display = (s) => (s.startsWith('48') ? ['0'] : display(s))
  await assert.rejects(learnOperations(b, b.tests), /TASK_OUTPUT/)
  const training = device(keypad())
  const app = await learnOperations(training, training.tests)
  for (const change of [
    (ops) => ops.pop(),
    (ops) => ops.reverse(),
    (ops) => ops[2].plan.steps.pop(),
    (ops) => ops[3].proofs[3].pop(),
    (ops) => ops[0].search.attempts[0].trials.pop(),
  ]) {
    const proof = structuredClone(app.identity)
    change(proof.operations)
    const live = device(keypad())
    await assert.rejects(learnOperations(live, live.tests, proof), /TASK_PROOF/)
    assert.deepEqual(live.logs, [[]])
  }
})

test('color conversion independently checks bytes even if two fresh windows would agree on a wrong shade', async () => {
  const b = device(colors())
  b.display = (_, v) => [
    '#' +
      v.controls
        .map((c) => Number(c.value).toString(16).padStart(2, '0'))
        .reverse()
        .join(''),
  ]
  const app = await learnOperations(b, b.tests)
  const transform = app.tools[1]
  for (const field of Object.values(transform.inputSchema)) {
    for (let n = 0; n < 300; n++) assert.equal(field.safeParse(String(n)).success, n <= 255)
    for (const value of ['-1', '1.5', '00', '099', ' 17', '256', '1700'])
      assert.equal(field.safeParse(value).success, false)
  }
  const args = { red: '35', green: '57', blue: '96' }
  assert.equal((await transform.run(args)).text, '#233960')
  const n = b.logs.length
  for (const red of ['.1', '-1', '00', '1.5', '256'])
    await assert.rejects(transform.run({ ...args, red }), /TASK_INPUT/)
  assert.equal(b.logs.length, n)
  b.display = () => ['#233960']
  await assert.rejects(transform.run({ ...args, green: '45' }), /TASK_RESULT/)
  assert.ok(b.closed)
})
