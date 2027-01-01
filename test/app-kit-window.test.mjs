import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { VERSION } from '../dist/version.js'
import {
  inspectWindow,
  windowCatalog,
  proposeWindow,
  recordWindow,
} from '../dist/app-kit/window.js'
import { save } from '../dist/app-kit/workspace.js'
import { loadLive, manifest, seal } from '../dist/live/manifest.js'
import { desktopApproval } from '../dist/live/desktop.js'
import { desktopSource, hash } from '../dist/live/local.js'
import { control } from '../dist/live/desktop-host.js'

const field = 'desktop_set_document'
async function windowFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-author-window-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = {
    type: 'desktop',
    file: join(root, 'Example.app'),
    digest: hash('example'),
    controls: [],
    trials: false,
  }
  const candidate = (name, label, kind, role, index) => ({
    name,
    title: label,
    control: { kind, label, role, identifier: 'internal', path: [index] },
  })
  const identity = {
    bundle: 'dev.test',
    bridgeDigest: hash('driver'),
    initial: hash('initial'),
    trials: [],
    candidates: [
      candidate(field, 'Document', 'multiline', 'AXTextArea', 1),
      candidate('desktop_set_password', 'Password', 'text', 'AXTextField', 2),
      candidate('desktop_delete', 'Delete', 'press', 'AXButton', 3),
    ],
  }
  identity.approval = desktopApproval(source, identity)
  const m = manifest.parse({
    version: 1,
    engine: VERSION,
    source,
    identity,
    edit: false,
    visible: false,
    actions: [{ name: 'desktop_read', description: 'Read', mutates: false, inputSchema: {} }],
  })
  await mkdir(join(root, 'preview'))
  const file = join(root, 'preview', 'live.json')
  await save(file, m)
  const pin = seal(m)
  const propose = (lesson, persist = false) => proposeWindow(root, pin, lesson, persist)
  return { root, m, file, pin, propose, out: join(root, 'output') }
}
const sample = (topic, host) => ({
  input: { topic, host },
  output: 'Topic ' + topic + '\nHost ' + host,
})
const lesson = {
  name: 'invite',
  repeat: true,
  compose: field,
  training: [sample('Launch', 'Ivy'), sample('Design', 'Sam')],
  heldOut: [sample('Roadmap', 'Lee')],
}

test('isolated drafts bind the startup mode and one complete repeated text step', () => {
  const digest = hash('dummy')
  const { compose, ...task } = lesson
  task.training = lesson.training.map((row) => ({
    ...row,
    steps: [{ tool: compose, value: row.output }],
  }))
  const preview = {
    type: 'desktop',
    file: '/usr/bin/editor',
    digest,
    controls: [],
    image: 'sha256:' + digest,
    linux: {
      name: 'Editor',
      launcher: '/usr/share/applications/editor.desktop',
      launcherDigest: digest,
      executableDigest: digest,
    },
    trials: false,
  }
  const approvals = [undefined, 'file', 'new'].map((blankDocument) =>
    desktopApproval({ ...preview, blankDocument }, { initial: digest, candidates: [] }),
  )
  assert.equal(new Set(approvals).size, 3)
  const trial = {
    approval: digest,
    selected: [field],
    trials: true,
    task,
  }
  const [first, second] = task.training
  const withSteps = (...steps) => ({ task: { ...task, training: [first, { ...second, steps }] } })
  const modes = [{ selectionText: true }, { blankDocument: 'file' }, { blankDocument: 'new' }]
  for (const mode of modes) {
    desktopSource.parse({ ...preview, ...mode })
    const source = desktopSource.parse({ ...preview, ...mode, ...trial })
    for (const change of [
      { image: undefined },
      { linux: undefined },
      { menus: ['Edit'] },
      { selectionText: true, blankDocument: 'file' },
      { blankDocument: 'other' },
      { selected: [field, 'desktop_press_copy'] },
      { selected: ['desktop_set_other'] },
      { task: undefined },
      { task: { ...task, repeat: undefined } },
      withSteps(...second.steps, ...second.steps),
      withSteps(field),
      withSteps({ tool: field, value: first.output }),
    ])
      assert.equal(desktopSource.safeParse({ ...source, ...change }).success, false)
  }
})

test('selection draft controls require disjoint paths', () => {
  const selection = {
    body: [0],
    copy: [1],
    paste: [2],
    selectAll: [3],
    cut: [4],
    undo: [5],
    redo: [6],
  }
  const body = {
    selection,
    kind: 'multiline',
    role: 'DRAWING_AREA',
    label: 'Document',
    identifier: '',
    disabled: false,
    path: [0],
  }
  control.parse(body)
  control.parse({ ...body, value: 'draft' })
  for (const change of [
    { path: [7] },
    { selection: undefined },
    { role: 'TEXT' },
    { selection: { ...selection, paste: selection.copy } },
  ])
    assert.equal(control.safeParse({ ...body, ...change }).success, false)
})

