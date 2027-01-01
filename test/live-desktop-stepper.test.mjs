import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { automaticPreview, inspect, locate } from '../dist/live/desktop.js'
import { learnStepper, proposeStepper } from '../dist/live/desktop-stepper.js'
import { createLive } from '../dist/live/index.js'
import { desktopSource, hash } from '../dist/live/local.js'
import { describe } from '../dist/live/manifest.js'

const window = hash('window')
const source = {
  type: 'desktop',
  file: '/Applications/App.app',
  digest: hash('source'),
  controls: [],
  trials: false,
}
const button = (label, pos) => ({
  kind: 'press',
  role: 'BUTTON',
  label,
  path: [2, pos],
  identifier: '',
  disabled: false,
})
const view = (name = 'Quantity') => ({
  title: 'Count',
  lines: ['Ready', '10'],
  controls: [
    button('Decrease ' + name, 0),
    button('Increase ' + name, 1),
    { ...button('Play', 2), disabled: true },
  ],
})
const propose = (v) => proposeStepper(v, window, inspect(v))
const plan = propose(view())
const selected = [plan.increase.name, plan.decrease.name]

test('stepper discovery requires a single unambiguous pair and a canonical reading', () => {
  const v = view()
  assert.equal(automaticPreview(v, window, source).discovery.mode, 'stepper')
  assert.equal(plan.tool, 'desktop_set_quantity')
  assert.equal(propose(view('Page Size')).tool, 'desktop_set_page_size')
  assert.notEqual(proposeStepper(v, hash('new'), inspect(v)).approval, plan.approval)
  for (const lines of [
    [],
    ['Ready'],
    ['1', '2'],
    ['8', 'Version 1'],
    ['01'],
    ['+1'],
    ['-0'],
    ['2.5'],
    ['9007199254740992'],
  ])
    assert.equal(propose({ ...v, lines }), null)
  for (const title of ['File', 'Account', 'Password', 'Tax…', 'a', 'x'.repeat(33)])
    assert.equal(propose(view(title)), null)
  assert.equal(propose({ ...v, menus: [] }), null)
  const [down, up] = v.controls
  for (const change of [
    { disabled: true },
    { role: 'TOGGLE_BUTTON' },
    { value: false },
    { groups: ['Edit'] },
    { path: [4, 1] },
    { path: [2, 0] },
    { label: 'Increase Other' },
  ])
    assert.equal(propose({ ...v, controls: [down, { ...up, ...change }] }), null)
  for (const extra of [
    button(up.label, 4),
    button('Decrease Other', 5),
    { ...button('Quantity', 6), kind: 'range' },
  ])
    assert.equal(propose({ ...v, controls: v.controls.concat(extra) }), null)
})

test('stepper authorization is exclusive and needs both confirmations before opening', async (t) => {
  const granted = {
    ...source,
    approval: window,
    selected,
    trials: true,
    stepperApproval: plan.approval,
  }
  assert.ok(desktopSource.safeParse(granted).success)
  for (const change of [
    { selected: selected.slice(1) },
    { selected: [...selected, 'desktop_press_play'] },
    { approval: undefined },
    { trials: false },
    { settingsApproval: window },
    { retainedFrom: window },
    { menus: ['Edit'] },
    { operationApproval: window },
  ])
    assert.equal(desktopSource.safeParse({ ...granted, ...change }).success, false)
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-stepper-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { out: join(root, 'view'), confirmOpen: true, discoverStepper: true }
  for (const change of [
    { auto: true },
    { readOnly: true },
    { menu: ['Edit'] },
    { discoverSettings: true },
    { discoverFields: true },
    { model: 'local' },
    { approveVisible: window },
    { confirmEdit: true },
    { confirmTrials: true },
    { approveStepper: plan.approval },
    { approveStepper: 'x', confirmEdit: true, confirmTrials: true },
  ]) {
    await assert.rejects(
      createLive('desktop', '/missing', { ...options, ...change }),
      /DESKTOP_(AUTO|STEPPER)_(SCOPE|APPROVAL)/,
    )
  }
  await assert.rejects(createLive('web', '/missing', options), /DESKTOP_STEPPER_SCOPE/)
  assert.deepEqual(await readdir(root), [])
})

