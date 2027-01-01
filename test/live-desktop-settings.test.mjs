import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { automaticPreview, desktopApproval, inspect, locate } from '../dist/live/desktop.js'
import { describe } from '../dist/live/manifest.js'
import { priorPaths, retestDesktop } from '../dist/live/desktop-review.js'
import { VERSION } from '../dist/version.js'
import { learnSettings, proposeSettings, settingsProposal } from '../dist/live/desktop-settings.js'
import { control } from '../dist/live/desktop-host.js'
import { createLive } from '../dist/live/index.js'
import { desktopSource, hash } from '../dist/live/local.js'

const source = {
  type: 'desktop',
  file: '/Applications/App.app',
  digest: hash('source'),
  controls: [],
  trials: false,
}
const window = hash('window')
const field = (kind, role, label, value) => ({
  kind,
  role,
  label,
  value,
  identifier: '',
  disabled: false,
})
const toggle = field('press', 'TOGGLE_BUTTON', 'Grid', false)
const checkbox = field('check', 'AXCheckBox', 'Outline', true)
const number = { ...field('range', 'SPIN_BUTTON', 'Scale', '12.0'), min: -10, max: 100 }
const view = (
  controls = [toggle, checkbox, number, field('text', 'TEXT', 'Title', 'private draft')],
) => ({
  title: 'Canvas',
  lines: ['Ready'],
  controls: controls.map((c, i) => ({ ...c, path: [i] })),
})
const plan = (v = view()) => proposeSettings(v, window, inspect(v))
const digest = (v) => hash(JSON.stringify(v))

test('setting discovery requires usable state, unique tool names and independent authorization', () => {
  const initial = view()
  const p = plan(initial)
  assert.deepEqual(
    p.controls.map((s) => s.tool),
    ['desktop_set_grid', 'desktop_set_outline', 'desktop_set_scale'],
  )
  assert.equal(automaticPreview(initial, window, source).discovery.mode, 'settings')
  assert.ok(!JSON.stringify(p).includes('private draft'))
  assert.notEqual(
    proposeSettings(initial, hash('other window'), inspect(initial)).approval,
    p.approval,
  )
  assert.notEqual(plan(view([{ ...toggle, value: true }, checkbox, number])).approval, p.approval)
  for (const fields of [
    [{ ...toggle, value: undefined }],
    [{ ...toggle, disabled: true }],
    [toggle, toggle],
    [{ ...toggle, role: 'BUTTON' }],
    [{ ...toggle, label: 'Publish' }],
    ...['Menu', 'Main Menu', 'Menu Button', '菜单', '選單', '打开', '開啟', '儲存'].map((label) => [
      { ...toggle, label },
    ]),
    [{ ...toggle, label: '7' }],
    [toggle, { ...checkbox, label: 'Grid', identifier: 'grid-switch' }],
    [toggle, { ...number, label: 'Zoom', identifier: 'Grid' }],
    [{ ...number, value: '12.5' }],
    [{ ...number, min: 10, max: 13 }],
    [{ ...number, label: 'Password' }],
    Array.from({ length: 9 }, (_, i) => ({ ...checkbox, label: 'Layer ' + i })),
  ])
    assert.equal(plan(view(fields)), null)
  assert.ok(plan(view([{ ...checkbox, label: 'Show Menu Bar' }])))
  const [button] = initial.controls
  assert.equal(control.safeParse(button).success, true)
  for (const role of ['PUSH_BUTTON', 'BUTTON', 'AXButton'])
    assert.equal(control.safeParse({ ...button, role }).success, false)
  const selected = p.controls.map((c) => c.name)
  const approved = {
    ...source,
    trials: true,
    approval: window,
    settingsApproval: p.approval,
    selected,
  }
  assert.ok(desktopSource.safeParse(approved).success)
  for (const changes of [
    { trials: false },
    { approval: undefined },
    { menus: ['Edit'] },
    { selected: [] },
    { discoverEffects: true },
    { operationApproval: window },
    { formResult: 'desktop_set_display' },
  ])
    assert.equal(desktopSource.safeParse({ ...approved, ...changes }).success, false)
})

