import assert from 'node:assert/strict'
import test from 'node:test'
import { expandTrace, inferTrace } from '../dist/live/desktop-trace.js'

const keyNames = ['w', 'p', 'm', 'h', 't', 'a', 'v', 'u', 'e', 'q']
const controls = [
  ...keyNames.map((name, i) => ({ name, kind: 'press', label: String(i) })),
  { name: 'start', kind: 'menu', label: '白鹭' },
  { name: 'split', kind: 'press', label: 'Crane' },
  { name: 'title', kind: 'text', label: 'Ibis' },
  { name: 'body', kind: 'multiline', label: 'Owl' },
  { name: 'slider', kind: 'range', label: 'Finch' },
]
const push = (tool) => ({ tool })
const keys = (value) => Array.from(value, (ch) => push(keyNames[Number(ch)]))
const row = (input, steps) => ({ input, steps, output: 'not part of the plan' })
const lesson = (values, actions = keys) => values.map((x) => row({ x }, actions(x)))

test('desktop trace binds direct values and repeated references in demonstration order', () => {
  const record = ({ note, level, id }) => [
    { tool: 'slider', value: level },
    push('start'),
    { tool: 'body', value: note },
    { tool: 'title', value: id },
    { tool: 'body', value: note },
  ]
  const training = [
    { id: 'alpha', note: '松树\n蓝', level: '2' },
    { level: '36', id: 'beta', note: 'hills' },
  ].map((input) => row(input, record(input)))
  const plan = inferTrace(training, controls)
  assert.deepEqual(plan, {
    steps: [
      { kind: 'value', tool: 'slider', input: 'level' },
      { kind: 'fixed', tool: 'start' },
      { kind: 'value', tool: 'body', input: 'note' },
      { kind: 'value', tool: 'title', input: 'id' },
      { kind: 'value', tool: 'body', input: 'note' },
    ],
    digits: {},
  })
  const fresh = { id: 'delta', note: '松树\n绿', level: '12' }
  assert.deepEqual(expandTrace(JSON.parse(JSON.stringify(plan)), fresh), record(fresh))
})

test('variable-width presses can repeat, keep zeroes and share only observed input keys', () => {
  const record = ({ top, base, tag }) => [
    push('e'), // A fixed 8 must not teach the input alphabet.
    ...keys(base),
    push('split'),
    ...keys(top),
    { tool: 'title', value: tag },
    ...keys(base),
  ]
  const training = [
    { top: '3', base: '100', tag: 'a' },
    { top: '40', base: '12', tag: 'b' },
    { top: '0042', base: '1', tag: 'c' },
  ].map((input) => row(input, record(input)))
  const plan = inferTrace(training, controls)
  assert.deepEqual(plan.digits, { 0: 'w', 1: 'p', 2: 'm', 3: 'h', 4: 't' })
  assert.deepEqual(inferTrace([...training].reverse(), [...controls].reverse()), plan)
  for (const t of training) assert.deepEqual(expandTrace(plan, t.input), t.steps)
  const fresh = { top: '101', base: '0044', tag: 'd' }
  assert.deepEqual(expandTrace(plan, fresh), record(fresh))
  for (const base of ['', '8', '5', '1.2', '４', ' 1', '2\n']) {
    assert.throws(() => expandTrace(plan, { ...fresh, base }), /DESKTOP_TRACE_DIGIT/)
  }
})

test('a fixed press and a digit field can exchange positions until an extra trace separates them', () => {
  const ambiguous = lesson(['1', '11'], (x) => [push('p'), ...keys(x)])
  assert.throws(() => inferTrace(ambiguous, controls), /DESKTOP_TRACE_AMBIGUOUS/)
  const plan = inferTrace(
    [...ambiguous, ...lesson(['2'], (x) => [push('p'), ...keys(x)])],
    controls,
  )
  assert.deepEqual(expandTrace(plan, { x: '22' }), [push('p'), push('m'), push('m')])
})

