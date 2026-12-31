import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from '../dist/live/desktop.js'
import { suggestEditor } from '../dist/live/desktop-editor-suggest.js'

const doc = { kind: 'multiline', role: 'TEXT', label: 'Document', value: '' }
const filter = { kind: 'text', role: 'ENTRY', label: 'Text', value: '' }
const edit = (label, ...groups) => ({
  kind: 'menu',
  role: 'MENU_ITEM',
  groups: ['Edit', ...groups],
  label,
})
const view = (...items) => ({
  title: 'Untitled',
  menus: ['File', 'Edit', 'Help'],
  lines: [],
  controls: items.map((item, i) => ({ identifier: '', disabled: false, path: [0, i], ...item })),
})
const select = edit('Select All')
const indent = edit('Increase Indent')
function titles(start) {
  const candidates = inspect(start)
  const before = structuredClone({ candidates, start })
  const result = suggestEditor(candidates, start)
  assert.deepEqual({ candidates, start }, before)
  assert.deepEqual(result, suggestEditor([...candidates].reverse(), start))
  if (!result) return
  assert.ok(result.length >= 2 && result.length <= 7)
  for (const item of result) {
    assert.deepEqual(Object.keys(item).sort(), ['name', 'reason', 'title'])
    assert.equal(candidates.find((c) => c.name === item.name).title, item.title)
    assert.match(item.reason, /\p{Script=Han}/u)
  }
  return result.map((item) => item.title)
}

test('an extra blank field is never nominated, both movement directions require real trials', () => {
  const commands = [
    edit('Toggle Case of Selection', 'Format'),
    edit('Duplicate Line or Selection', 'Commands'),
    edit('Move Line(s) Down', 'Commands'),
    edit('Move Line(s) Up', 'Commands'),
    edit('Increase Indent', 'Format'),
    select,
    edit('Delete Current Line(s)', 'Commands'),
  ]
  for (const start of [
    view(doc, ...commands),
    view(filter, doc, ...commands, edit('Join Lines', 'Format')),
  ])
    assert.deepEqual(titles(start), [
      'Document',
      'Edit › Commands › Duplicate Line or Selection',
      'Edit › Format › Increase Indent',
      'Edit › Commands › Move Line(s) Up',
      'Edit › Commands › Move Line(s) Down',
      'Edit › Select All',
      'Edit › Format › Toggle Case of Selection',
    ])
})

test('renamed movement items remain candidates without exceeding the six-menu budget', () => {
  for (const prefix of ['', 'One ']) {
    const start = view(
      doc,
      select,
      edit('To Uppercase', 'Convert'),
      edit('To Lowercase', 'Convert'),
      edit('To Opposite Case', 'Convert'),
      edit('Strip Trailing Spaces', 'Convert'),
      edit(prefix + 'Line Up', 'Move'),
      edit(prefix + 'Line Down', 'Move'),
      edit('Word Right', 'Move'),
      indent,
      edit('Duplicate Line / Selection'),
    )
    assert.deepEqual(titles(start), [
      'Document',
      'Edit › Duplicate Line / Selection',
      'Edit › Increase Indent',
      'Edit › Convert › Strip Trailing Spaces',
      'Edit › Move › ' + prefix + 'Line Up',
      'Edit › Move › ' + prefix + 'Line Down',
    ])
  }
})

test('case trials can start disabled, require a selection helper, and omit unsupported changes', () => {
  const change = ['All Upper Case', 'All Lower Case', 'Invert Case', 'Title Case'].map((label) => ({
    ...edit(label, 'Change Case'),
    disabled: true,
  }))
  assert.deepEqual(titles(view(doc, select, ...change)), [
    'Document',
    'Edit › Select All',
    'Edit › Change Case › All Upper Case',
    'Edit › Change Case › All Lower Case',
    'Edit › Change Case › Invert Case',
  ])
  assert.equal(titles(view(doc, ...change)), undefined)
  assert.equal(titles(view(doc, select)), undefined)
})

test('only complete captions within approved editing submenus can nominate a command', () => {
  const unsafe = [
    ...[
      'Paste',
      'Cut',
      'Copy',
      'Delete',
      'Undo',
      'Save',
      'Open',
      'Run',
      'Increase Indent…',
      'Duplicate Line to File',
      'Select All and Print',
    ].map((label) => edit(label)),
    { ...indent, groups: ['File'] },
    edit('Increase Indent', 'Clipboard'),
    edit('Increase Indent', 'Run Command'),
    edit('Increase Indent', 'Commands', 'External'),
  ]
  assert.equal(titles(view(doc, ...unsafe)), undefined)
  assert.deepEqual(titles(view(doc, ...unsafe, indent)), ['Document', 'Edit › Increase Indent'])
  for (const menus of [undefined, ['File'], ['Edit', 'Ｅdit']])
    assert.equal(titles({ ...view(doc, indent), menus }), undefined)
})

test('a single empty editable document is required and no other state can be populated', () => {
  for (const start of [
    view(indent),
    view(doc, { ...doc, label: 'Editor' }, indent),
    view({ ...doc, disabled: true }, indent),
    view({ ...doc, label: 'Password' }, indent),
    view({ ...doc, groups: ['Send'] }, indent),
    view({ ...doc, value: ' ' }, indent),
    view(doc, { ...filter, value: 'existing' }, indent),
    view(doc, { kind: 'press', role: 'PUSH_BUTTON', label: 'Run' }, indent),
  ])
    assert.equal(titles(start), undefined)
})

test('ambiguous or stale bindings cannot be replaced by similar looking items', () => {
  for (const extra of [indent, edit('Increase Indent', 'Format'), edit('Ｉncrease Indent')])
    assert.equal(titles(view(doc, indent, extra)), undefined)
  const start = view(doc, indent)
  const candidates = inspect(start)
  assert.equal(suggestEditor(candidates.slice(0, 1), start), undefined)
  assert.equal(suggestEditor(candidates.slice(1), start), undefined)
  for (const patch of [{ path: [1] }, { identifier: 'other' }, { role: 'AXMenuItem' }])
    assert.equal(suggestEditor(candidates, view(doc, { ...indent, ...patch })), undefined)
  candidates[1].name = candidates[0].name
  assert.equal(suggestEditor(candidates, start), undefined)
})
