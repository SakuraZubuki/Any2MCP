import assert from 'node:assert/strict'
import test from 'node:test'
import { learnDesktopBatch } from '../dist/live/desktop-batch.js'
import { inspect, locate } from '../dist/live/desktop.js'
import { effectName } from '../dist/live/desktop-effects.js'
import { keypadPlans } from '../dist/live/desktop-operations.js'
import { hash } from '../dist/live/local.js'

const note = 'desktop_set_note'
const badge = 'desktop_set_badge'
const select = 'desktop_menu_edit_select'
const upper = 'desktop_menu_edit_upper'
const effect = (tools) => ({ kind: 'effect', tools, name: effectName(tools.at(-1)) })
const form = (...fields) => ({
  kind: 'form',
  name: 'desktop_form_badge_from_' + fields.join('_'),
  tools: fields.map((f) => 'desktop_set_' + f),
  result: badge,
})
const mixed = [form('rate', 'scale'), effect([note, select, upper]), form('scale')]

// Deliberately order the controls differently from the grants. Two forms
// share their result and one input. Both menus operate on a third field.
function device() {
  const start = {
    title: 'Desk',
    lines: [],
    controls: [
      { kind: 'multiline', role: 'TEXT', label: 'Note', value: '' },
      { kind: 'text', role: 'ENTRY', label: 'Badge', value: '' },
      ...['Scale', 'Rate'].map((label) => ({
        kind: 'range',
        role: 'SPIN_BUTTON',
        label,
        value: '0',
        min: 0,
        max: 30,
      })),
      ...['Upper', 'Select', 'Ignore', 'Lower'].map((label) => ({
        kind: 'menu',
        role: 'MENU_ITEM',
        groups: ['Edit'],
        label,
      })),
      ...[...'0123456789+=×÷'].map((label) => ({ kind: 'press', label, role: 'PUSH_BUTTON' })),
    ].map((c, i) => ({ path: [i], identifier: '', disabled: false, ...c })),
  }
  const candidates = inspect(start)
  const find = (v, name) => locate(v, candidates.find((c) => c.name === name).control)
  let view = start
  const b = {
    start,
    candidates,
    closed: false,
    calls: [],
    resets: 0,
    next: async () => {
      b.resets++
      return (view = structuredClone(start))
    },
    close: async () => {
      b.closed = true
    },
    read: async () => view,
    locate: (v, i) => find(v, b.actions[i]),
    readings: (v) => ({
      [note]: find(v, note).value,
      [badge]: find(v, badge).value,
      'line:0': v.lines[0] ?? '',
    }),
    upper: (s) => s.toUpperCase(),
    perform: async (before, c, value) => {
      assert.equal(before, view)
      b.calls.push([c.label, value])
      view = structuredClone(before)
      const editor = find(view, note)
      if (c.kind === 'range') {
        view.controls[c.path[0]].value = String(value)
        find(view, badge).value = view.controls
          .slice(2, 4)
          .map((f) => f.value)
          .join('×')
      } else if (c.kind === 'multiline') editor.value = value
      else if (c.kind === 'menu') {
        if (c.label === 'Select') editor.selected = editor.value
        if (c.label === 'Upper') editor.value = b.upper(editor.value)
        if (c.label === 'Lower') editor.value = editor.value.toLowerCase()
        if (c.label !== 'Select') delete editor.selected
      } else {
        const expression = (view.lines[0] ?? '') + c.label
        const m = /^(\d+)([+×÷])(\d+)=$/.exec(expression)
        if (m) {
          const x = Number(m[1]),
            y = Number(m[3])
          view.lines = [String(m[2] === '+' ? x + y : m[2] === '×' ? x * y : x / y)]
        } else view.lines = [expression]
      }
      return { after: view, applied: true }
    },
  }
  return b
}

function learn(b, plans = mixed, expected) {
  b.actions = [...new Set(plans.flatMap((p) => p.tools))]
  return learnDesktopBatch(b, plans, b.candidates, expected)
}
async function snapshot(plans = mixed) {
  const app = await learn(device(), plans)
  await app.close()
  return JSON.parse(JSON.stringify(app.identity))
}

