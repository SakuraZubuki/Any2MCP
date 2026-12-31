import assert from 'node:assert/strict'
import test from 'node:test'
import { createLive } from '../dist/live/index.js'
import { learnDesktopEffects } from '../dist/live/desktop-effects.js'
import { desktopMode } from '../dist/live/manifest.js'
import { desktopSource } from '../dist/live/local.js'

// Deliberately no editor or calculator captions. All operations must be
// decided from the observed field, including the selection prerequisite.
function binding(kind = 'text', commands = ['finish']) {
  const actions = ['desktop_set_box', ...commands.map((n) => 'desktop_press_' + n)]
  const start = {
    title: 'Unseen app',
    lines: [],
    controls: [
      {
        kind,
        label: 'Box',
        disabled: false,
        value: kind === 'range' ? '10.0' : '',
        ...(kind === 'range' ? { min: 1, max: 100 } : {}),
      },
      ...commands.map((label) => ({ kind: 'press', label, disabled: label === 'locked' })),
      { kind: 'text', label: 'Other', disabled: false, value: 'never expose this' },
    ],
  }
  let view = start
  const b = {
    start,
    actions,
    calls: [],
    closed: false,
    resets: 0,
    locate: (v, i) => v.controls[i],
    readings: (v) => ({ [actions[0]]: v.controls[0].value }),
    next: async () => {
      b.resets++
      return (view = start)
    },
    read: async () => view,
    close: async () => {
      b.closed = true
    },
    change: (s) => 'observed ' + s,
    perform: async (before, c, value) => {
      assert.equal(before, view)
      assert.equal(c.disabled, false)
      b.calls.push([c.label, value])
      view = structuredClone(before)
      const f = view.controls[0]
      if (value !== undefined) f.value = String(value)
      else if (c.label.startsWith('mark')) f.selected = f.value
      else if (c.label === 'constant') f.value = 'fixed'
      else if (c.label === 'empty') f.value = ''
      else if (c.label === 'neighbor') view.controls.at(-1).value = 'unexpected'
      else if (c.label === 'finish' && (kind !== 'multiline' || f.selected === f.value)) {
        f.value = b.change(f.value)
        delete f.selected
      }
      return { after: view, applied: true }
    },
  }
  return b
}
const commands = ['finish', 'constant', 'locked', 'echo', 'empty']
const learn = async () => (await learnDesktopEffects(binding('text', commands))).identity

test('effect discovery filters constants, empty, disabled and unchanged actions and repeats in fresh instances', async () => {
  const identity = await learn()
  const { trials, operations } = identity.effects
  assert.equal(operations.length, 1)
  assert.deepEqual(operations[0].plan.steps, [
    { kind: 'value', tool: 'desktop_set_box', input: 'value' },
    { kind: 'fixed', tool: 'desktop_press_finish' },
  ])
  assert.equal(trials.filter((t) => t.path.at(-1) === 'desktop_press_finish').length, 6)
  assert.equal(new Set(operations[0].verification.challenges).size, 3)
  assert.doesNotMatch(JSON.stringify(identity), /never expose this|observed blue/)
  const b = binding('text', commands)
  const app = await learnDesktopEffects(b, identity)
  assert.equal(b.calls.length, 0)
  assert.equal(b.resets, 0)
  assert.deepEqual(
    app.tools.map((t) => t.name),
    ['desktop_read', 'desktop_effect_press_finish'],
  )
  const [read, apply] = app.tools
  for (const value of ['', 'bad\nvalue', 'a'.repeat(513), 15])
    await assert.rejects(apply.run({ value }), /TASK_INPUT/)
  await assert.rejects(apply.run({ value: 'a', extra: true }), /TASK_INPUT/)
  assert.equal(b.calls.length, 0)
  for (const value of ['Tree 32', '南 门']) {
    const output = await apply.run({ value })
    assert.equal(output.verification, 'repeat')
    assert.equal(output.text, 'observed ' + value)
    assert.equal((await read.run({})).text, output.text)
    assert.equal(app.exports[0].read().toString(), output.text)
  }
  assert.equal(b.resets, 5)
  assert.ok(b.calls.every(([c]) => ['Box', 'finish'].includes(c)))
  await app.close()
  assert.throws(() => app.exports[0].read(), /TASK_MISSING/)
})

