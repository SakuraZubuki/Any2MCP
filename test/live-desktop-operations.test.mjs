import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from '../dist/live/desktop.js'
import { editorMenu } from '../dist/live/desktop-editor-suggest.js'
import { equationDisplay, equationResult } from '../dist/live/desktop-keypad.js'
import { learnOperations } from '../dist/live/desktop-task.js'
import { keypadPlans, operationTests, proposeOperations } from '../dist/live/desktop-operations.js'
import { proposeTask } from '../dist/live/desktop-task-proposal.js'
import { verifyPriorSuggestions } from '../dist/live/desktop-suggestions.js'
import { hash } from '../dist/live/local.js'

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
const words = 'Zero One Two Three Four Five Six Seven Eight Nine'.split(' ')
const spoken = (role = 'BUTTON') =>
  controls([...words, 'Add', 'Subtract', 'Multiply', 'Divide', 'Equals']).map((c) => ({
    ...c,
    role,
  }))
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

const document = { ...controls(['Document'])[0], kind: 'multiline', role: 'TEXT', value: '' }
function editView(root, commands = [], doc = document) {
  return {
    title: 'Untitled',
    lines: [],
    menus: ['File', root, 'View'],
    controls: [
      doc,
      ...commands.map(([label, group], i) => ({
        kind: 'menu',
        role: 'MENU_ITEM',
        groups: group ? [root, group] : [root],
        label,
        path: [1, i],
        identifier: '',
        disabled: true,
      })),
    ],
  }
}
const editProposal = (v) =>
  proposeOperations({ ...source, menus: [v.menus[1]] }, window, inspect(v), v)

test('menu preview keeps the exact localized root and proposes only recognized editing paths', () => {
  for (const [root, field, all, group, upper, lower] of [
    ['Edit (&E)', 'Document', 'Select All', 'Change Case', 'All Upper Case', 'All Lower Case'],
    ['编辑(&E)', '文档', '全选(&A)', '转换(&C)', '转换为大写(&U)', '转换为小写(&L)'],
    ['编辑', '文本', '全选', '大小写', '转为大写', '转为小写'],
    ['編輯（&E）', '文字區', '全部選取', '變更大小寫', '轉換為大寫', '轉換為小寫'],
  ]) {
    const doc = { ...document, label: field }
    const preview = editView(root, [], doc)
    assert.equal(editorMenu(preview), root)
    assert.equal(editProposal(preview), null)
    const v = editView(
      root,
      [[lower, group], [all], [upper, group], ['全选并打印'], ['转换为大写', '外部命令']],
      doc,
    )
    const p = editProposal(v)
    assert.equal(p.kind, 'editor')
    assert.deepEqual(
      p.controls.map((c) => c.title),
      [
        field,
        root + ' › ' + all,
        root + ' › ' + group + ' › ' + upper,
        root + ' › ' + group + ' › ' + lower,
      ],
    )
    v.controls[1].groups[0] = 'Edit'
    assert.equal(editProposal(v).controls.length, 3)
  }
})

test('editor menu discovery rejects ambiguous roots, unsuitable fields and similar captions', () => {
  const v = editView('编辑', [['全选'], ['转换为大写']])
  assert.equal(editorMenu(v), '编辑')
  for (const menus of [
    [],
    ['编辑', '編輯'],
    ['编辑', 'Edit'],
    ['Edit', 'Ｅdit'],
    ['编辑', '编辑 (_E)'],
    ['编辑工具'],
    ['编辑(&E)(&X)'],
    ['編輯…'],
  ]) {
    assert.equal(editorMenu({ ...v, menus }), undefined)
  }
  for (const patch of [
    { disabled: true },
    { selected: 'A' },
    { value: 'abc' },
    { role: 'MENU_ITEM' },
    { label: '编辑并发送' },
  ])
    assert.equal(editorMenu(editView('编辑', [], { ...document, ...patch })), undefined)
  for (const extra of [
    document,
    ...controls(['Run']),
    { ...document, kind: 'text', role: 'ENTRY', value: 'query' },
  ])
    assert.equal(editorMenu({ ...v, controls: [...v.controls, extra] }), undefined)
  for (const commands of [
    [['全选'], ['Select All'], ['转换为大写']],
    [['全选'], ['转换为大写'], ['Uppercase', 'Convert']],
    [['全选…'], ['转换为大写']],
    [['全选'], ['转换为大写并保存']],
    [['全选'], ['转换为大写', '执行命令']],
  ])
    assert.equal(editProposal(editView('编辑', commands)), null)
  v.controls[2].role = 'CHECK_MENU_ITEM'
  assert.equal(editProposal(v), null)
})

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

