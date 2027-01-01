import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { automaticPreview, inspect, locate } from '../dist/live/desktop.js'
import { choiceActions, learnChoice, proposeChoice } from '../dist/live/desktop-choice.js'
import { proposeSettings } from '../dist/live/desktop-settings.js'
import { createLive } from '../dist/live/index.js'
import { desktopSource, hash } from '../dist/live/local.js'
import { describe } from '../dist/live/manifest.js'

const approval = hash('window')
const source = {
  type: 'desktop',
  file: '/Applications/App.app',
  digest: hash('source'),
  controls: [],
  trials: false,
}
const control = (role, label, i, parent = 3) => ({
  label,
  role,
  kind: role === 'BUTTON' || role === 'TOGGLE_BUTTON' ? 'press' : 'radio',
  disabled: false,
  identifier: '',
  path: [parent, i],
})
const view = (role = 'RADIO_BUTTON', options = ['Small', 'Medium', 'Large'], paired = false) => ({
  title: 'Layout',
  lines: paired ? ['30'] : ['Ready'],
  controls: [
    ...options.map((label, i) => ({ ...control(role, label, i), value: i === 1 })),
    ...(paired
      ? [control('BUTTON', 'Increase Scale', 1, 5), control('BUTTON', 'Decrease Scale', 0, 5)]
      : []),
    { ...control('BUTTON', 'Play', 1, 6), disabled: true },
  ],
})
const mixed = () => view('TOGGLE_BUTTON', ['Book View', 'Page View', 'Fit View'], true)
const plan = (v) => proposeChoice(v, approval, inspect(v))

test('a complete choice row shares one enum and cannot become independent switches', () => {
  for (const role of ['AXRadioButton', 'RADIO_BUTTON']) {
    const v = view(role)
    assert.equal(automaticPreview(v, approval, source).discovery.mode, 'choice')
    assert.equal(plan(v).tool, 'desktop_select_option')
    assert.equal(plan(v).initial, 'Medium')
    assert.equal(plan(v).stepper, undefined)
  }
  const v = mixed()
  assert.equal(plan(v).tool, 'desktop_select_view')
  assert.equal(plan(v).stepper.tool, 'desktop_set_scale')
  assert.equal(proposeSettings(v, approval, inspect(v)), null)
  assert.notEqual(plan(v).approval, proposeChoice(v, hash('other'), inspect(v)).approval)
  assert.notEqual(plan(v).approval, plan(v).stepper.approval)
  assert.equal(proposeChoice(v, approval, inspect(v).slice(1)), null)
  for (const f of [
    (v) => (v.menus = []),
    (v) => (v.controls[0].disabled = true),
    (v) => (v.controls[0].value = true),
    (v) => (v.controls[1].value = false),
    (v) => delete v.controls[2].value,
    (v) => (v.controls[1].groups = ['Format']),
    (v) => (v.controls[0].path = [3, 1]),
    (v) => (v.controls[0].label = 'PAGE View'),
    (v) => (v.controls[1].label = 'Page Size'),
    (v) => (v.controls[1].label = 'Save View'),
    (v) => (v.controls[1].label = 'Play View'),
    (v) => (v.controls[1].label = 'Private Password'),
    (v) => v.controls.push(...view().controls.slice(0, 3)),
  ]) {
    const changed = mixed()
    f(changed)
    assert.equal(plan(changed), null)
  }
  assert.equal(
    plan(
      view(
        'RADIO_BUTTON',
        Array.from({ length: 7 }, (_, i) => 'Size ' + i),
      ),
    ),
    null,
  )
})

test('choice approval cannot be mixed with a narrower grant or used for another source', async (t) => {
  const p = plan(mixed())
  const granted = {
    ...source,
    approval,
    selected: choiceActions(p),
    trials: true,
    choiceApproval: p.approval,
  }
  assert.ok(desktopSource.safeParse(granted).success)
  for (const changes of [
    { trials: false },
    { settingsApproval: approval },
    { stepperApproval: p.stepper.approval },
    { retainedFrom: approval },
    { approval: undefined },
    { selected: ['desktop_press_a'] },
    { menus: ['Edit'] },
    { controls: ['Other'] },
  ])
    assert.equal(desktopSource.safeParse({ ...granted, ...changes }).success, false)
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-choice-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const opts = { out: join(root, 'view'), confirmOpen: true, discoverChoice: true }
  const write = { approveChoice: p.approval, confirmTrials: true, confirmEdit: true }
  for (const change of [
    { auto: true },
    { discoverStepper: true },
    { discoverSettings: true },
    { menu: ['File'] },
    { endpoint: 'local' },
    { allowControl: ['Frame'] },
    { approveChoice: p.approval },
    { ...write, discoverChoice: false },
    { ...write, approveChoice: 'x' },
    { ...write, approveStepper: p.stepper.approval },
  ]) {
    await assert.rejects(
      createLive('desktop', '/missing', { ...opts, ...change }),
      /DESKTOP_(AUTO|CHOICE)_(SCOPE|APPROVAL)/,
    )
  }
  await assert.rejects(createLive('web', '/missing', opts), /DESKTOP_CHOICE_SCOPE/)
  assert.deepEqual(await readdir(root), [])
})

