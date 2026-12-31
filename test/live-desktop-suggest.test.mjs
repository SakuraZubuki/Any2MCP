import assert from 'node:assert/strict'
import test from 'node:test'
import { suggestControls } from '../dist/live/desktop-task-suggest.js'

// Synthetic equivalents of the public preview metadata. Tool IDs do not
// encode an application, location, command or field type.
const field = (name, kind, label, groups = [], extra = {}) => ({
  name,
  title: [...groups, label].join(' › '),
  control: { kind, label, groups, ...extra },
})
const range = (name, label, min = 0, max = 255, groups = []) =>
  field(name, 'range', label, groups, { min, max })
const menu = (name, label, ...groups) => field(name, 'menu', label, groups, { disabled: true })
const rows = (key, ...pairs) =>
  pairs.map(([value, output]) => ({ input: { [key]: value }, output }))
function names(preview, training, task) {
  const result = suggestControls(preview, training, task)
  assert.deepEqual(result, suggestControls([...preview].reverse(), [...training].reverse(), task))
  if (!result) return
  assert.ok(result.controls.length <= 16)
  for (const suggestion of result.controls) {
    assert.deepEqual(Object.keys(suggestion).sort(), ['name', 'reason', 'title'])
    assert.equal(suggestion.title, preview.find((c) => c.name === suggestion.name).title)
    assert.ok(suggestion.reason.length)
  }
  return result.controls.map((c) => c.name)
}

test('field names separate three channels with the same bounds from other numeric controls', () => {
  const controls = [
    range('dim', 'Opacity:'),
    range('b', 'Blue:'),
    field('x', 'text', 'Color Name:'),
    range('v', 'Value:', 0, 100),
    range('r', 'Red:'),
    range('g', 'Green:'),
    field('save', 'press', 'Save'),
  ]
  const training = [
    { input: { red: '13', green: '82', blue: '174' }, output: '#0d52ae' },
    { input: { red: '207', green: '44', blue: '106' }, output: '#cf2c6a' },
  ]
  assert.deepEqual(names(controls, training, 'to_hex'), ['b', 'g', 'r'])
  assert.doesNotMatch(
    JSON.stringify(suggestControls(controls, training, 'to_hex')),
    /0d52ae|174|207/,
  )
  for (const red of ['256', '013', '2e2', '-0']) {
    const changed = structuredClone(training)
    changed[0].input.red = red
    assert.equal(names(controls, changed, 'to_hex'), undefined)
  }
})

test('a numeric field and the direction of every observation narrow a reviewed menu', () => {
  const controls = [
    field('plain', 'text', 'Text'),
    field('other', 'text', 'Text to copy:'),
    range('size', 'Font Size', 5, 400),
    range('width', 'Width', 0, 100),
    menu('less', 'Zoom Out', 'View'),
    menu('more', 'Zoom In', 'View'),
    menu('normal', 'Normal Size', 'View'),
  ]
  const up = rows('points', ['11', '13.0'], ['17', '20.0'])
  assert.deepEqual(names(controls, up, 'preview_size'), ['size', 'more'])
  assert.deepEqual(
    names(controls, rows('points', ['24', '20.0'], ['17', '14.0']), 'preview_size'),
    ['size', 'less'],
  )
  assert.equal(
    names(controls, rows('points', ['11', '13.0'], ['17', '14.0']), 'preview_size'),
    undefined,
  )
  assert.equal(
    names([...controls, menu('duplicate', 'Zoom In', 'Other')], up, 'preview_size'),
    undefined,
  )
})

test('reviewed text operations may become enabled after selection, without inventing a menu', () => {
  const controls = [
    field('plain', 'text', 'Text'),
    field('body', 'multiline', 'Document'),
    menu('all', 'Select All', 'Edit'),
    menu('delete', 'Delete', 'Edit'),
    menu('join', 'Join Lines', 'Edit', 'Format'),
    menu('upper', 'All Upper Case', 'Edit', 'Change Case'),
    menu('title', 'Title Case', 'Edit', 'Change Case'),
  ]
  const join = rows('lines', ['Blue\nRose\nSun', 'Blue Rose Sun'], ['Tree\n27', 'Tree 27'])
  const title = rows('headline', ['blue moon', 'Blue Moon'], ['river bank', 'River Bank'])
  assert.deepEqual(names(controls, join, 'join_lines'), ['body', 'all', 'join'])
  assert.deepEqual(names(controls, title, 'title_case'), ['body', 'all', 'title'])
  assert.deepEqual(names(controls.slice(0, 2), join, 'join_lines'), ['body'])
  assert.equal(
    names([...controls, menu('extra', 'Join Lines', 'View')], join, 'join_lines'),
    undefined,
  )
})

test('generic forms respect groups, mixed domains and explicit task phrases', () => {
  const preview = [
    range('a', 'Length (cm)', 1, 80, ['Front']),
    range('b', 'Length (cm)', 1, 80, ['Rear']),
    field('batch', 'text', 'Batch ID:'),
    field('estimate', 'press', 'Calculate'),
    field('other', 'press', 'Convert'),
    field('submit', 'press', 'Submit'),
  ]
  const training = [
    { input: { length: '32', batchId: 'L7' }, output: 'R7' },
    { input: { length: '76', batchId: 'L8' }, output: 'R8' },
  ]
  assert.deepEqual(names(preview, training, 'calculate_rear'), ['batch', 'b', 'estimate'])
  assert.equal(names(preview, training, 'calculate'), undefined)
  assert.equal(names(preview, training, 'rear'), undefined)
  assert.equal(names(preview.slice(0, 1), training, 'calculate_rear'), undefined)
})

test('protected fields, unsafe groups, ambiguous labels and button-only keypads are withheld', () => {
  const training = rows('amount', ['10', 'A'], ['20', 'B'])
  for (const label of ['API key', 'Password', 'Token', 'File Path', 'Text to copy:', '支付金额'])
    assert.equal(names([field('a', 'text', label)], training, 'quote'), undefined)
  const data = range('a', 'Amount')
  assert.deepEqual(
    names(
      [
        data,
        menu('bad', 'Convert', 'Export'),
        menu('noRoot', 'Calculate'),
        field('send', 'press', 'Send'),
        field('danger', 'press', 'Preview…'),
      ],
      training,
      'quote',
    ),
    ['a'],
  )
  assert.equal(names([data, range('b', 'Ａｍｏｕｎｔ:')], training, 'quote'), undefined)
  assert.equal(names([data], training, 'save'), undefined)
  assert.equal(
    names([field('d', 'press', '1'), field('eq', 'press', '=')], training, 'total'),
    undefined,
  )
  assert.equal(names([data], [], 'quote'), undefined)
})

test('each input needs a separate field and independent changing examples', () => {
  const preview = [range('x', 'Width'), range('y', 'Height')]
  const samples = (a, b) => [
    { input: { width: '12', height: a }, output: 'first' },
    { input: { width: '17', height: b }, output: 'second' },
  ]
  assert.equal(names(preview, samples('12', '17'), 'area'), undefined)
  assert.equal(names(preview, samples('9', '9'), 'area'), undefined)
  assert.equal(names(preview.slice(0, 1), samples('9', '11'), 'area'), undefined)
  assert.deepEqual(names(preview, samples('9', '11'), 'area'), ['y', 'x'])
})
