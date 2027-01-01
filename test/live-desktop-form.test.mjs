import assert from 'node:assert/strict'
import test from 'node:test'
import { effectSamples } from '../dist/live/desktop-effect-samples.js'
import { probeFields } from '../dist/live/desktop-field-probes.js'
import { discoverFields } from '../dist/live/desktop-fields.js'
import { learnDesktopForm } from '../dist/live/desktop-form.js'
import { inventory } from '../dist/live/desktop-suggestions.js'
import { inspect } from '../dist/live/desktop.js'
import { hash } from '../dist/live/local.js'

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

function fieldProbe(kinds = ['range', 'range']) {
  const b = binding(kinds)
  b.start.controls.forEach((c, i) =>
    Object.assign(c, {
      identifier: '',
      path: [i],
      role: c.kind === 'range' ? 'SPIN_BUTTON' : 'TEXT',
    }),
  )
  const outputs = b.start.controls.map(({ label }) => ({
    name: 'desktop_set_' + label.toLowerCase(),
    title: label,
  }))
  const inputs = kinds.map((_, i) => ({
    ...outputs[i],
    samples: effectSamples(b.start.controls[i]),
  }))
  b.readings = (view) =>
    Object.fromEntries(view.controls.map((c) => ['desktop_set_' + c.label.toLowerCase(), c.value]))
  return { b, inputs, outputs, run: () => probeFields(b, inputs, outputs) }
}

test('field probes reverse the second pass, rotate past coupled values and record only first runs', async () => {
  const { b, inputs, outputs, run } = fieldProbe()
  const [warp, scale, badge, linked] = outputs.map((f) => f.name)
  const perform = b.perform
  b.perform = async (v, c, value) => {
    const step = await perform(v, c, value)
    const fields = step.after.controls
    // The first write sets Scale to its next sample. In the final round,
    // changing the display precision of zero must not count as a change.
    fields[c.label === 'warp' ? 1 : 0].value =
      c.label === 'scale' ? String(value) : value === 64 ? '128.0' : '0.000'
    fields[2].value = value + '.00'
    step.after.lines = ['internal feedback ' + value]
    return step
  }
  const result = await run()
  assert.equal(result.repeats, 2)
  const { trials } = result
  assert.deepEqual(
    trials.map((t) => [t.tool, t.input]),
    [
      [warp, '64'],
      [scale, '191'],
      [scale, '191'],
      [warp, '128'],
      [warp, '191'],
      [scale, '64'],
    ],
  )
  assert.deepEqual(trials[0].changed, [scale, badge, linked])
  assert.deepEqual(trials[0].echoes, [badge])
  assert.deepEqual(trials[1].echoes, [warp, badge])
  assert.deepEqual(trials[4].changed, [badge, linked])
  assert.deepEqual(inputs[1].samples, ['64', '128', '191'])
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(b.passes[2 * i], b.passes[2 * i + 1])
    assert.equal(trials[2 * i].before, hash(JSON.stringify(b.start)))
    assert.equal(trials[2 * i].after, trials[2 * i + 1].before)
  }
  assert.equal(b.passes.length, 7)
  assert.deepEqual(await b.read(), b.start)
  assert.doesNotMatch(JSON.stringify(result), /feedback|neighbour|linked |Independent form/)
})

test('a conditionally inactive field is tried later with the same budget and verified twice', async () => {
  const { b } = fieldProbe()
  const [first, second] = b.actions
  const perform = b.perform
  b.perform = async (before, c, value) => {
    const result = await perform(before, c, value)
    const fields = result.after.controls
    fields[2].value = Number(fields[1].value)
      ? b.render(fields.slice(0, 2).map((f) => f.value))
      : ''
    fields[3].value = before.controls[3].value
    return result
  }
  const { fieldProposal } = await discover(b)
  assert.deepEqual(b.passes, [])
  const { fieldEvidence, suggestions } = await discover(b, fieldProposal.approval)
  const { trials } = fieldEvidence
  assert.deepEqual(
    trials.map((t) => t.tool),
    [first, second, second, first, second, first],
  )
  assert.deepEqual(trials[0].changed, [])
  assert.deepEqual(trials[3].changed, [channel])
  assert.deepEqual(trials[5].changed, [channel])
  assert.notEqual(trials[3].input, trials[5].input)
  assert.equal(b.passes.flat().length, 12)
  for (const i of [0, 2, 4]) assert.deepEqual(b.passes[i], b.passes[i + 1])
  assert.deepEqual(
    suggestions.plans.map((p) => p.tools),
    [[first, second].sort()],
  )
})

