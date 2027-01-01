import assert from 'node:assert/strict'
import test from 'node:test'
import { learnDesktopBatch } from '../dist/live/desktop-batch.js'
import { batchEvidence } from '../dist/live/desktop-batch-proof.js'
import { VERSION } from '../dist/version.js'
import { priorPaths, retestDesktop } from '../dist/live/desktop-review.js'
import {
  retestSuggestions,
  verifySuggestions,
  inventory,
} from '../dist/live/desktop-suggestions.js'
import { describe } from '../dist/live/manifest.js'
import { desktopApproval, inspect, locate } from '../dist/live/desktop.js'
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
function device(adjust) {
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
  adjust?.(start)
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

test('review checks every trial, including the non-winning menu probe and held-out keypad runs', async () => {
  const b = device()
  const initial = hash(JSON.stringify(b.start))
  const { tools, name } = keypadPlans(b.candidates)[0]
  const plans = [...mixed.slice(0, 2), { kind: 'keypad', tools, name }]
  const batch = [
    ...(await snapshot(plans.slice(0, 2))).batch,
    ...(await snapshot(plans.slice(2))).batch,
  ]
  const evidence = (rows, start) => rows.map((p, i) => batchEvidence(plans[i], p, start))
  const original = evidence(batch, initial)
  const moved = JSON.parse(JSON.stringify(batch, (k, v) => (k === 'states' ? v.map(hash) : v)))
  assert.deepEqual(evidence(moved, hash(initial)), original)
  assert.throws(() => evidence(moved, initial), /DESKTOP_REVIEW_PROOF/)
  // A valid but different challenge output must survive normalization.
  for (const t of moved[0].form.trials.slice(-2)) t.output = hash('changed')
  assert.notDeepEqual(evidence(moved, hash(initial)), original)
  for (const corrupt of [
    (f) => f.plan.steps.reverse(),
    (f) => {
      f.trials.at(-1).output = hash('wrong')
    },
    (f) => {
      for (const t of f.trials.slice(2, 4)) t.input.scale = '1'
    },
    (_, e) => {
      e.trials[1].outcome = 'unchanged'
    },
    (_, e) => {
      e.trials[3].states[0] = hash('wrong')
    },
    (_, e) => e.operations[0].verification.challenges.reverse(),
    (_, e) => e.trials.at(-1).path.pop(),
    (_, e, k) => {
      k.search.attempts[0].trials[1].matches = ['line:1']
    },
    (_, e, k) => {
      k.verification.relation.op = '-'
    },
    (_, e, k) => {
      k.plan.digits[7] = k.plan.digits[8]
    },
    (_, e, k) => {
      for (const t of k.proofs.at(-1)) t.output = hash('wrong')
    },
    (_, e, k) => {
      for (const t of k.proofs.at(-1)) t.states[0] = hash('wrong')
    },
  ]) {
    const copy = structuredClone(batch)
    corrupt(copy[0].form, copy[1].effects, copy[2].operations[0])
    assert.throws(() => evidence(copy, initial), /DESKTOP_REVIEW_PROOF/)
  }
})

test('review verifies numeric direction and preserves all readbacks of single-command effects', async () => {
  const b = device()
  const plan = effect(['desktop_set_rate', upper])
  b.readings = (v) => ({ desktop_set_rate: b.locate(v, 0).value })
  b.perform = async (after, c, value) => {
    const field = b.locate(after, 0)
    field.value = String(value ?? Number(field.value) + 1)
    return { after, applied: true }
  }
  const app = await learn(b, [plan])
  const proof = app.identity.batch[0]
  const check = () => batchEvidence(plan, proof, hash(JSON.stringify(b.start)))
  const { operations, trials } = check().effects
  assert.equal(operations[0].direction, 'increase')
  assert.deepEqual(
    trials.map((t) => t.numeric),
    ['9', '9', '16', '16', '23', '23'],
  )
  proof.effects.operations[0].direction = 'decrease'
  assert.throws(check, /DESKTOP_REVIEW_PROOF/)
  proof.effects.operations[0].direction = 'increase'
  for (const t of proof.effects.trials.slice(-2)) t.numeric = '24'
  assert.throws(check, /DESKTOP_REVIEW_PROOF/)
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

// The new version has a different initial view and moved controls. Compare
// observed results, not the digests of windows from different releases.
async function upgrade(change = {}) {
  const old = {
    type: 'desktop',
    controls: [],
    file: '/Desk.app',
    digest: hash('v1'),
    trials: false,
    menus: ['Edit'],
  }
  const source = { ...old, digest: hash('v2') }
  const pin = hash('pinned service')
  function windowFor(b, s) {
    const identity = {
      bundle: 'org.example.desk',
      candidates: b.candidates,
      menus: s.menus,
      initial: hash(JSON.stringify(b.start)),
      bridgeDigest: hash('bridge'),
    }
    return { ...identity, approval: desktopApproval(s, identity) }
  }
  const original = device()
  const initial = windowFor(original, old)
  const app = await learn(original)
  const suggestions = retestSuggestions(initial.approval, original.candidates, old.menus, mixed)
  const before = {
    source: {
      ...old,
      trials: true,
      approval: initial.approval,
      selected: original.actions,
      suggestions,
    },
    actions: describe(app),
    identity: { ...initial, suggestions, ...app.identity },
    engine: VERSION,
  }
  await app.close()
  const trials = []
  function updated() {
    return device((v) => {
      v.title = 'Desk II'
      for (const c of v.controls) c.path.push(3)
      change.adjust?.(v)
    })
  }
  async function open(s) {
    const b = updated()
    const identity = windowFor(b, s)
    if (!s.trials) return { identity: { ...identity, trials: [] }, close: b.close }
    assert.equal(identity.approval, s.approval)
    verifySuggestions(s, b.candidates, inventory(b.candidates, b.candidates))
    assert.equal(s.retainedFrom, pin)
    assert.equal(s.suggestions.plans.length, 1)
    trials.push(s.selected)
    if (change.fail) throw Error(change.fail)
    if (change.transform) b.upper = change.transform
    const live = await learn(b, s.suggestions.plans)
    assert.deepEqual(b.actions, s.selected)
    return { ...live, identity: { ...identity, suggestions: s.suggestions, ...live.identity } }
  }
  const review = async (options = {}) =>
    retestDesktop(before, await priorPaths(before), source, { pin, ...options }, describe, open)
  return { review, before, trials, updated }
}

test('review drops a repeatable but altered effect and reopens only the retained form proofs', async () => {
  const { review, trials, updated, before } = await upgrade({ transform: (s) => s.toLowerCase() })
  const { report: preview } = await review()
  assert.deepEqual(
    preview.available,
    mixed.map((p) => p.name),
  )
  assert.deepEqual(preview.relocated, preview.available)
  assert.equal(preview.plans[2].resultTitle, 'Badge')
  assert.deepEqual(trials, [])
  const { report, kept } = await review({ approveVisible: preview.approval })
  assert.deepEqual(report.changed, [{ name: mixed[1].name, reason: 'effect' }])
  assert.deepEqual(report.unchanged, [mixed[0].name, mixed[2].name])
  assert.deepEqual(
    trials,
    mixed.map((p) => p.tools),
  )
  assert.deepEqual(kept.source.selected, mixed[0].tools)
  assert.deepEqual(kept.source.suggestions.plans, [mixed[0], mixed[2]])
  assert.equal(kept.identity.batch.length, 2)
  assert.notEqual(kept.identity.initial, before.identity.initial)
  const paths = await priorPaths({ ...kept, engine: VERSION })
  assert.deepEqual(
    paths.map((p) => p.action.name),
    report.unchanged,
  )
  const b = updated()
  verifySuggestions(kept.source, b.candidates, inventory(b.candidates, b.candidates))
  const app = await learn(b, kept.source.suggestions.plans, kept.identity)
  assert.deepEqual(describe(app), kept.actions)
  assert.deepEqual(b.calls, [])
  assert.equal((await app.tools[2].run({ scale: '19' })).text, '19×0')
  assert.equal((await app.tools[1].run({ rate: '1', scale: '8' })).text, '8×1')
  await app.close()
})

test('review excludes a changed range before editing, binds subsets, and fails closed on window drift', async () => {
  const { review, trials } = await upgrade({
    adjust: (v) => {
      v.controls[3].max = 28
    },
  })
  const { report: preview } = await review()
  assert.deepEqual(preview.changed, [{ name: mixed[0].name, reason: 'control' }])
  assert.deepEqual(preview.available, [mixed[1].name, mixed[2].name])
  const only = [mixed[2].name]
  const narrow = await review({ only })
  await assert.rejects(review({ approveVisible: narrow.report.approval }), /DESKTOP_APPROVAL/)
  await assert.rejects(review({ only: [mixed[0].name] }), /REVIEW_SCOPE/)
  assert.deepEqual(trials, [])
  const { kept, report } = await review({ only, approveVisible: preview.approval })
  assert.deepEqual(report.skipped, [mixed[1].name])
  assert.deepEqual(trials, [mixed[2].tools])
  assert.deepEqual(kept.source.selected, mixed[2].tools)
  const broken = await upgrade({ fail: 'DESKTOP_TRIAL_RESET' })
  const full = await broken.review()
  await assert.rejects(broken.review({ approveVisible: full.report.approval }), /TRIAL_RESET/)
  assert.equal(broken.trials.length, 1)
})

test('review rejects invalid prior identity, action order or evidence before any retesting', async () => {
  const { before } = await upgrade()
  for (const corrupt of [
    (m) => {
      m.engine = '0.51.0'
    },
    (m) => m.actions.reverse(),
    (m) => m.identity.batch.pop(),
    (m) => m.identity.batch.reverse(),
    (m) => {
      m.identity.suggestions.approval = hash('wrong')
    },
    (m) => {
      m.source.selected.reverse()
    },
    (m) => {
      m.identity.batch[2].form.channel = note
    },
    (m) => {
      m.identity.candidates[2].control.max = 40
    },
  ]) {
    const m = structuredClone(before)
    corrupt(m)
    await assert.rejects(priorPaths(m), /DESKTOP_REVIEW_PROOF/)
  }
})
