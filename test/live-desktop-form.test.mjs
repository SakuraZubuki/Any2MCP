import assert from 'node:assert/strict'
import test from 'node:test'
import { learnDesktopForm } from '../dist/live/desktop-form.js'

const channel = 'desktop_set_badge'
const triple = { warp: '0', scale: '255', pitch: '39' }

// Only the first fields and optional press are writable. The unselected
// neighbour updates on each assignment, even when the result waits for a press.
function binding(kinds = ['range', 'range', 'range'], press = false) {
  const fields = kinds.map((kind, i) => ({
    label: ['warp', 'scale', 'pitch', 'extra'][i],
    kind,
    disabled: false,
    ...(kind === 'range' ? { min: 0, max: 255, value: '0.0' } : { value: '' }),
  }))
  const actions = fields.map((f) => 'desktop_set_' + f.label)
  if (press) actions.push('desktop_press_go')
  const start = {
    title: 'Independent form',
    lines: [],
    controls: [
      ...fields,
      ...(press ? [{ label: 'Go', kind: 'press', disabled: true }] : []),
      { kind: 'text', label: 'Badge', disabled: false, value: '' },
      { kind: 'text', label: 'Linked', disabled: false, value: 'private neighbour' },
    ],
  }
  let view = start
  const b = {
    actions,
    start,
    passes: [],
    closed: false,
    close: async () => {
      b.closed = true
    },
    next: async () => {
      b.passes.push([])
      return (view = structuredClone(start))
    },
    read: async () => view,
    locate: (v, i) => v.controls[i],
    readings: (v) => ({ [channel]: v.controls.at(-2).value }),
    render: (values) => 'badge ' + values.join(' / '),
    perform: async (before, c, value) => {
      assert.equal(before, view)
      assert.equal(c.disabled, false)
      const i = before.controls.indexOf(c)
      assert.ok(i >= 0 && i < actions.length)
      b.passes.at(-1).push([c.label, value])
      view = structuredClone(before)
      const { controls } = view
      if (c.kind === 'press') assert.equal(value, undefined)
      else {
        assert.equal(typeof value, c.kind === 'range' ? 'number' : 'string')
        controls[i].value = c.kind === 'range' ? value + '.0' : value
      }
      const values = fields.map((_, j) => controls[j].value)
      controls.at(-1).value = 'linked ' + values.join(';')
      if (press) controls[fields.length].disabled = values.includes('')
      if (!press || c.kind === 'press') controls.at(-2).value = b.render(values)
      return { after: view, applied: true }
    },
  }
  return b
}

async function identity(b = binding()) {
  const app = await learnDesktopForm(b, channel)
  await app.close()
  return JSON.parse(JSON.stringify(app.identity))
}