test('setting scope cannot be combined with other modes or grants', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-setting-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { out: join(root, 'out'), confirmOpen: true, discoverSettings: true }
  const apply = { approveSettings: window, confirmEdit: true, confirmTrials: true }
  for (const o of [
    { auto: true },
    { menu: ['Edit'] },
    { menus: true },
    { only: ['desktop_read'] },
    { discoverOperations: true },
    { discoverFields: true },
    { suggest: ['change'] },
    { model: 'local' },
    { endpoint: 'http://127.0.0.1:1' },
    { confirmEdit: true },
    { confirmTrials: true },
    { allowTool: ['desktop_set_grid'] },
    { approveVisible: window },
    { approveSettings: window },
    { ...apply, discoverSettings: false },
    { ...apply, approveSettings: 'x' },
  ]) {
    await assert.rejects(
      createLive('desktop', '/missing', { ...options, ...o }),
      /DESKTOP_(AUTO|SETTINGS)_(SCOPE|APPROVAL)/,
    )
  }
  await assert.rejects(createLive('web', '/missing', options), /DESKTOP_SETTINGS_SCOPE/)
  assert.deepEqual(await readdir(root), [])
})

function session(start = view(), controls = inspect(start).slice(0, 3)) {
  const s = {
    start,
    current: structuredClone(start),
    calls: [],
    resets: 0,
    closed: false,
    actions: controls.map((c) => c.name),
    locate: (v, i) => locate(v, controls[i].control),
    close: async () => {
      s.closed = true
    },
    next: async () => {
      s.resets++
      s.current = structuredClone(start)
      return structuredClone(s.current)
    },
    read: async () => structuredClone(s.current),
    perform: async (before, c, value) => {
      assert.deepEqual(before, s.current)
      const slot = before.controls.indexOf(c)
      s.calls.push([slot, value])
      const target = s.current.controls[slot]
      if (target.kind === 'press') {
        assert.equal(value, undefined)
        target.value = !target.value
      } else target.value = target.kind === 'range' ? value.toFixed(1) : value
      s.change?.(s.current, s.calls.length)
      return { applied: true, after: structuredClone(s.current) }
    },
  }
  return s
}

test('settings round trips verify each full observation twice, then reconnect without trial writes', async () => {
  const b = session()
  const p = plan(b.start)
  const { identity } = await learnSettings(b, p)
  assert.equal(b.resets, 1)
  assert.equal(b.calls.length, 14)
  assert.deepEqual(b.calls.slice(0, 7), b.calls.slice(7))
  assert.deepEqual(b.current, b.start)
  for (const t of identity.settingsEvidence.trials) {
    assert.equal(t.states[0], digest(b.start))
    assert.equal(t.states.at(-1), digest(b.start))
    assert.equal(new Set(t.states).size, t.samples.length + 1)
  }
  const fresh = session()
  const app = await learnSettings(fresh, p, identity)
  const run = (name, input) => app.tools.find((t) => t.name === name).run(input)
  for (const value of [1.5, '4', 101, -11, NaN])
    await assert.rejects(run('desktop_set_scale', { value }), /INPUT/)
  await assert.rejects(run('desktop_set_grid', { value: 1 }), /INPUT/)
  assert.deepEqual(fresh.calls, [])
  for (const [tool, value] of [
    ['desktop_set_grid', true],
    ['desktop_set_outline', false],
    ['desktop_set_scale', -4],
  ]) {
    assert.equal((await run(tool, { value })).applied, true)
    assert.equal((await run(tool, { value })).applied, false)
  }
  assert.deepEqual(fresh.calls, [
    [0, undefined],
    [1, false],
    [2, -4],
  ])
  const { controls } = await run('desktop_read', {})
  assert.deepEqual(
    controls.map((c) => c.value),
    [true, false, '-4.0'],
  )
  assert.equal(fresh.current.controls[3].value, 'private draft')
  fresh.current.controls[3].value = 'another draft'
  await assert.rejects(run('desktop_set_grid', { value: false }), /SETTINGS_CHANGED/)
  assert.equal(fresh.closed, true)
  assert.equal(fresh.calls.length, 3)
})

