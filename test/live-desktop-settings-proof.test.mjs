import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { priorSettings } from '../dist/live/desktop-settings-proof.js'
import { hash } from '../dist/live/local.js'
import { VERSION } from '../dist/version.js'

const legacy = '0.57.0'
// Independent fixture of the serialized format. No application or bridge is needed.
function fixture(engine = legacy, selection = [0, 1, 2]) {
  const candidates = [
    ['desktop_press_grid', 'Grid', 'press', 'TOGGLE_BUTTON'],
    ['desktop_set_guides', 'Guides', 'check', 'CHECK_BOX'],
    ['desktop_set_size', 'Size', 'range', 'SPIN_BUTTON', { min: 5, max: 400 }],
    ['desktop_press_close', 'Close', 'press', 'BUTTON'],
  ].map(([name, title, kind, role, bounds], i) => ({
    name,
    title,
    control: { label: title, path: [i], role, kind, identifier: '', ...bounds },
  }))
  const settings = [
    { kind: 'boolean', initial: false, samples: [true] },
    { kind: 'boolean', initial: true, samples: [false] },
    { kind: 'integer', min: 5, max: 400, initial: 20, samples: [105, 301] },
  ]
  const controls = selection.map((i) => {
    const { name, title } = candidates[i]
    return { name, title, tool: name.replace('_press_', '_set_'), ...settings[i] }
  })
  const approval = hash('window')
  const initial = hash('initial')
  const source = {
    type: 'desktop',
    file: resolve('Synthetic.app'),
    digest: hash('app'),
    controls: [],
    trials: true,
    approval,
  }
  const identity = { candidates, initial, approval }
  function seal() {
    const token = hash(JSON.stringify([engine, 'settings', approval, controls]))
    source.selected = controls.map((c) => c.name)
    source.settingsApproval = token
    identity.settingsProposal = { approval: token, controls }
    identity.settingsEvidence = {
      repeats: 2,
      trials: controls.map(({ tool, initial: value, samples }) => ({
        tool,
        initial: value,
        samples,
        states: [initial, ...samples.map((v) => hash(tool + v)), initial],
      })),
    }
  }
  seal()
  return {
    source,
    identity,
    controls,
    candidates,
    seal,
    review: () => priorSettings(engine, source, identity),
  }
}

const denied = (review) => assert.throws(review, { message: 'DESKTOP_REVIEW_PROOF' })

test('settings review uses the recorded engine and original property order without opening a window', () => {
  for (const engine of [legacy, VERSION]) {
    const { identity, controls, review } = fixture(engine)
    const before = structuredClone(identity)
    assert.deepEqual(review(), before.settingsProposal)
    assert.deepEqual(identity, before)
    controls[2] = Object.fromEntries(Object.entries(controls[2]).reverse())
    denied(review)
  }
  denied(fixture('0.56.0').review)
  const previous = fixture()
  previous.source.retainedFrom = hash('previous')
  denied(previous.review)
  denied(fixture(legacy, [2, 0]).review)
  const current = fixture(VERSION, [2, 0])
  assert.equal(current.identity.candidates.length, 4)
  assert.deepEqual(current.review().controls, current.controls)
  current.source.retainedFrom = hash('previous')
  assert.deepEqual(current.review().controls, current.controls)
  current.source.selected.push('desktop_set_guides')
  denied(current.review)
})

test('settings review checks the exact source, approval, candidates and trial sequence', () => {
  for (const mutate of [
    ({ source }) => delete source.settingsApproval,
    ({ source }) => source.selected.reverse(),
    ({ source }) => (source.trials = false),
    ({ identity }) => (identity.approval = hash('other')),
    ({ identity }) => (identity.settingsProposal.approval = hash('other')),
    ({ identity }) => (identity.trials = []),
    ({ identity }) => (identity.menus = ['Edit']),
    ({ candidates }) => candidates.push(candidates[1]),
    ({ candidates }) => (candidates[0].control.role = 'BUTTON'),
    ({ candidates }) => (candidates[1].control.label = 'Other'),
    ({ candidates }) => (candidates[2].control.min = 6),
    ({ candidates }) => (candidates[2].control.path = [-1]),
    ({ identity }) => delete identity.settingsEvidence,
    ({ identity }) => (identity.settingsEvidence.repeats = 1),
    ({ identity }) => identity.settingsEvidence.trials.pop(),
    ({ identity }) => identity.settingsEvidence.trials.reverse(),
  ]) {
    const sample = fixture()
    mutate(sample)
    denied(sample.review)
  }
})

test('a fresh approval over an invalid setting or an in-range but untested sample still fails', () => {
  for (const [index, patch] of [
    [0, { tool: 'desktop_press_grid' }],
    [0, { samples: [false] }],
    [0, { initial: 0 }],
    [1, { kind: 'integer' }],
    [1, { max: 1 }],
    [1, { title: 'Something else' }],
    [2, { initial: -1 }],
    [2, { initial: 20.5 }],
    [2, { samples: [105, 300] }],
    [2, { samples: [301, 105] }],
    [2, { samples: [105, 401] }],
    [2, { samples: [105, 105] }],
  ]) {
    const sample = fixture()
    Object.assign(sample.controls[index], patch)
    sample.seal()
    denied(sample.review)
  }
})

test('each settings trial must match its control, change at every sample and restore the initial state', () => {
  const [start, a, b] = fixture().identity.settingsEvidence.trials[2].states
  for (const patch of [
    { tool: 'desktop_set_guides' },
    { initial: 10 },
    { samples: [105, 302] },
    { extra: true },
    ...[
      [start, a, start],
      [start, a, a, start],
      [start, start, b, start],
      [a, start, b, a],
      [start, a, b, b],
      [start, a, 'invalid', start],
    ].map((states) => ({ states })),
  ]) {
    const sample = fixture()
    Object.assign(sample.identity.settingsEvidence.trials[2], patch)
    denied(sample.review)
  }
})