test('window catalog masks private controls and cannot mix author modes', async (t) => {
  const { root, pin, out } = await windowFixture(t)
  await assert.rejects(inspectWindow('untrusted', { out }), /APP_KIT_OPEN/)
  const linuxImage = 'sha256:' + 'a'.repeat(64)
  for (const options of [
    { selectionText: true },
    { selectionText: true, linuxImage, menu: ['Edit'] },
    { blankDocument: 'file' },
    { blankDocument: 'new', linuxImage, menu: ['Edit'] },
    { blankDocument: 'new', linuxImage, selectionText: true },
    { blankDocument: 'other', linuxImage },
    { confirmEdit: true, linuxImage },
    { openDialog: 'Tools › Parse...', linuxImage },
    { openDialog: 'Tools › Parse...', confirmEdit: true },
    ...[
      'Tools',
      'Tools › Parse',
      'Tools › Parse... › Add',
      'File › Save...',
      'Tools › Run...',
      'Tools › Parse...more...',
      'Tools › Password...',
    ].map((openDialog) => ({ openDialog, linuxImage, confirmEdit: true })),
    ...[{ menu: ['Tools'] }, { selectionText: true }, { blankDocument: 'new' }].map((options) => ({
      ...options,
      openDialog: 'Tools › Parse...',
      confirmEdit: true,
      linuxImage,
    })),
  ]) {
    await assert.rejects(
      inspectWindow('untrusted', { out, confirmOpen: true, ...options }),
      /APP_KIT_WINDOW_SCOPE/,
    )
  }
  assert.deepEqual(await readdir(root), ['preview'])
  const catalog = await windowCatalog(root, pin)
  assert.deepEqual(catalog.controls, [{ name: field, title: 'Document', kind: 'multiline' }])
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      cli,
      'app-kit',
      'author',
      root,
      '--program',
      pin,
      '--window',
      pin,
    ]),
    /APP_KIT_WINDOW_MODE/,
  )
})

test('offline template planning seals approved slots and refuses a different held-out output', async (t) => {
  const { root, propose, out, pin } = await windowFixture(t)
  const plan = await propose(lesson)
  assert.deepEqual(await readdir(root), ['preview'])
  assert.equal(plan.plan.steps[0].kind, 'template')
  assert.equal(plan.executions[2][0].value, lesson.heldOut[0].output)
  assert.equal(plan.executed, false)
  await assert.rejects(
    propose({ ...lesson, heldOut: [{ ...lesson.heldOut[0], output: 'modified' }] }),
    /WINDOW_HOLDOUT/,
  )
  await assert.rejects(propose({ ...lesson, compose: 'desktop_set_password' }), /WINDOW_SCOPE/)
  await assert.rejects(propose({ ...lesson, search: [field] }), /WINDOW_MODE/)
  await assert.rejects(propose({ ...lesson, training: plan.lesson.training }), /WINDOW_MODE/)
  await assert.rejects(
    propose({
      ...lesson,
      compose: undefined,
      training: [plan.lesson.training[0], lesson.training[1]],
    }),
    /WINDOW_MODE/,
  )
  await assert.rejects(propose({ ...lesson, target: '/other' }))
  const { file } = await propose(lesson, true)
  assert.equal((await propose(lesson, true)).file, file)
  const review = await recordWindow(file, { out })
  assert.equal(review.executed, false)
  assert.equal(review.preview, pin)
  assert.deepEqual(review.plan, plan.plan)
  const grant = {
    approve: review.approval,
    confirmOpen: true,
    confirmTrials: true,
    confirmEdit: true,
    out,
  }
  await assert.rejects(recordWindow(file, { ...grant, out: out + '2' }), /APP_KIT_APPROVAL/)
  await assert.rejects(recordWindow(file, { ...grant, confirmTrials: false }), /APP_KIT_APPROVAL/)
  await writeFile(file, JSON.stringify({ pin, lesson: { ...lesson, name: 'changed' } }))
  await assert.rejects(recordWindow(file, grant), /APP_KIT_CHANGED/)
  assert.equal((await readdir(root)).length, 2)
})