function session(step = 2) {
  const start = view()
  const chosen = selected.map((name) => inspect(start).find((c) => c.name === name))
  const s = {
    start,
    actions: selected,
    current: view(),
    calls: [],
    resets: 0,
    closed: false,
    step,
    locate: (v, i) => locate(v, chosen[i].control),
    close: async () => {
      s.closed = true
    },
    next: async () => {
      s.resets++
      s.current = view()
      return s.read()
    },
    read: async () => structuredClone(s.current),
    perform: async (before, c, value) => {
      assert.equal(value, undefined)
      assert.deepEqual(s.current, before)
      const pos = before.controls.indexOf(c)
      assert.ok(pos === 0 || pos === 1)
      s.calls.push(pos)
      s.current.lines[1] = String(Number(before.lines[1]) + (pos === 1 ? s.step : -s.step))
      s.adjust?.()
      return { applied: true, after: await s.read() }
    },
  }
  return s
}

test('two reversible trajectories learn a bounded grid, with no calibration on reconnect', async () => {
  const trial = session(3)
  const initial = await learnStepper(trial, plan)
  const cycle = [1, 1, 0, 0, 0, 0, 1, 1]
  assert.deepEqual(trial.calls, [...cycle, ...cycle])
  assert.equal(trial.resets, 1)
  assert.deepEqual(trial.current, trial.start)
  const { states, ...evidence } = initial.identity.stepperEvidence
  assert.deepEqual(evidence, { step: 3, min: -26, max: 46, repeats: 2 })
  assert.deepEqual(
    states,
    [10, 13, 16, 13, 10, 7, 4, 7, 10].map((n) =>
      hash(JSON.stringify({ ...view(), lines: ['Ready', String(n)] })),
    ),
  )
  const s = session(3)
  const { tools } = await learnStepper(s, plan, initial.identity)
  assert.deepEqual(
    tools.map((t) => t.name),
    ['desktop_read', plan.tool],
  )
  assert.deepEqual(s.calls, [])
  const [read, set] = tools
  const values = Array.from({ length: 25 }, (_, i) => i * 3 - 26)
  assert.deepEqual(describe({ tools })[1].inputSchema.properties.value.enum, values)
  for (const args of [
    { value: 11 },
    { value: -29 },
    { value: 49 },
    { value: 13, more: 1 },
    { value: '13' },
    {},
  ])
    await assert.rejects(set.run(args), /DESKTOP_INPUT/)
  assert.equal((await set.run({ value: 10 })).applied, false)
  assert.deepEqual(s.calls, [])
  for (const n of [-26, 46]) {
    assert.equal((await set.run({ value: n })).applied, true)
    assert.equal((await read.run({})).text, String(n))
  }
  assert.deepEqual(s.calls, [...Array(12).fill(0), ...Array(24).fill(1)])
})

test('stepper rejects drift, reversed directions, nonlinearity and invalid proofs', async () => {
  for (const step of [0, -1, 0.5, Number.MAX_SAFE_INTEGER])
    await assert.rejects(learnStepper(session(step), plan), /DESKTOP_STEPPER_/)
  const b = session()
  b.adjust = () => {
    b.step++
  }
  await assert.rejects(learnStepper(b, plan), /STEPPER_STEP/)
  assert.equal(b.calls.length, 2)
  const drift = session()
  drift.next = async () => ({ ...view(), title: 'Different' })
  await assert.rejects(learnStepper(drift, plan), /STEPPER_RESET/)
  const { identity } = await learnStepper(session(), plan)
  for (const change of [{ step: 1 }, { min: 0 }, { repeats: 1 }, { states: [] }]) {
    const s = session()
    await assert.rejects(
      learnStepper(s, plan, {
        ...identity,
        stepperEvidence: { ...identity.stepperEvidence, ...change },
      }),
      /STEPPER_PROOF/,
    )
    assert.deepEqual(s.calls, [])
  }
})

test('unrelated changes and inconsistent readback close the session without retries', async () => {
  const { identity } = await learnStepper(session(), plan)
  for (const fail of ['before', 'sibling', 'readback', 'changed step']) {
    const s = session()
    const {
      tools: [read, set],
    } = await learnStepper(s, plan, identity)
    if (fail === 'before') s.current.title = 'Other'
    s.adjust = () => {
      if (fail === 'sibling') s.current.controls[2].disabled = false
      if (fail === 'changed step') s.step = 1
    }
    if (fail === 'readback') {
      const perform = s.perform
      s.perform = async (...args) => {
        const result = await perform(...args)
        s.current.lines[1] = '99'
        return result
      }
    }
    await assert.rejects(set.run({ value: 20 }), /STEPPER_(CHANGED|READBACK|STEP)/)
    assert.equal(s.closed, true)
    await assert.rejects(read.run({}), /DESKTOP_SESSION/)
    assert.equal(s.calls.length, fail === 'before' ? 0 : fail === 'changed step' ? 2 : 1)
  }
})