test('approved forms and a menu share a single reader, export and session with independent challenges', async () => {
  const saved = await snapshot()
  assert.deepEqual(
    saved.batch.map((i) => Object.keys(i)),
    [['form'], ['effects'], ['form']],
  )
  assert.equal(saved.batch[0].form.name, mixed[0].name)
  assert.equal(saved.batch[2].form.name, mixed[2].name)
  const b = device()
  const app = await learn(b, mixed, saved)
  assert.deepEqual(
    app.tools.map((t) => t.name),
    ['desktop_read', ...mixed.map((p) => p.name)],
  )
  const [read, pair, title, solo] = app.tools
  const [file] = app.exports
  assert.equal((await read.run({})).text, '')
  assert.throws(() => file.read(), /TASK_MISSING/)
  for (const args of [{ scale: '31' }, { scale: '3', rate: '2' }, { scale: 5 }])
    await assert.rejects(solo.run(args), /TASK_INPUT/)
  assert.equal(b.resets, 0)
  assert.deepEqual(b.calls, [])
  for (const [tool, input, expected, channel, count] of [
    [pair, { scale: '3', rate: '17' }, '3×17', badge, 3],
    [title, { value: 'east\n西' }, 'EAST\n西', note, 6],
    [solo, { scale: '11' }, '11×0', badge, 9],
    [title, { value: 'south' }, 'SOUTH', note, 11],
    [pair, { scale: '1', rate: '0' }, '1×0', badge, 13],
  ]) {
    const out = await tool.run(input)
    assert.equal(out.text, expected)
    assert.equal(out.verification, 'repeat')
    assert.equal(b.resets, count)
    assert.equal((await read.run({})).controls[0].label, channel)
    assert.equal((await read.run({})).text, expected)
    assert.equal(out.document.sha256, hash(expected))
    assert.equal(file.read().toString(), expected)
  }
  await app.close()
  assert.throws(() => file.read(), /TASK_MISSING/)
})

test('each calculator task uses exactly its own operator and shared digits with an explicit last key', async () => {
  const b = device()
  const plans = keypadPlans(b.candidates)
    .filter((p) => p.name !== 'desktop_multiply')
    .map(({ name, tools }) => ({ kind: 'keypad', name, tools }))
  const saved = await snapshot(plans)
  const app = await learn(b, plans, saved)
  const [read, add, divide] = app.tools
  assert.deepEqual(
    app.tools.map((t) => t.name),
    ['desktop_read', 'desktop_add', 'desktop_divide'],
  )
  assert.ok(saved.batch.every((i) => i.operations.length === 1))
  for (const right of ['0', '5', '0002', '1234567'])
    await assert.rejects(divide.run({ left: '24', right }), /TASK_INPUT/)
  assert.deepEqual(b.calls, [])
  assert.equal((await divide.run({ left: '24', right: '8' })).text, '3')
  assert.equal((await add.run({ left: '51', right: '9' })).text, '60')
  assert.equal(b.calls.map(([key]) => key).join(''), '24÷8=51+9=')
  assert.equal((await read.run({})).text, '60')
  assert.equal(app.exports[0].read().toString(), '60')
  await app.close()
})

test('a malformed subproof, missing task or reordered evidence cannot cause fresh trials', async () => {
  const original = await snapshot()
  for (const alter of [
    (rows) => rows.pop(),
    (rows) => rows.reverse(),
    (rows) => rows.fill(null, 1, 2),
    (rows) => rows[0].form.trials.pop(),
    (rows) => rows[1].effects.operations[0].plan.steps.pop(),
    (rows) => Object.assign(rows[2], { unapproved: true }),
  ]) {
    const b = device()
    const prior = structuredClone(original)
    alter(prior.batch)
    await assert.rejects(learn(b, mixed, prior), /PROOF/)
    assert.equal(b.resets, 0)
    assert.deepEqual(b.calls, [])
  }
})

test('the batch refuses extra grants, ambiguous aliases and keypad substitutions before calibration', async () => {
  const b = device()
  const [addition] = keypadPlans(b.candidates)
  b.actions = [...new Set(mixed.flatMap((p) => p.tools)), 'desktop_menu_edit_ignore']
  await assert.rejects(learnDesktopBatch(b, mixed, b.candidates), /BATCH_SCOPE/)
  for (const plans of [
    [mixed[0], mixed[0]],
    [mixed[0], { ...mixed[1], name: 'desktop_effect_unrelated' }],
    [{ kind: 'keypad', tools: addition.tools, name: 'desktop_divide' }],
    [{ kind: 'keypad', tools: addition.tools.toReversed(), name: addition.name }],
  ])
    await assert.rejects(learn(b, plans), /BATCH_SCOPE/)
  assert.equal(b.resets, 0)
})

test('an effect must verify the whole ordered path as a single transformation', async () => {
  for (const middle of ['ignore', 'lower']) {
    await assert.rejects(
      learn(device(), [effect([note, 'desktop_menu_edit_' + middle, upper])]),
      /BATCH_UNVERIFIED/,
    )
  }
  await assert.rejects(learn(device(), [effect([note, select])]), /EFFECT_UNVERIFIED/)
})

test('a failed first challenge for another task erases the previous result and closes all tools', async () => {
  const b = device()
  const app = await learn(b, mixed, await snapshot())
  const [read, pair, title] = app.tools
  await pair.run({ scale: '2', rate: '3' })
  b.upper = () => 'different'
  await assert.rejects(title.run({ value: 'client text' }), /TASK_CHALLENGE/)
  assert.ok(!b.calls.some(([, v]) => v === 'client text'))
  assert.ok(b.closed)
  assert.throws(() => app.exports[0].read(), /TASK_MISSING/)
  await assert.rejects(read.run({}), /SESSION/)
  await assert.rejects(pair.run({ scale: '3', rate: '4' }), /SESSION/)
})