test('field probes preserve multiline samples and distinguish text mirrors from transformations', async () => {
  const { b, inputs, outputs, run } = fieldProbe(['text', 'multiline'])
  const original = b.perform
  b.perform = async (...args) => {
    const step = await original(...args)
    step.after.controls[2].value = args[2]
    return step
  }
  const { trials } = await run()
  for (const [i, t] of trials.entries()) {
    assert.deepEqual(t.changed, [channel, outputs[3].name])
    assert.deepEqual(t.echoes, [channel])
    const index = b.actions.indexOf(t.tool)
    assert.equal(t.input, inputs[index].samples[(index + Math.floor(i / 2)) % 3])
    assert.equal(t.input.includes('\n'), index === 1)
  }
})

function mirroredProbe(mode) {
  const env = fieldProbe()
  const { b } = env
  const text = { label: 'Text', kind: 'text', role: 'TEXT', disabled: false, identifier: '' }
  b.start.controls[0].value = '255.0'
  b.start.controls.splice(
    2,
    0,
    { ...text, path: [10], value: mode === 'old' ? '255.0' : '255' },
    { ...text, path: [11], value: 'other' },
  )
  if (mode === 'unique') b.start.controls[3].label = 'Other'
  if (mode === 'kind') b.start.controls[3].kind = 'multiline'
  const perform = b.perform
  b.perform = async (view, c, value) => {
    const step = await perform(view, c, value)
    const mirror = step.after.controls[2]
    if (c.label === 'warp' || mode === 'other input') mirror.value = String(value)
    if (mode === 'prefix') mirror.value = '0' + value
    if (mode === 'suffix') mirror.value += '.0'
    if (mode === 'layout') mirror.path = [12]
    if (mode === 'extra') step.after.controls[3].value = 'modified'
    return step
  }
  return env
}

test('duplicate text displays may mirror only the exact previous and next range integers', async () => {
  const { b, run } = mirroredProbe()
  const { trials } = await run()
  assert.equal(trials.length, 6)
  for (const t of trials) {
    assert.ok(b.actions.includes(t.tool))
    assert.deepEqual(t.changed, [channel, 'desktop_set_linked'])
    assert.deepEqual(t.echoes, [])
  }
  for (const mode of [
    'unique',
    'kind',
    'old',
    'prefix',
    'suffix',
    'layout',
    'extra',
    'other input',
  ]) {
    const bad = mirroredProbe(mode)
    await assert.rejects(bad.run(), /FIELD_CHANGED/, mode)
    assert.equal(bad.b.passes.flat().length, mode === 'other input' ? 2 : 1)
  }
  const hidden = mirroredProbe()
  hidden.outputs.push({ name: 'desktop_set_text', title: 'Text' })
  await assert.rejects(hidden.run(), /FIELD_SCOPE/)
  assert.deepEqual(hidden.b.passes, [])
})

function discover(b, grant) {
  const candidates = inspect(b.start)
  const pool = inventory(
    candidates,
    candidates.filter((c) => b.actions.includes(c.name)),
  )
  // Hold the window grant constant to exercise the field scope's own binding.
  return discoverFields(b, hash('window'), candidates, pool, grant)
}

test('only explicit field approval lets duplicate displays change without becoming tools or results', async () => {
  const { b, inputs, outputs } = mirroredProbe('extra')
  const pair = b.start.controls.slice(2, 4)
  pair.forEach((c) => (c.groups = ['Preview']))
  const { fieldProposal: proposal } = await discover(b)
  assert.deepEqual(proposal, {
    approval: proposal.approval,
    inputs,
    outputs,
    passive: [{ title: 'Preview › Text', count: 2 }],
  })
  pair[1].value = ''
  const { fieldProposal: plain } = await discover(b)
  assert.equal(plain.passive, undefined)
  assert.notEqual(plain.approval, proposal.approval)
  await assert.rejects(discover(b, proposal.approval), /FIELDS_APPROVAL/)
  pair[1].value = 'private display'
  await assert.rejects(discover(b, plain.approval), /FIELDS_APPROVAL/)
  assert.deepEqual(b.passes, [])
  const report = await discover(b, proposal.approval)
  assert.doesNotMatch(JSON.stringify(report), /private display|modified|desktop_set_text/)
  assert.equal(report.fieldEvidence.trials.length, 6)
  for (const t of report.fieldEvidence.trials) {
    assert.deepEqual(t.changed, [channel, 'desktop_set_linked'])
    assert.deepEqual(t.echoes, [])
  }
})