test('a form isolates each input, staggers equal ranges and checks the last vector on first use', async () => {
  const probe = binding()
  const saved = await identity(probe)
  const { name, plan, trials } = saved.form
  assert.equal(name, 'desktop_form_badge')
  assert.deepEqual(plan, {
    steps: probe.actions.map((tool, i) => ({ kind: 'value', tool, input: Object.keys(triple)[i] })),
    digits: {},
  })
  assert.equal(trials.length, 10)
  assert.equal(probe.passes.length, 11)
  assert.equal(probe.passes.at(-1).length, 0)
  const baseline = trials[0].input
  assert.equal(new Set(Object.values(baseline)).size, 3)
  for (let i = 0; i < 5; i++) {
    const trial = trials[i * 2]
    assert.deepEqual(trial, trials[i * 2 + 1])
    assert.equal(trial.states.length, 4)
    assert.match(trial.output, /^[a-f0-9]{64}$/)
    assert.deepEqual(
      Object.keys(triple).filter((k) => baseline[k] !== trial.input[k]),
      i === 4 ? Object.keys(triple) : Object.keys(triple).slice(i - 1, i),
    )
    assert.deepEqual(
      probe.passes[i * 2],
      Object.entries(trial.input).map(([k, v]) => [k, Number(v)]),
    )
  }
  for (const key of Object.keys(triple))
    assert.equal(new Set(trials.map((t) => t.input[key])).size, 3)
  assert.doesNotMatch(JSON.stringify(saved), /private neighbour|linked |badge /)
  const b = binding()
  const app = await learnDesktopForm(b, channel, saved)
  assert.deepEqual(
    app.tools.map((t) => t.name),
    ['desktop_read', name],
  )
  const [read, run] = app.tools
  assert.equal((await read.run({})).text, '')
  assert.throws(() => app.exports[0].read(), /TASK_MISSING/)
  for (const warp of [
    null,
    0,
    '-0',
    '01',
    '2.0',
    '1e2',
    '',
    '5\n',
    '-1',
    '256',
    '9007199254740992',
  ])
    await assert.rejects(run.run({ ...triple, warp }), /TASK_INPUT/)
  for (const args of [{}, { ...triple, badge: 'arbitrary' }])
    await assert.rejects(run.run(args), /TASK_INPUT/)
  assert.deepEqual(b.passes, [])
  for (const args of [triple, { warp: '255', scale: '4', pitch: '0' }]) {
    const out = await run.run(args)
    assert.equal(out.verification, 'repeat')
    assert.equal(out.text, b.render(Object.values(args).map((n) => n + '.0')))
    assert.equal((await read.run({})).text, out.text)
    assert.equal(app.exports[0].read().toString(), out.text)
  }
  assert.equal(b.passes.length, 5)
  assert.deepEqual(b.passes[0], probe.passes.at(-2))
  await app.close()
  assert.throws(() => app.exports[0].read(), /TASK_MISSING/)
})

test('text and multiline fields with a last press support Unicode and safe, distinct fallback names', async () => {
  const b = binding(['text', 'multiline', 'range'], true)
  b.actions.splice(0, 3, 'desktop_set_2x', 'desktop_set_field_1', 'desktop_set_constructor')
  const app = await learnDesktopForm(b, channel)
  const tool = app.tools[1]
  assert.deepEqual(Object.keys(tool.inputSchema), ['field_2', 'field_1', 'field_3'])
  assert.deepEqual(app.identity.form.plan.steps.at(-1), { kind: 'fixed', tool: 'desktop_press_go' })
  const args = { field_2: '蓝', field_1: 'hello\n世界', field_3: '5' }
  for (const bad of [
    { field_2: 'x\ny' },
    { field_2: 'a'.repeat(513) },
    { field_1: '' },
    { field_1: 'a\0b' },
  ])
    await assert.rejects(tool.run({ ...args, ...bad }), /TASK_INPUT/)
  assert.equal((await tool.run(args)).text, 'badge 蓝 / hello\n世界 / 5.0')
  assert.deepEqual(b.passes.at(-1).at(-1), ['Go', undefined])
  await app.close()
})

test('form scope excludes result writes, unsupported controls and unapproved command sequences before any trial', async () => {
  for (const b of [
    binding([]),
    binding([], true),
    binding(['range', 'text', 'text', 'text']),
    binding(['menu']),
    binding(['press', 'text']),
  ])
    await assert.rejects(learnDesktopForm(b, channel), /FORM_SCOPE/)
  const b = binding()
  for (const target of ['line:0', b.actions[0], 'desktop_set_unknown'])
    await assert.rejects(learnDesktopForm(b, target), /FORM_SCOPE/)
  b.actions[1] = b.actions[0]
  await assert.rejects(learnDesktopForm(b, channel), /FORM_SCOPE/)
  assert.deepEqual(b.passes, [])
})