test('a pending setting blocks other tools and preserves native values on a repeated request', async () => {
  const b = session()
  const {
    tools: [read, grid, , scale],
  } = await learnSettings(b, plan())
  b.calls.length = 0
  const pending = scale.run({ value: 0 })
  await Promise.all([
    assert.rejects(grid.run({ value: true }), /DESKTOP_SESSION/),
    assert.rejects(read.run({}), /DESKTOP_SESSION/),
  ])
  assert.equal((await pending).applied, true)
  const repeated = await scale.run({ value: 0 })
  assert.equal(repeated.applied, false)
  assert.equal(repeated.reason, 'Already set.')
  assert.equal(repeated.text, '')
  assert.deepEqual(
    repeated.controls.map((c) => c.value),
    [false, true, '0.0'],
  )
  assert.deepEqual(b.calls, [[2, 0]])
  assert.equal(b.closed, false)
})

test('an independent read can invalidate a successful action before another write', async () => {
  const p = plan()
  const { identity } = await learnSettings(session(), p)
  for (const expected of [undefined, identity]) {
    const b = session()
    const read = b.read
    b.read = async () => {
      const actual = await read()
      if (b.calls.length) actual.lines.push('Unexpected change')
      return actual
    }
    if (!expected) await assert.rejects(learnSettings(b, p), /SETTINGS_READBACK/)
    else {
      const app = await learnSettings(b, p, expected)
      const set = app.tools.find((t) => t.name === 'desktop_set_grid')
      await assert.rejects(set.run({ value: true }), /SETTINGS_READBACK/)
      assert.equal(b.closed, true)
      await assert.rejects(set.run({ value: true }), /SESSION/)
    }
    assert.equal(b.calls.length, 1)
  }
})

test('momentary buttons, drift, failed resets and altered proofs cannot authorize or replay a setting', async () => {
  const p = plan()
  for (const [at, modify] of [
    [1, (v) => (v.controls[0].value = false)],
    [2, (v) => (v.controls[0].value = true)],
    [6, (v) => (v.controls[2].value = '14.0')],
    [8, (v) => v.lines.push('other result')],
    [11, (v) => (v.controls[3].value = 'changed')],
    [14, (v) => (v.controls[2].path = [9])],
  ]) {
    const b = session()
    b.change = (v, n) => {
      if (n === at) modify(v)
    }
    await assert.rejects(learnSettings(b, p), /SETTINGS_READBACK/)
    assert.equal(b.calls.length, at)
  }
  const { identity } = await learnSettings(session(), p)
  for (const change of [
    (id) => delete id.settingsEvidence,
    (id) => (id.settingsEvidence.repeats = 1),
    (id) => (id.settingsEvidence.trials[0].states[1] = hash('other')),
    (id) => id.settingsProposal.controls.reverse(),
  ]) {
    const other = structuredClone(identity)
    change(other)
    const b = session()
    await assert.rejects(learnSettings(b, p, other), /SETTINGS_PROOF/)
    assert.equal(b.calls.length, 0)
  }
  const b = session()
  const app = await learnSettings(b, p, identity)
  b.change = (v) => (v.controls[2].value = '15.0')
  const set = app.tools.find((t) => t.name === 'desktop_set_grid')
  await assert.rejects(set.run({ value: true }), /SETTINGS_READBACK/)
  await assert.rejects(set.run({ value: true }), /SESSION/)
  assert.equal(b.calls.length, 1)
})