test('passive approval requires the exact complete safe group and counts every observed slot', async () => {
  const passive = [{ title: 'Text', count: 2 }]
  for (const alter of [
    ([c]) => (c.value = '  '),
    ([c]) => (c.selected = c.value),
    ([c]) => (c.kind = 'multiline'),
    (pair) => pair.forEach((c) => (c.groups = ['Password'])),
    ([a, b]) => {
      a.label = 'Preview › Text'
      b.groups = ['Preview']
    },
    ([a, b]) => {
      a.label = 'Café'
      b.label = 'Cafe\u0301'
    },
  ]) {
    const { b, inputs, outputs } = mirroredProbe()
    alter(b.start.controls.slice(2, 4))
    assert.equal((await discover(b)).fieldProposal.passive, undefined)
    await assert.rejects(probeFields(b, inputs, outputs, passive), /FIELD_SCOPE/)
    assert.deepEqual(b.passes, [])
  }
  const { b, inputs, outputs } = mirroredProbe()
  for (const scope of [
    [],
    [...passive, ...passive],
    [{ title: 'Text', count: 3 }],
    [{ title: 'Other', count: 2 }],
  ])
    await assert.rejects(probeFields(b, inputs, outputs, scope), /FIELD_SCOPE/)
  const add = () =>
    b.start.controls.splice(2, 0, { ...b.start.controls[2], path: [b.start.controls.length + 20] })
  while (b.start.controls.length < 16) add()
  assert.deepEqual((await discover(b)).fieldProposal.passive, [{ title: 'Text', count: 12 }])
  add()
  assert.equal((await discover(b)).fieldProposal, null)
  await assert.rejects(
    probeFields(b, inputs, outputs, [{ title: 'Text', count: 13 }]),
    /FIELD_SCOPE/,
  )
  assert.deepEqual(b.passes, [])
})

test('passive scope preserves layout and replay checks, and empty siblings keep exact mirrors', async () => {
  const blank = mirroredProbe()
  blank.b.start.controls[3].value = ''
  await blank.run()
  const extra = mirroredProbe('extra')
  extra.b.start.controls[3].value = ''
  await assert.rejects(extra.run(), /FIELD_CHANGED/)
  for (const mode of ['layout', 'repeat']) {
    const { b } = mirroredProbe(mode)
    const { fieldProposal } = await discover(b)
    const perform = b.perform
    b.perform = async (...args) => {
      const step = await perform(...args)
      if (b.passes.length === 2) step.after.controls[3].value = 'drift'
      return step
    }
    await assert.rejects(
      discover(b, fieldProposal.approval),
      mode === 'layout' ? /FIELD_CHANGED/ : /FIELD_REPEAT/,
    )
  }
})

test('field probes reject unapproved identities, inputs and samples before any writes', async () => {
  for (const alter of [
    ({ b }) => b.actions.reverse(),
    ({ outputs }) => outputs.shift(),
    ({ outputs }) => outputs.push(outputs[0]),
    ({ inputs }) => inputs[0].samples.reverse(),
    ({ inputs }) => {
      inputs[1].title = 'Badge'
    },
    ({ outputs }) => {
      outputs[2].name = 'desktop_set_absent'
    },
    ({ b }) => {
      b.locate = (v) => v.controls[1]
    },
  ]) {
    const env = fieldProbe()
    alter(env)
    await assert.rejects(env.run(), /FIELD_SCOPE/)
    assert.deepEqual(env.b.passes, [])
  }
})

test('field probes stop immediately on unauthorized changes, unstable reads and repetition drift', async () => {
  for (const [mode, error, count] of [
    ['unapproved', /FIELD_CHANGED/, 1],
    ['title', /FIELD_CHANGED/, 1],
    ['disabled', /FIELD_CHANGED/, 1],
    ['stale', /FIELD_VALUE/, 1],
    ['rejected', /FIELD_VALUE/, 1],
    ['read', /FIELD_READBACK/, 1],
    ['repeat', /FIELD_REPEAT/, 3],
    ['reset', /FIELD_RESET/, 12],
  ]) {
    const { b, outputs, run } = fieldProbe()
    if (mode === 'unapproved') outputs.pop()
    const perform = b.perform,
      next = b.next
    b.perform = async (...args) => {
      const step = await perform(...args)
      if (mode === 'title') step.after.title = 'new window'
      if (mode === 'disabled') step.after.controls[1].disabled = true
      if (mode === 'stale') step.after.controls[0].value = '0'
      if (mode === 'rejected') step.applied = false
      if (mode === 'read') b.read = async () => ({ ...step.after, lines: ['unstable'] })
      if (mode === 'repeat' && b.passes.length === 2) step.after.lines.push('different')
      return step
    }
    b.next = async () => {
      const view = await next()
      if (mode === 'reset' && b.passes.length === 7) view.lines.push('not reset')
      return view
    }
    await assert.rejects(run(), error)
    assert.equal(b.passes.flat().length, count)
  }
})