test('a dialog preview still needs activation consent and authorizes a single append trace', async (t) => {
  const { root, file, m, out } = await windowFixture(t)
  const digest = m.source.digest
  const linuxImage = 'sha256:' + digest
  const openDialog = ['Tools', 'Parse…']
  const button = 'desktop_press_add'
  m.source = desktopSource.parse({
    ...m.source,
    file: '/usr/bin/example',
    image: linuxImage,
    openDialog,
    linux: {
      name: 'Example',
      launcher: '/usr/share/applications/example.desktop',
      launcherDigest: digest,
      executableDigest: digest,
    },
  })
  const dialog = {
    title: 'Parse',
    openDialog,
    frame: 'List',
    checks: [],
    menuPath: [0, 1],
    tablePath: [2],
    columns: ['Item', 'Result'],
  }
  const candidates = [
    {
      name: field,
      title: 'Document',
      control: { label: 'Document', kind: 'multiline', role: 'TEXT', identifier: '', path: [0] },
    },
    {
      name: button,
      title: 'Add',
      control: { label: 'Add', kind: 'press', role: 'BUTTON', identifier: '', path: [1] },
    },
  ]
  Object.assign(m.identity, { dialog, candidates })
  m.identity.approval = desktopApproval(m.source, m.identity)
  await writeFile(file, JSON.stringify(m))
  const pin = seal(m)
  const grant = { linuxImage, confirmOpen: true }
  await assert.rejects(loadLive(join(root, 'preview'), pin, grant), /LIVE_CONFIRM_EDIT/)
  const preview = await loadLive(join(root, 'preview'), pin, { ...grant, confirmEdit: true })
  assert.equal(preview.edit, false)
  const row = (amount, output) => ({
    input: { amount },
    output,
    steps: [{ tool: field, value: 'n=' + amount }, button],
  })
  const raw = {
    name: 'parse',
    integerRange: { min: 0, max: 60 },
    repeat: true,
    training: [row('14', 'A'), row('28', 'B')],
    heldOut: [{ input: { amount: '42' }, output: 'C' }],
  }
  const draft = await proposeWindow(root, pin, raw, true)
  const review = await recordWindow(draft.file, { out })
  assert.deepEqual(review.dialog, dialog)
  assert.equal(review.executed, false)
  assert.deepEqual(review.executions[2], [{ tool: field, value: 'n=42' }, { tool: button }])
  const approved = {
    ...m.source,
    selected: [field, button],
    task: draft.lesson,
    approval: m.identity.approval,
    trials: true,
  }
  desktopSource.parse(approved)
  for (const patch of [
    { menus: ['Tools'] },
    { selected: [button, field] },
    { image: undefined },
    { blankDocument: 'new' },
    { selectionText: true },
    { task: { ...draft.lesson, repeat: undefined } },
  ])
    assert.equal(desktopSource.safeParse({ ...approved, ...patch }).success, false)
  for (const change of [
    { repeat: undefined },
    { search: [field, button] },
    { compose: field },
    { training: raw.training.map((r) => ({ ...r, steps: [...r.steps, button] })) },
    { training: raw.training.map((r) => ({ ...r, steps: [button, r.steps[0]] })) },
    { training: raw.training.map((r) => ({ ...r, steps: undefined })) },
  ])
    await assert.rejects(
      proposeWindow(root, pin, { ...raw, ...change }, false),
      /WINDOW_(?:SCOPE|MODE)/,
    )
  assert.notEqual(
    desktopApproval(m.source, {
      ...m.identity,
      dialog: { ...dialog, columns: ['Result', 'Item'] },
    }),
    m.identity.approval,
  )
  assert.notEqual(
    desktopApproval({ ...m.source, openDialog: ['Tools', 'Other…'] }, m.identity),
    m.identity.approval,
  )
  await writeFile(
    file,
    JSON.stringify({ ...m, source: { ...m.source, openDialog: ['Tools', 'Other…'] } }),
  )
  await assert.rejects(recordWindow(draft.file, { out }), /LIVE_PIN/)
})

test('window proposal only uses training to nominate controls and binds the host preview', async (t) => {
  const { propose, file, m, out } = await windowFixture(t)
  const row = (draft, output) => ({ input: { draft }, output })
  const task = {
    name: 'draft_status',
    repeat: true,
    training: [row('First\nline', '10'), row('Second', '6')],
    heldOut: [row('Third', '5')],
  }
  const draft = await propose(task, true)
  assert.deepEqual(
    draft.suggestion.controls.map((c) => c.name),
    [field],
  )
  const changed = await propose({ ...task, heldOut: [row('Fourth', '6')] })
  assert.deepEqual(changed.suggestion.controls, draft.suggestion.controls)
  assert.notEqual(changed.suggestion.approval, draft.suggestion.approval)
  await assert.rejects(propose({ ...task, name: 'delete' }), /WINDOW_NO_PROPOSAL/)
  await writeFile(
    file,
    JSON.stringify({ ...m, source: { ...m.source, file: m.source.file + '2' } }),
  )
  await assert.rejects(recordWindow(draft.file, { out }), /LIVE_PIN/)
})