test('spoken keypad captions stay visible while calibration binds actual digit presses', async () => {
  const buttons = spoken()
  const p = proposal(buttons)
  assert.deepEqual(
    p.controls.map((c) => c.title),
    buttons.map((c) => c.label),
  )
  assert.equal(p.finish, 'desktop_press_equals')
  const b = device(buttons)
  const display = b.display
  b.display = (sequence) =>
    display(
      sequence.replace(
        /[A-Z][a-z]+/g,
        (word) => '0123456789+-*/='[buttons.findIndex((c) => c.label === word)],
      ),
    )
  const app = await learnOperations(b, b.tests)
  const add = app.tools.find((t) => t.name === 'desktop_add')
  assert.equal((await add.run({ left: '31', right: '12' })).text, '43')
  assert.deepEqual(b.logs.at(-1), ['Three', 'One', 'Multiply', 'One', 'Two', 'Equals'])
  const task = b.tests[0].lesson
  const suggest = (items) => proposeTask(source, window, inspect({ controls: items }), task)
  const list = suggest(buttons)
  assert.deepEqual(
    list.controls.map((c) => c.title),
    [...words, 'Add', 'Equals'],
  )
  const repeated = [...buttons, { ...buttons[1], label: '1', path: [buttons.length] }]
  assert.equal(proposal(repeated), null)
  assert.equal(suggest(repeated), null)
  assert.deepEqual(keypadPlans(inspect({ controls: repeated })), [])
  const ambiguous = device(spoken())
  ambiguous.start.controls.push(...controls(['1']))
  ambiguous.actions.push('desktop_press_1')
  const locate = ambiguous.locate
  ambiguous.locate = (v, i) => (i === buttons.length ? v.controls.at(-1) : locate(v, i))
  await assert.rejects(learnOperations(ambiguous, ambiguous.tests), /TASK_DIGIT/)
  assert.deepEqual(ambiguous.logs, [[]])
})

test('older review engines cannot authorize newer key aliases by rehashing a plan', () => {
  const check = (items, engine, keypad = items) => {
    const candidates = inspect({ controls: items })
    const { name, tools } = keypadPlans(inspect({ controls: keypad }))[0]
    const plans = [{ kind: 'keypad', name, tools }]
    const approval = hash(JSON.stringify([engine, window, candidates, [], plans]))
    verifyPriorSuggestions(
      { approval: window, selected: tools, suggestions: { approval, menus: [], plans } },
      candidates,
      engine,
    )
  }
  check(spoken(), '0.55.0')
  const divide = controls([...'0123456789∕='])
  check(divide, '0.66.0')
  for (const engine of ['0.52.0', '0.55.0', '0.65.0']) {
    assert.throws(() => check(divide, engine), /REVIEW_PROOF/)
    // In the old inventory only the ASCII slash could be a division key.
    const previous = controls([...'0123456789/='])
    check([...previous, { ...divide[10], path: [12] }], engine, previous)
  }
  for (const engine of ['0.52.0', '0.53.0', '0.54.0']) {
    check(keypad(), engine)
    assert.throws(() => check(spoken('PUSH_BUTTON'), engine), /REVIEW_PROOF/)
    assert.throws(
      () =>
        check(
          keypad().map((c) => ({ ...c, role: 'BUTTON' })),
          engine,
        ),
      /REVIEW_PROOF/,
    )
  }
})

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