function session(start = mixed()) {
  const proposal = plan(start)
  const actions = choiceActions(proposal)
  const candidates = actions.map((name) => inspect(start).find((c) => c.name === name))
  const s = {
    start,
    current: structuredClone(start),
    actions,
    calls: [],
    resets: 0,
    closed: false,
    learn: (expected) => learnChoice(s, proposal, expected),
    read: async () => structuredClone(s.current),
    next: async () => {
      s.current = structuredClone(start)
      s.resets++
      return s.read()
    },
    close: async () => {
      s.closed = true
    },
    locate: (v, i) => locate(v, candidates[i].control),
    perform: async (before, c, value) => {
      assert.deepEqual(before, s.current)
      assert.equal(value, undefined)
      assert.equal(c.disabled, false)
      s.calls.push(c.label)
      if (c.role === 'BUTTON') {
        s.current.lines[0] = String(
          Number(before.lines[0]) + (c.label === 'Increase Scale' ? 2 : -2),
        )
      } else {
        assert.equal(c.value, false)
        for (const item of s.current.controls)
          if (item.role === c.role) item.value = item.label === c.label
      }
      s.after?.(c)
      const after = await s.read()
      s.drift?.()
      return { after, applied: true }
    },
  }
  return s
}

test('standalone native radio buttons publish only observed values and replay no trials on reconnect', async () => {
  const s = session(view('AXRadioButton'))
  const app = await s.learn()
  assert.deepEqual(s.calls, ['Small', 'Large', 'Medium', 'Small', 'Large', 'Medium'])
  assert.equal(s.resets, 1)
  assert.equal(app.identity.choiceEvidence.combined, undefined)
  assert.deepEqual(describe(app)[1].inputSchema.properties.value.enum, ['Small', 'Medium', 'Large'])
  const next = session(view('AXRadioButton'))
  const {
    tools: [read, select],
  } = await next.learn(app.identity)
  for (const input of [{ value: 'small' }, { value: 0 }, { value: 'Large', extra: false }, {}])
    await assert.rejects(select.run(input), /DESKTOP_INPUT/)
  assert.equal((await select.run({ value: 'Medium' })).applied, false)
  assert.deepEqual(next.calls, [])
  await select.run({ value: 'Small' })
  assert.equal((await read.run({})).text, 'Small')
  assert.deepEqual(next.calls, ['Small'])
})

test('mixed settings retain one full observed window across calls in either order', async () => {
  const s = session()
  const app = await s.learn()
  assert.equal(s.resets, 3)
  assert.deepEqual(s.current, s.start)
  assert.equal(s.calls.length, 30)
  const { states, combined } = app.identity.choiceEvidence
  assert.deepEqual(combined.slice(0, 2), states.slice(0, 2))
  assert.equal(combined[3], app.identity.stepperEvidence.states[1])
  assert.equal(combined[4], states[0])
  const n = session()
  const {
    tools: [read, select, scale],
  } = await n.learn(app.identity)
  assert.deepEqual(n.calls, [])
  assert.equal((await scale.run({ value: 34 })).text, 'Page View\n34')
  assert.equal((await select.run({ value: 'Fit View' })).text, 'Fit View\n34')
  assert.equal((await scale.run({ value: 28 })).text, 'Fit View\n28')
  assert.equal((await select.run({ value: 'Book View' })).text, 'Book View\n28')
  await assert.rejects(scale.run({ value: 29 }), /INPUT/)
  assert.equal((await read.run({})).text, 'Book View\n28')
  assert.equal(n.calls.length, 7)
  for (const change of [
    { combined: [...states] },
    { states: states.toReversed().slice(1) },
    { repeats: 1 },
  ]) {
    const other = session()
    await assert.rejects(
      other.learn({
        ...app.identity,
        choiceEvidence: { ...app.identity.choiceEvidence, ...change },
      }),
      /CHOICE_PROOF/,
    )
    assert.deepEqual(other.calls, [])
  }
})

test('a reset that only occurs in the mixed trial and a nonexclusive toggle prevent publication', async () => {
  const mixedOnly = session()
  mixedOnly.after = (c) => {
    if (c.label === 'Page View') mixedOnly.current.lines[0] = '30'
  }
  await assert.rejects(mixedOnly.learn(), /CHOICE_READBACK/)
  assert.equal(mixedOnly.calls.length, 22)
  const toggles = session(view())
  toggles.after = () => {
    toggles.current.controls[1].value = true
  }
  await assert.rejects(toggles.learn(), /CHOICE_READBACK/)
  assert.equal(toggles.calls.length, 1)
})

test('selection drift disarms both tools, without a retry after dispatch', async () => {
  const { identity } = await session().learn()
  for (const stage of ['before', 'after', 'readback']) {
    const s = session()
    const {
      tools: [read, select, scale],
    } = await s.learn(identity)
    const change = () => {
      s.current.lines[0] = '32'
    }
    if (stage === 'before') change()
    if (stage === 'after') s.after = change
    if (stage === 'readback') s.drift = change
    await assert.rejects(select.run({ value: 'Fit View' }), /CHOICE_(CHANGED|READBACK)/)
    assert.equal(s.closed, true)
    await assert.rejects(scale.run({ value: 32 }), /DESKTOP_SESSION/)
    await assert.rejects(read.run({}), /DESKTOP_SESSION/)
    assert.equal(s.calls.length, Number(stage !== 'before'))
  }
})