test('a form requires independent effects and rejects echoes while allowing non-monotonic results', async () => {
  const b = binding(['range'])
  for (const [render, error] of [
    [() => 'fixed', /FORM_UNVERIFIED/],
    [() => '', /TASK_OUTPUT/],
    [([x]) => x, /TASK_ECHO/],
    [([x]) => String(Number(x)), /TASK_ECHO/],
    [([x]) => Number(x).toFixed(3), /TASK_ECHO/],
  ]) {
    b.render = render
    await assert.rejects(learnDesktopForm(b, channel), error)
  }
  const ignored = binding()
  ignored.render = ([a, , c]) => a + '/' + c
  await assert.rejects(learnDesktopForm(ignored, channel), /FORM_UNVERIFIED/)
  b.render = ([x]) => String(Math.abs(150 - Number(x)))
  const app = await learnDesktopForm(b, channel)
  assert.equal((await app.tools[1].run({ warp: '75' })).text, '75')
  await app.close()
})

test('a final button must contribute to the selected result and is never retried', async () => {
  const b = binding(['text'], true)
  const original = b.perform
  b.perform = async (...args) => {
    const step = await original(...args)
    step.after.controls.at(-2).value = b.render([step.after.controls[0].value])
    if (args[1].kind === 'press') step.after.lines.push('unrelated feedback')
    return step
  }
  await assert.rejects(learnDesktopForm(b, channel), /FORM_UNVERIFIED/)
  assert.equal(b.passes.length, 1)
  assert.equal(b.passes[0].length, 2)
})

test('saved trials cannot change the plan, output channel, sample vectors or paired evidence on reconnect', async () => {
  const original = await identity()
  for (const change of [
    (f) => {
      f.plan.steps[0].tool = channel
    },
    (f) => {
      f.channel = 'desktop_set_unrelated'
    },
    (f) => {
      f.trials.pop()
    },
    (f) => {
      f.trials[0].input.warp = '1'
    },
    (f) => {
      f.trials[0].states[0] = '0'.repeat(64)
    },
    (f) => {
      f.trials[1].states[1] = '0'.repeat(64)
    },
    (f) => {
      f.trials[5].output = f.trials[4].output = f.trials[0].output
    },
  ]) {
    const saved = structuredClone(original)
    change(saved.form)
    const b = binding()
    await assert.rejects(learnDesktopForm(b, channel, saved), /FORM_|TASK_REPEAT/)
    assert.deepEqual(b.passes, [])
  }
})

test('challenge drift, stale assignments, independent read changes and inconsistent repeated states fail closed', async () => {
  const saved = await identity()
  for (const [mode, error, count] of [
    ['challenge', /TASK_CHALLENGE/, 1],
    ['known', /TASK_RESULT/, 2],
    ['empty', /TASK_OUTPUT/, 2],
    ['rewrite', /TASK_VALUE/, 2],
    ['drift', /TASK_CHANGED/, 2],
    ['repeat', /TASK_REPEAT/, 3],
  ]) {
    const b = binding()
    const original = b.perform
    b.perform = async (...args) => {
      const step = await original(...args)
      if (args[1].label !== 'pitch') return step
      if (mode === 'challenge') step.after.controls.at(-2).value = 'stale'
      if (b.passes.length === 2 && mode === 'known') step.after.controls.at(-2).value = 'stale'
      if (b.passes.length === 2 && mode === 'empty') step.after.controls.at(-2).value = ''
      if (b.passes.length === 2 && mode === 'rewrite') step.after.controls[0].value = '47.0'
      if (b.passes.length === 2 && mode === 'drift')
        b.read = async () => ({ ...step.after, title: 'changed' })
      if (b.passes.length === 3 && mode === 'repeat') step.after.lines.push('changed')
      return step
    }
    const app = await learnDesktopForm(b, channel, saved)
    const args = mode === 'known' ? saved.form.trials[0].input : triple
    await assert.rejects(app.tools[1].run(args), error)
    assert.equal(b.passes.length, count)
    assert.ok(b.closed)
    assert.throws(() => app.exports[0].read(), /TASK_MISSING/)
  }
})