test('a single display and its equation history must agree with every actual key', async () => {
  function calculator() {
    const keys = controls([...'0123456789+−×÷=']).map((c) => ({ ...c, role: 'BUTTON' }))
    const b = device([
      ...keys,
      {
        kind: 'multiline',
        role: 'TEXT',
        path: [15],
        label: 'Document',
        disabled: true,
        identifier: '',
        value: '',
      },
    ])
    b.display = (sequence, view) => {
      const display = view.controls.at(-1)
      display.value = sequence
      const match = /^(\d+)([+−×÷])(\d+)=$/.exec(sequence)
      if (!match) return []
      const a = Number(match[1]),
        n = Number(match[3])
      display.value = String({ '+': a + n, '−': a - n, '×': a * n, '÷': a / n }[match[2]])
      return [sequence.slice(0, -1), '=', display.value]
    }
    return b
  }
  const b = calculator()
  const app = await learnOperations(b, b.tests)
  assert.deepEqual(
    app.identity.operations.map((o) => o.channel),
    Array(4).fill('equation'),
  )
  const multiply = app.tools.find((t) => t.name === 'desktop_multiply')
  assert.equal((await multiply.run({ left: '39', right: '24' })).text, '936')
  assert.equal((await app.tools[0].run({})).text, '936')
  assert.equal(app.exports[0].read().toString(), '936')
  await app.close()
  for (const mutate of [
    (v, lines) => (lines[0] = '24×39'),
    (v, lines) => (lines[1] = '≠'),
    (v, lines) => (lines[2] = '937'),
    (v, lines) => lines.push(lines[2]),
    (v) => (v.controls.at(-1).value = '937'),
    (v) => (v.controls.at(-1).disabled = false),
    (v) => v.controls.reverse(),
  ]) {
    const other = calculator()
    const display = other.display
    other.display = (seq, view) => {
      const lines = display(seq, view)
      if (lines.length) mutate(view, lines)
      return lines
    }
    const reopened = await learnOperations(other, other.tests, app.identity)
    await assert.rejects(
      reopened.tools.find((t) => t.name === 'desktop_multiply').run({ left: '39', right: '24' }),
      /TASK_EQUATION/,
    )
    assert.equal(other.closed, true)
    assert.throws(() => reopened.exports[0].read(), /TASK_MISSING/)
  }
})

test('a passive calculation result must agree with the selected expression, keys and exact arithmetic', async () => {
  const keys = controls([...'0123456789+−×∕=', 'x =', 'a ∕ b']).map((c) => ({
    ...c,
    role: 'BUTTON',
  }))
  const b = device([...keys, { ...document, path: [keys.length] }])
  b.start.lines = ['RAD']
  b.start.calculation = { path: [55, 1], value: '' }
  assert.deepEqual(
    proposal(b.start.controls).controls.map((c) => c.title),
    [...'0123456789+−×∕='],
  )
  assert.equal(proposal([...keys, { ...keys[0], label: '/' }]), null)
  b.display = (seq, view) => {
    const input = view.controls.at(-1)
    input.value = seq.replace('∕', '/').replace(/=$/, '')
    const m = /^(\d+)([+−×∕])(\d+)=$/.exec(seq)
    if (!m) return ['RAD']
    input.selected = input.value
    const a = Number(m[1]),
      n = Number(m[3])
    const answer = { '+': a + n, '−': a - n, '×': a * n, '∕': a / n }[m[2]]
    view.calculation.value = '= ' + String(answer).replace('-', '−')
    return [m.slice(1).join(' '), 'RAD']
  }
  const app = await learnOperations(b, b.tests)
  assert.deepEqual(
    app.identity.operations.map((o) => o.channel),
    Array(4).fill('equation'),
  )
  const run = (op, left, right) =>
    app.tools.find((t) => t.name === 'desktop_' + op).run({ left, right })
  for (const [op, left, right, answer] of [
    ['add', '0', '0', '0'],
    ['subtract', '12', '34', '−22'],
    ['multiply', '29', '13', '377'],
    ['divide', '24', '3', '8'],
  ]) {
    assert.equal((await run(op, left, right)).text, answer)
    assert.equal((await app.tools[0].run({})).text, answer)
    assert.equal(app.exports[0].read().toString(), answer)
  }
  const count = b.logs.length
  await assert.rejects(run('divide', '13', '2'), /TASK_INPUT/)
  assert.equal(b.logs.length, count)
  assert.deepEqual(b.logs.at(-1), [...'24∕3='])
  const view = await b.read()
  for (const keys of ['24/3=', '24∕3', '48∕6='])
    assert.throws(() => equationResult(b.start, view, keys), /TASK_EQUATION/)
  for (const change of [
    (v) => v.calculation.path.push(2),
    (v) => (v.calculation.value = '≈ 8'),
    (v) => (v.calculation.value = '= 7'),
    (v) => (v.calculation.value = '= 8.0'),
    (v) => (v.controls.at(-1).selected = '24'),
    (v) => (v.controls.at(-1).value = '24∕3'),
    (v) => (v.controls[0].disabled = true),
    (v) => (v.lines[0] = '24 / 3'),
    (v) => (v.lines[1] = 'DEG'),
    (v) => v.lines.push('8'),
  ]) {
    const altered = structuredClone(view)
    change(altered)
    assert.throws(() => equationResult(b.start, altered), /TASK_EQUATION/)
  }
  assert.equal(equationDisplay({ ...b.start, calculation: undefined }), false)
  view.calculation.value = '= 7'
  await assert.rejects(app.tools[0].run({}), /TASK_CHANGED/)
  assert.equal(b.closed, true)
  assert.throws(() => app.exports[0].read(), /TASK_MISSING/)
})