test('only a demonstrated whole-document selection may precede a command', async () => {
  const b = binding('multiline', ['finish', 'mark'])
  const app = await learnDesktopEffects(b)
  assert.deepEqual(
    app.identity.effects.operations[0].plan.steps.map((s) => s.tool),
    [b.actions[0], b.actions[2], b.actions[1]],
  )
  const value = 'line one\nline two'
  assert.equal((await app.tools[1].run({ value })).text, 'observed ' + value)
  await app.close()
  await assert.rejects(
    learnDesktopEffects(binding('multiline', ['mark', 'mark2', 'finish'])),
    /EFFECT_AMBIGUOUS/,
  )
  await assert.rejects(learnDesktopEffects(binding('multiline', ['finish'])), /EFFECT_UNVERIFIED/)
  await assert.rejects(learnDesktopEffects(binding('text', ['neighbor'])), /TASK_CHANGED/)
  await assert.rejects(
    learnDesktopEffects(binding('text', ['constant', 'echo', 'empty', 'locked'])),
    /EFFECT_UNVERIFIED/,
  )
})

test('invalid trial evidence cannot cause an unapproved write on reconnect', async () => {
  const original = await learn()
  for (const change of [
    (x) => x.trials.pop(),
    (x) => x.trials.push(x.trials[0]),
    (x) => x.trials[0].path.push('desktop_press_anything'),
    (x) => (x.trials[0].states[0] = 'f'.repeat(64)),
    (x) => (x.trials[0].input = 'different'),
    (x) => (x.trials[0].output = 'f'.repeat(64)),
    (x) => (x.operations[0].channel = 'desktop_set_other'),
    (x) => x.operations[0].plan.steps.reverse(),
    (x) => (x.operations[0].name = 'desktop_effect_changed'),
  ]) {
    const expected = structuredClone(original)
    change(expected.effects)
    const b = binding('text', commands)
    await assert.rejects(learnDesktopEffects(b, expected), /EFFECT_|TASK_REPEAT/)
    assert.equal(b.calls.length, 0)
  }
})

test('a changed challenge stops before user input, no-op and divergent repeats invalidate the session', async () => {
  const identity = await learn()
  for (const mode of ['drift', 'unstable', 'fixed']) {
    const b = binding('text', commands)
    const app = await learnDesktopEffects(b, identity)
    let count = 0
    b.change = (s) => {
      if (mode === 'drift') return 'different'
      if (s !== 'client value') return 'observed ' + s
      return mode === 'fixed' ? s : 'result' + ++count
    }
    await assert.rejects(
      app.tools[1].run({ value: 'client value' }),
      mode === 'drift' ? /TASK_CHALLENGE/ : mode === 'fixed' ? /TASK_OUTPUT/ : /TASK_REPEAT/,
    )
    if (mode === 'drift') assert.ok(!b.calls.some(([, arg]) => arg === 'client value'))
    assert.ok(b.closed)
    assert.throws(() => app.exports[0].read(), /TASK_MISSING/)
    await assert.rejects(app.tools[0].run({}), /SESSION/)
  }
})

test('range controls reject invalid integers before touching an application', async () => {
  const b = binding('range')
  b.change = (s) => String(Number(s) + 1) + '.0'
  const app = await learnDesktopEffects(b)
  assert.equal(app.tools[1].direction, 'increase')
  const n = b.calls.length
  for (const value of ['0', '01', '101', '1.2', '9007199254740992', '1e2', '-0'])
    await assert.rejects(app.tools[1].run({ value }), /TASK_INPUT/)
  assert.equal(b.calls.length, n)
  assert.equal((await app.tools[1].run({ value: '41' })).text, '42.0')
  b.change = (s) => String(Number(s) - 1)
  await assert.rejects(app.tools[1].run({ value: '30' }), /TASK_RESULT/)
  assert.ok(b.closed)
  await app.close()
})

test('the field-effect grant must be scoped to a desktop and one discovery mode', async () => {
  const pin = 'a'.repeat(64)
  const selected = ['desktop_set_box', 'desktop_press_finish']
  const source = {
    type: 'desktop',
    file: '/test.app',
    digest: pin,
    approval: pin,
    trials: true,
    selected,
    controls: [],
    discoverEffects: true,
  }
  assert.equal(desktopMode(desktopSource.parse(source)), 'task')
  for (const changes of [
    { trials: false },
    { approval: undefined },
    { controls: ['Title'] },
    { selected: [selected[0]] },
    { operationApproval: pin },
  ])
    assert.equal(desktopSource.safeParse({ ...source, ...changes }).success, false)
  const options = {
    out: 'unused',
    confirmOpen: true,
    confirmEdit: true,
    confirmTrials: true,
    allowTool: selected,
    approveVisible: pin,
    discoverEffects: true,
  }
  for (const changes of [
    { discoverOperations: true },
    { learnText: true },
    { discoverText: true },
    { discoverTask: 'unused' },
    { approveTask: pin },
    { readOnly: true },
    { menus: true },
    { confirmTrials: false },
  ])
    await assert.rejects(
      createLive('desktop', 'missing.app', { ...options, ...changes }),
      /EFFECT_SCOPE|TEXT_SCOPE/,
    )
  await assert.rejects(createLive('web', 'missing.html', options), /EFFECT_SCOPE/)
})
