import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { VERSION } from '../dist/version.js'
import { hash } from '../dist/live/local.js'
import {
  createDesktop,
  documentPreview,
  desktopApproval,
  desktopInputSchema,
  inspect,
  locate,
} from '../dist/live/desktop.js'
import {
  learnGuardedDocument,
  documentProof,
  headerGuard,
  draftTarget,
} from '../dist/live/desktop-document.js'
import { approvedDocument } from '../dist/live/desktop-state-discovery.js'
import { verifyDocumentSource, verifyStateSources } from '../dist/live/desktop-state-plan.js'
import { settingsProposal } from '../dist/live/desktop-settings.js'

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
function session(mutate = () => {}, blank = start, render = written, grouped) {
  let current = blank
  let calls = 0
  const doc = inspect(blank).find((c) => c.control.kind === 'multiline')
  const binding = {
    start: blank,
    actions: [doc.name],
    locate: (view) => (grouped ? draftTarget(view, doc.control, grouped) : view.controls.at(-1)),
    read: async () => structuredClone(current),
    next: async () => (current = blank),
    perform: async (view, target, value) => {
      assert.deepEqual(view, current)
      assert.deepEqual(
        target,
        current.controls.find((c) => c.kind === 'multiline'),
      )
      current = structuredClone(render(value))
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

function draft(value = '') {
  const caption = (value ? '*' : '') + 'Untitled Document 3'
  const buttons = ['Minimize', 'Maximize', 'Close', 'Save', 'Menu', 'Open', 'Menu'].map(
    (label, i) => ({
      label,
      path: [0, 1, i],
      role: label === 'Menu' ? 'TOGGLE_BUTTON' : 'BUTTON',
      kind: 'press',
      identifier: '',
      disabled: false,
      ...(label === 'Menu' ? { value: false } : {}),
    }),
  )
  const doc = {
    label: 'Document',
    path: [1, 0, 1, 2],
    role: 'TEXT',
    kind: 'multiline',
    identifier: '',
    disabled: false,
    value,
  }
  return { title: caption + ' - Note Studio', lines: [caption], controls: [...buttons, doc] }
}

test('a mirrored untitled header preserves both passive menus without granting either one', () => {
  const blank = draft()
  const proposal = documentPreview(blank).documentProposal
  const { header } = proposal.guard
  const candidates = inspect(blank)
  assert.equal(proposal.name, name)
  assert.equal(candidates.length, 6)
  assert.deepEqual(header, {
    title: blank.title,
    caption: blank.lines[0],
    buttons: blank.controls.slice(0, -1),
  })
  assert.deepEqual(headerGuard(candidates, header), proposal.guard)
  assert.equal(headerGuard(candidates.slice(1), header), undefined)
  assert.equal(headerGuard(candidates, { ...header, extra: true }), undefined)
  assert.equal(
    headerGuard(candidates, { ...header, buttons: header.buttons.slice(0, -1) }),
    undefined,
  )
  assert.equal(headerGuard([...candidates].reverse(), header), undefined)
  for (const change of [
    (v) => (v.title = 'Existing file - Note Studio'),
    (v) => (v.title = v.lines[0] + ' - Secret'),
    (v) => (v.lines[0] = 'Untitled Document 4'),
    (v) => v.lines.push('Extra'),
    (v) => (v.menus = []),
    (v) => (v.controls.at(-1).value = 'existing'),
    (v) => (v.controls.at(-1).disabled = true),
    (v) => (v.controls.at(-1).identifier = 'password'),
    (v) => (v.controls.at(-1).path = [0, 2]),
    (v) => (v.controls[0].path = [0, 1]),
    (v) => (v.controls[0].path = [2, 1]),
    (v) => (v.controls[0].path = v.controls[1].path),
    (v) => (v.controls[0].groups = ['Header']),
    (v) => (v.controls[0].label = 'Publish'),
    (v) => (v.controls[0].label = 'Close'),
    (v) => (v.controls[0].identifier = 'apiKey'),
    (v) => (v.controls[4].value = true),
    (v) => delete v.controls[4].value,
    (v) => v.controls.reverse(),
    (v) => v.controls.push({ ...aux, path: [3] }),
    (v) => {
      for (let i = 0; i < 6; i++) v.controls.unshift({ ...blank.controls[4], path: [0, 2, i] })
    },
  ]) {
    const v = draft()
    change(v)
    assert.equal(documentPreview(v).discovery.mode, 'read', String(change))
  }
})

test('header proofs reproduce every stamp, reject downgrades and reopen without touching buttons', async () => {
  const blank = draft()
  const { guard: approved } = documentPreview(blank).documentProposal
  const trial = session(undefined, blank, draft)
  const { trials, documentEvidence } = await learnGuardedDocument(trial.binding, approved)
  assert.equal(trial.calls(), 4)
  assert.deepEqual(documentEvidence.status, { header: true })
  const identity = {
    trials,
    documentEvidence,
    initial: trials[0].before,
    candidates: inspect(blank),
  }
  assert.deepEqual(headerGuard(identity.candidates, approved.header, identity.initial), approved)
  assert.equal(headerGuard(identity.candidates, approved.header, 'a'.repeat(64)), undefined)
  const moved = structuredClone(approved.header)
  moved.buttons[4].path = [0, 3]
  assert.equal(headerGuard(identity.candidates, moved, identity.initial), undefined)
  assert.deepEqual(documentProof(identity, name), { trials, documentEvidence })
  for (const change of [
    (e) => (e.initial = e.trials[0].before = 'a'.repeat(64)),
    (e) => (e.trials[0].after = 'b'.repeat(64)),
    (e) => (e.documentEvidence.second = 'c'.repeat(64)),
    (e) => (e.documentEvidence.guard.header.buttons[4].path = [0, 5]),
    (e) => (e.documentEvidence.guard.header.buttons[4].disabled = true),
    (e) => (e.documentEvidence.guard.header.title = 'Untitled Document 3 - Other'),
    (e) => (e.documentEvidence.guard.fields = guard.fields),
    (e) => (e.documentEvidence.status = { slot: 0, pattern: 'd'.repeat(64) }),
    (e) => {
      e.documentEvidence.guard = guard
      e.documentEvidence.status = { slot: 0, pattern: 'd'.repeat(64) }
    },
    (e) => e.candidates.pop(),
    (e) => (e.candidates.at(-1).control.path = [1, 2]),
    (e) => (e.candidates[0].name = name),
  ]) {
    const altered = structuredClone(identity)
    change(altered)
    assert.throws(() => documentProof(altered, name), /DOCUMENT_PROOF/, String(change))
  }
  const b = session(undefined, blank, draft)
  const redirected = session(undefined, blank, draft)
  const redirectedTarget = (view) => view.controls[view === blank ? 7 : 1]
  await assert.rejects(
    learnGuardedDocument({ ...redirected.binding, locate: redirectedTarget }, approved),
    /DOCUMENT_READBACK/,
  )
  assert.equal(redirected.calls(), 1)
  for (const actions of [[name, 'desktop_press_save'], ['desktop_press_save']])
    await assert.rejects(
      learnGuardedDocument({ ...b.binding, actions }, approved),
      /DOCUMENT_SCOPE/,
    )
  await assert.rejects(learnGuardedDocument(b.binding, guard), /DOCUMENT_SCOPE/)
  const runtime = await learnGuardedDocument(b.binding, approved, identity)
  assert.equal(b.calls(), 0)
  runtime.verify(blank)
  const value = 'River 5\n测试\nABC'
  await runtime.commit(b.replace(draft(value)), value)
  runtime.verify(draft(value))
  for (const change of [
    (v) => (v.title = blank.title),
    (v) => (v.lines = blank.lines),
    (v) => (v.controls[3].disabled = true),
    (v) => (v.controls[6].value = true),
    (v) => v.controls.splice(4, 1),
  ]) {
    const altered = draft(value)
    change(altered)
    await assert.rejects(runtime.commit(b.replace(altered), value), /DOCUMENT_READBACK/)
    await assert.rejects(
      learnGuardedDocument(session(change, blank, draft).binding, approved),
      /DOCUMENT_READBACK/,
    )
  }
})

function groupedDraft(value = '') {
  const caption = value ? value.replace(/^#/, '').replaceAll('\n', ' ') : 'New Document'
  const field = {
    label: 'Document',
    path: [2, 0, 1, 0],
    role: 'TEXT',
    kind: 'multiline',
    groups: [caption],
    identifier: '',
    disabled: false,
    value,
  }
  const controls = ['New Tab', 'Document Properties', 'Minimize', 'Maximize', 'Close'].map(
    (label, i) => ({
      label,
      path: i < 2 ? [2, 1, i] : [2, 1, 2, i - 2],
      role: i === 1 ? 'TOGGLE_BUTTON' : 'BUTTON',
      kind: 'press',
      identifier: '',
      disabled: true,
      ...(i === 1 && { value: false }),
    }),
  )
  return {
    title: caption + ' (Draft) - Note Studio',
    lines: value ? ['•', caption, 'Draft'] : [caption],
    controls: [field, ...controls],
  }
}

test('a grouped draft can only change its title and group with the exact body projection', async () => {
  const blank = groupedDraft()
  const proposal = documentPreview(blank).documentProposal
  const { guard } = proposal
  const { control } = inspect(blank)[0]
  assert.equal(proposal.name, 'desktop_set_new_document_document')
  const trial = session(undefined, blank, groupedDraft, guard)
  const { trials, documentEvidence } = await learnGuardedDocument(trial.binding, guard)
  assert.equal(trial.calls(), 4)
  const identity = {
    initial: trials[0].before,
    candidates: inspect(blank),
    trials,
    documentEvidence,
  }
  assert.deepEqual(headerGuard(identity.candidates, guard.header, identity.initial), guard)
  const reconnected = session(undefined, blank, groupedDraft, guard)
  const runtime = await learnGuardedDocument(reconnected.binding, guard, identity)
  assert.equal(reconnected.calls(), 0)
  const schema = desktopInputSchema(control, guard).value
  for (const value of ['清晨 Café 8\nRiver 5\n三四', '391', '0', '#097dca', 'A'.repeat(100)]) {
    assert.equal(schema.parse(value), value)
    const v = groupedDraft(value)
    assert.equal(locate(v, control), undefined)
    assert.equal(draftTarget(v, control, guard), v.controls[0])
    await runtime.commit(reconnected.replace(v), value)
    runtime.verify(v)
  }
  for (const invalid of [
    '',
    'A\n\nB',
    '\t',
    ' leading',
    '123!',
    '🔑',
    'A'.repeat(101),
    'Password',
    '##abcdef',
  ])
    assert.equal(schema.safeParse(invalid).success, false)
  for (const change of [
    (v) => v.controls.reverse(),
    (v) => v.controls[0].groups.push('Extra'),
    (v) => (v.controls[0].path = [2, 1, 1]),
    (v) => (v.controls[0].role = 'ENTRY'),
    (v) => (v.controls[1].disabled = false),
    (v) => (v.controls[2].value = true),
    (v) => (v.controls[3].path = [2, 1, 2, 2]),
    (v) => v.controls.pop(),
    (v) => (v.title += ' copy'),
    (v) => (v.lines[0] = 'Wrong'),
  ]) {
    const original = groupedDraft()
    change(original)
    assert.equal(documentPreview(original).discovery.mode, 'read')
    const edited = groupedDraft('391')
    change(edited)
    assert.equal(draftTarget(edited, control, guard), undefined)
    await assert.rejects(runtime.commit(reconnected.replace(edited), '391'), /DOCUMENT_READBACK/)
  }
})

test('only static mirrored headers can reuse a 0.65 recording', async () => {
  const stamp = (v) => hash(JSON.stringify(v))
  const tool = 'desktop_set_level'
  const reader = { name: 'desktop_read', mutates: false }
  function left(engine) {
    const approval = hash('source')
    const settings = settingsProposal(
      approval,
      [
        {
          name: tool,
          tool,
          title: 'Level',
          kind: 'integer',
          min: 0,
          max: 10,
          initial: 2,
          samples: [3, 8],
        },
      ],
      engine,
    )
    const inputSchema = {
      type: 'object',
      required: ['value'],
      properties: { value: { type: 'integer' } },
      additionalProperties: false,
    }
    return {
      engine,
      source: { type: 'desktop', trials: true, approval, settingsApproval: settings.approval },
      identity: { approval, settingsProposal: settings },
      actions: [reader, { name: tool, mutates: true, inputSchema }],
    }
  }
  for (const render of [draft, groupedDraft]) {
    const blank = render()
    const { name, guard } = documentPreview(blank).documentProposal
    const { binding } = session(
      undefined,
      blank,
      render,
      render === groupedDraft ? guard : undefined,
    )
    const { trials, documentEvidence } = await learnGuardedDocument(binding, guard)
    const candidates = inspect(blank)
    const source = {
      type: 'desktop',
      file: '/synthetic/editor',
      digest: hash('target'),
      controls: [],
      selected: [name],
      guardDocument: true,
      trials: true,
    }
    const identity = {
      initial: trials[0].before,
      bridgeDigest: hash('bridge'),
      candidates,
      trials,
      documentEvidence,
    }
    source.approval = identity.approval = desktopApproval(source, identity)
    const spec = candidates.find((c) => c.name === name).control
    const inputSchema = z.toJSONSchema(z.strictObject(desktopInputSchema(spec, guard)), {
      io: 'input',
    })
    const right = {
      engine: VERSION,
      edit: true,
      source,
      identity,
      actions: [reader, { name, mutates: true, inputSchema }],
    }
    assert.equal(approvedDocument(right), name)
    assert.deepEqual(verifyDocumentSource(right, name), guard)
    for (const engine of [
      '0.64.0',
      '0.65.0',
      '0.66.0',
      '0.67.0',
      '0.68.0',
      '0.69.0',
      '0.70.0',
      '0.71.0',
      '0.72.0',
      '0.73.0',
      '0.74.0',
      '0.75.0',
    ]) {
      const prior = { engine, pin: stamp(left(engine)), withPin: stamp({ ...right, engine }) }
      const check = () =>
        verifyStateSources(
          { fields: [{ tool, parameter: 'level' }], read: tool, prior },
          left(VERSION),
          right,
          name,
        )
      if (
        [
          '0.66.0',
          '0.67.0',
          '0.68.0',
          '0.69.0',
          '0.70.0',
          '0.71.0',
          '0.72.0',
          '0.73.0',
          '0.74.0',
          '0.75.0',
        ].includes(engine) ||
        (render === draft && engine === '0.65.0')
      )
        assert.deepEqual(check(), { level: { type: 'integer' } })
      else assert.throws(check, /DESKTOP_COMPOSE_SOURCE/)
    }
    if (render === groupedDraft) {
      right.actions[1].inputSchema = z.toJSONSchema(z.strictObject(desktopInputSchema(spec)), {
        io: 'input',
      })
      assert.throws(() => approvedDocument(right), /DESKTOP_COMPOSE_SOURCE/)
    }
  }
})