test('traces accept a whole spoken digit but refuse an alternative caption for the same key', () => {
  const rows = lesson(['1', '12', '221'])
  const named = controls.map((c) => (c.name === 'p' ? { ...c, label: 'ONE' } : c))
  assert.deepEqual(expandTrace(inferTrace(rows, named), { x: '112' }), keys('112'))
  const twin = { ...controls[1], name: 'twin' }
  assert.throws(() => inferTrace(rows, [...named, twin]), /TRACE_AMBIGUOUS/)
  for (const label of ['one more', '1st', 'ONE!', 'ＯＮＥ']) {
    const changed = controls.map((c) => (c.name === 'p' ? { ...c, label } : c))
    assert.throws(() => inferTrace(rows, changed), /TRACE_UNMATCHED/)
  }
})

test('equivalent field assignments are ambiguous even if a suffix is identical', () => {
  const trace = (x, y) =>
    row({ x, y }, [{ tool: 'title', value: y }, { tool: 'body', value: x }, push('split')])
  const pair = [trace('a', 'a'), trace('b', 'b')]
  assert.throws(() => inferTrace(pair, controls), /DESKTOP_TRACE_AMBIGUOUS/)
  const plan = inferTrace([...pair, trace('a', 'c')], controls)
  assert.deepEqual(expandTrace(plan, { x: 'd', y: 'e' }), trace('d', 'e').steps)
})

test('only approved controls and observed unambiguous ASCII digit presses can be replayed', () => {
  const training = lesson(['1', '2'])
  assert.throws(() => inferTrace(training, controls.slice(2)), /DESKTOP_TRACE_SCOPE/)
  assert.throws(() => inferTrace(training, [...controls, controls[1]]), /DESKTOP_TRACE_SCOPE/)
  const twin = { name: 'another', kind: 'press', label: '1' }
  const conflict = [training[0], row({ x: '12' }, [push('another'), push('m')])]
  assert.throws(() => inferTrace(conflict, [...controls, twin]), /DESKTOP_TRACE_AMBIGUOUS/)
  for (const replacement of [{ kind: 'menu' }, { label: '１' }, { label: '10' }]) {
    const modified = controls.map((c) => (c.name === 'p' ? { ...c, ...replacement } : c))
    assert.throws(() => inferTrace(training, modified), /DESKTOP_TRACE_UNMATCHED/)
  }
  for (const action of [
    push('unknown'),
    push('title'),
    { tool: 'start', value: '1' },
    { tool: 'p', value: '1' },
    { tool: 'p', extra: 'not a parameter' },
  ]) {
    assert.throws(
      () => inferTrace([row({ x: '1' }, [action]), training[1]], controls),
      /DESKTOP_TRACE_SCOPE/,
    )
  }
})

test('unknown fragments, constant text, unused fields and unvaried inputs fail closed', () => {
  const good = lesson(['1', '2'])
  const bad = [row({ x: '1' }, [push('split'), push('p')]), good[1]]
  assert.throws(() => inferTrace(bad, controls), /DESKTOP_TRACE_UNMATCHED/)
  const literal = lesson(['1', '2'], (x) => [{ tool: 'body', value: 'private' }, ...keys(x)])
  assert.throws(() => inferTrace(literal, controls), /^Error: DESKTOP_TRACE_UNMATCHED$/)
  const extra = good.map((t, i) => ({ ...t, input: { ...t.input, extra: 'tag-' + i } }))
  assert.throws(() => inferTrace(extra, controls), /DESKTOP_TRACE_UNUSED_INPUT/)
  assert.throws(() => inferTrace([good[0], good[0]], controls), /DESKTOP_TRACE_VARY/)
  assert.throws(() => inferTrace([extra[0], good[1]], controls), /DESKTOP_TRACE_INPUT/)
})

test('both the training set and complete expanded action count are bounded', () => {
  const training = lesson(['1', '12'], (x) => [...keys(x), ...keys(x)])
  const plan = inferTrace(training, controls)
  assert.equal(expandTrace(plan, { x: '1'.repeat(12) }).length, 24)
  assert.throws(() => expandTrace(plan, { x: '1'.repeat(13) }), /DESKTOP_TRACE_LIMIT/)
  for (const input of [{}, { x: 1 }, { x: '1', extra: '2' }])
    assert.throws(() => expandTrace(plan, input), /DESKTOP_TRACE_INPUT/)
  for (const rows of [
    [],
    training.slice(1),
    Array(4).fill(training).flat(),
    lesson(['1', '2'.repeat(25)]),
  ])
    assert.throws(() => inferTrace(rows, controls), /DESKTOP_TRACE_LIMIT/)
})