test('review uses only prior reversible settings and binds the new sample plan before dispatch', async () => {
  const engine = '0.57.0'
  const windowIdentity = (start) => {
    const identity = {
      initial: digest(start),
      bundle: 'local.test',
      bridgeDigest: hash('bridge'),
      candidates: inspect(start),
    }
    return { ...identity, approval: desktopApproval(source, identity) }
  }
  const start = view()
  const identity = windowIdentity(start)
  const original = settingsProposal(identity.approval, plan(start).controls, engine)
  const learned = await learnSettings(session(), original)
  const before = {
    engine,
    identity: { ...identity, ...learned.identity },
    actions: describe(learned),
    source: desktopSource.parse({
      ...source,
      selected: original.controls.map((c) => c.name),
      approval: identity.approval,
      trials: true,
      settingsApproval: original.approval,
    }),
  }
  const paths = await priorPaths(before)
  const pin = digest(before)
  const [grid, outline, scale] = original.controls.map((s) => s.tool)
  const trials = []
  let current = view([{ ...toggle, label: 'Snap' }, number, checkbox, toggle])
  const open = async (source, expected, scope, request) => {
    assert.equal(request.settings, true)
    assert.equal(expected, undefined)
    const id = windowIdentity(current)
    const proposal = proposeSettings(current, id.approval, id.candidates, request.selected)
    if (!request.approval)
      return { identity: id, preview: { settingsProposal: proposal }, close: async () => {} }
    assert.equal(request.previousPin, pin)
    assert.equal(request.approval, proposal.approval)
    const binding = session(
      current,
      request.selected.map((n) => id.candidates.find((c) => c.name === n)),
    )
    trials.push(binding)
    const app = await learnSettings(binding, proposal)
    return {
      ...app,
      identity: { ...id, ...app.identity },
      source: desktopSource.parse({
        ...source,
        approval: id.approval,
        settingsApproval: request.approval,
        retainedFrom: request.previousPin,
        selected: request.selected,
        trials: true,
      }),
    }
  }
  const review = (o = {}) => retestDesktop(before, paths, source, { pin, ...o }, describe, open)
  const all = (await review()).report
  assert.deepEqual(all.available, [grid, outline, scale])
  assert.deepEqual(all.relocated, [grid, outline, scale])
  assert.deepEqual(
    all.plans.map((p) => p.setting),
    original.controls,
  )
  const only = [scale]
  const narrow = (await review({ only })).report
  for (const approveVisible of [
    windowIdentity(current).approval,
    original.approval,
    narrow.approval,
  ])
    await assert.rejects(review({ approveVisible }), /DESKTOP_APPROVAL/)
  await assert.rejects(review({ rebind: ['x=y'] }), /REVIEW_BINDING/)
  await assert.rejects(review({ only: ['desktop_set_snap'] }), /REVIEW_SCOPE/)
  assert.deepEqual(trials, [])
  const { kept, report } = await review({ only, approveVisible: narrow.approval })
  assert.deepEqual(report.unchanged, only)
  assert.deepEqual(report.skipped, [grid, outline])
  assert.deepEqual(
    kept.actions.map((a) => a.name),
    ['desktop_read', scale],
  )
  assert.equal(trials.length, 1)
  assert.ok(trials[0].closed && trials[0].calls.length === 6)
  assert.ok(trials[0].calls.every(([slot]) => slot === 1))
  assert.deepEqual(
    (await priorPaths({ ...kept, engine: VERSION })).map((p) => p.action.name),
    only,
  )

  // One removed control, a new default, and a wider domain must not inherit a grant.
  current = view([
    { ...toggle, value: true },
    { ...number, max: 200 },
  ])
  const drift = (await review()).report
  assert.deepEqual(drift.available, [])
  assert.deepEqual(drift.removed, [outline])
  assert.deepEqual(
    drift.changed.map((c) => c.name),
    [grid, scale],
  )
  const empty = await review({ approveVisible: drift.approval })
  assert.equal(empty.kept, undefined)
  await assert.rejects(review({ approveVisible: all.approval }), /APPROVAL/)
  assert.equal(trials.length, 1)
  for (const change of [
    (m) => m.actions.pop(),
    (m) => (m.actions[3].inputSchema.properties.value.maximum = 101),
    (m) => (m.actions[0].mutates = true),
    (m) => (m.actions[2].name = 'desktop_set_snap'),
  ]) {
    const bad = structuredClone(before)
    change(bad)
    await assert.rejects(priorPaths(bad), /REVIEW_PROOF/)
  }
})
