import assert from 'node:assert/strict'
import test from 'node:test'
import { createDesktop, documentPreview, inspect } from '../dist/live/desktop.js'
import { learnGuardedDocument, documentProof } from '../dist/live/desktop-document.js'

const aux = {
  label: 'Find',
  path: [0],
  role: 'ENTRY',
  kind: 'text',
  identifier: '',
  value: '',
  disabled: false,
}
const body = { ...aux, label: 'Document', kind: 'multiline', role: 'TEXT', path: [1] }
const start = { title: 'New', lines: ['Ready'], controls: [aux, body] }
const { name, guard } = documentPreview(start).documentProposal

test('only a uniquely identified blank editor with empty, independent auxiliary fields qualifies', () => {
  assert.deepEqual(guard.fields, [{ name: 'desktop_set_find', title: 'Find' }])
  assert.deepEqual(documentPreview({ ...start, controls: [body, aux] }).documentProposal, {
    name,
    title: 'Document',
    sample: 'A2m Sample',
    guard,
  })
  for (const change of [
    { value: 'existing' },
    { disabled: true },
    { selected: 'x' },
    { path: body.path },
    { kind: 'multiline' },
    { kind: 'press' },
    { role: 'BUTTON' },
    { label: 'Document' },
    { label: 'Password' },
    { identifier: 'apiKey' },
  ])
    assert.equal(
      documentPreview({ ...start, controls: [{ ...aux, ...change }, body] }).discovery.mode,
      'read',
    )
  for (const extra of [
    { lines: [] },
    { lines: [' '] },
    { lines: Array(5).fill('status') },
    { menus: [] },
    { controls: [aux, body, { ...aux, path: [2] }] },
    { controls: [aux, { ...body, value: 'private' }] },
  ])
    assert.equal(documentPreview({ ...start, ...extra }).discovery.mode, 'read')
})

test('a document trial needs its own grant and both confirmations, without competing scopes', async () => {
  const approveDocument = 'a'.repeat(64)
  const full = { autoDocument: true, approveDocument, confirmEdit: true, confirmTrials: true }
  for (const change of [
    { autoDocument: false },
    { approveDocument: 'x' },
    { confirmEdit: false },
    { confirmTrials: false },
    { menu: ['Edit'] },
    { auto: true },
    { only: [name] },
    { approveVisible: approveDocument },
    { allowTool: [name] },
    { readOnly: true },
  ]) {
    await assert.rejects(
      createDesktop('/missing', { ...full, ...change }),
      /DESKTOP_(AUTO_SCOPE|DOCUMENT_APPROVAL)/,
    )
  }
})

function written(value) {
  return {
    title: '*New',
    lines: ['Lines ' + value.split('\n').length],
    controls: [aux, { ...body, value }],
  }
}
function session(mutate = () => {}) {
  let current = start
  let calls = 0
  const binding = {
    start,
    actions: [name],
    locate: (view) => view.controls[1],
    read: async () => structuredClone(current),
    next: async () => (current = start),
    perform: async (view, target, value) => {
      assert.deepEqual(view, current)
      assert.deepEqual(target, current.controls[1])
      current = structuredClone(written(value))
      mutate(current, ++calls)
      return { applied: true, after: structuredClone(current) }
    },
  }
  return { binding, replace: (view) => (current = view), calls: () => calls }
}

test('repeat the two samples in fresh windows, reattach without further trials and reject drift', async () => {
  const trial = session()
  const { trials, documentEvidence } = await learnGuardedDocument(trial.binding, guard)
  assert.equal(trial.calls(), 4)
  const identity = {
    trials,
    documentEvidence,
    initial: trials[0].before,
    candidates: inspect(start),
  }
  for (const change of [
    (e) => delete e.documentEvidence,
    (e) => (e.documentEvidence.repeats = 1),
    (e) => (e.documentEvidence.guard.fields[0].name = name),
    (e) => (e.documentEvidence.second = e.initial),
    (e) => e.trials[0].revealed.push('Find'),
    (e) => (e.candidates[0].control.kind = 'multiline'),
  ]) {
    const bad = structuredClone(identity)
    change(bad)
    assert.throws(() => documentProof(bad, name), /DESKTOP_DOCUMENT_PROOF/)
  }
  const b = session()
  const runtime = await learnGuardedDocument(b.binding, guard, identity)
  assert.equal(b.calls(), 0)
  runtime.verify(start)
  for (const value of ['一\n二\n三', 'changed\n']) {
    const stable = written(value)
    await runtime.commit(b.replace(stable), value)
    runtime.verify(structuredClone(stable))
    assert.throws(() => runtime.verify(start), /DOCUMENT_READBACK/)
    for (const drift of [
      { title: 'other' },
      { lines: ['Lines 9'] },
      { controls: [{ ...aux, value: 'changed' }, stable.controls[1]] },
    ]) {
      const changed = { ...stable, ...drift }
      await assert.rejects(runtime.commit(b.replace(changed), value), /DOCUMENT_(READBACK|STATUS)/)
    }
    await assert.rejects(runtime.commit(stable, value), /DOCUMENT_READBACK/)
  }
})

test('reject collateral changes and different results across fresh instances', async () => {
  for (const mutate of [
    (v) => (v.controls[0].value = 'x'),
    (v) => v.controls.reverse(),
    (v) => (v.controls[1].value = 'wrong'),
    (v) => (v.title = '*New 2'),
    (v, i) => {
      if (i > 2) v.lines[0] += ' extra'
    },
  ]) {
    await assert.rejects(
      learnGuardedDocument(session(mutate).binding, guard),
      /DESKTOP_(DOCUMENT_READBACK|TRIAL_CHANGED)/,
    )
  }
})
