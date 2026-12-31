import assert from 'node:assert/strict'
import test from 'node:test'
import { inferRelation, matchesRelation } from '../dist/live/desktop-relation.js'

const row = (a, b, output) => ({ input: { a: String(a), b: String(b) }, output: String(output) })
const triple = (a, b, c, output) => ({
  input: { a: String(a), b: String(b), c: String(c) },
  output: String(output),
})

test('two-field checks are serializable and independent of sample and field order', () => {
  const examples = [row(78, 9, 87), row(23, 55, 78)]
  const sum = inferRelation(examples)
  assert.deepEqual(sum, { op: '+', left: { arg: 'a' }, right: { arg: 'b' } })
  assert.deepEqual(sum, inferRelation([{ input: { b: '55', a: '23' }, output: '78' }, examples[0]]))
  const saved = JSON.parse(JSON.stringify(sum))
  assert.ok(matchesRelation(saved, { b: '0', a: '999999' }, '999999'))
  assert.ok(!matchesRelation(saved, { a: '80', b: '12' }, '812'))
  const product = inferRelation([row(6, 7, 42), row(3, 22, 66)])
  assert.ok(matchesRelation(product, { a: '123', b: '12' }, '1476'))
})

test('exact integer observations distinguish subtraction direction and accept both minus signs', () => {
  const difference = inferRelation([row(28, 15, '−13'), row(4, 29, 25)])
  for (const observed of ['-11', '−11'])
    assert.ok(matchesRelation(difference, { a: '18', b: '7' }, observed))
  for (const observed of ['11', '-011', '-11.0', '-11\n', ' −11', '–11', -11])
    assert.ok(!matchesRelation(difference, { a: '18', b: '7' }, observed))
  for (const observed of ['-0', '−0', '+0', '00'])
    assert.ok(!matchesRelation(difference, { a: '8', b: '8' }, observed))
})

test('three-field grouping removes equivalent signed sums and products without rounding', () => {
  const infer = (f) =>
    inferRelation(
      [
        [17, 5, 3],
        [23, 11, 7],
        [31, 13, 2],
      ].map(([a, b, c]) => triple(a, b, c, f(a, b, c))),
    )
  const input = { a: '47', b: '8', c: '5' }
  assert.ok(
    matchesRelation(
      infer((a, b, c) => a + b + c),
      input,
      '60',
    ),
  )
  assert.ok(
    matchesRelation(
      infer((a, b, c) => a - b - c),
      input,
      '34',
    ),
  )
  assert.ok(
    matchesRelation(
      infer((a, b, c) => a - b + c),
      input,
      '44',
    ),
  )
  assert.ok(
    matchesRelation(
      infer((a, b, c) => (a - b) * c),
      input,
      '195',
    ),
  )
  assert.ok(
    matchesRelation(
      infer((a, b, c) => a * b + c),
      input,
      '381',
    ),
  )
  const product = infer((a, b, c) => a * b * c)
  const large = { a: '999999', b: '999999', c: '999999' }
  assert.ok(matchesRelation(product, large, '999997000002999999'))
  assert.ok(!matchesRelation(product, large, '999997000003000000'))
})

test('division must be exact at each step and cannot silently widen its domain', () => {
  const quotient = inferRelation([row(6, 48, 8), row(11, 99, 9)])
  assert.ok(matchesRelation(quotient, { a: '4', b: '28' }, '7'))
  assert.ok(!matchesRelation(quotient, { a: '0', b: '4' }, '0'))
  assert.ok(!matchesRelation(quotient, { a: '4', b: '29' }, '7'))
  const grouped = inferRelation([triple(42, 3, 2, 7), triple(120, 6, 4, 5), triple(385, 11, 5, 7)])
  assert.ok(matchesRelation(grouped, { a: '60', b: '3', c: '4' }, '5'))
  const scaled = inferRelation([triple(8, 9, 6, 12), triple(10, 21, 15, 14)])
  assert.ok(matchesRelation(scaled, { a: '6', b: '5', c: '10' }, '3'))
  // Both (a*b)/c and (a/c)*b fit, but disagree on which inputs are admissible.
  assert.equal(inferRelation([triple(8, 9, 2, 36), triple(10, 21, 5, 42)]), undefined)
})

test('insufficient, inconsistent, ambiguous or repeated demonstrations do not infer a relation', () => {
  const first = row(3, 5, 8)
  for (const rows of [
    [],
    [first],
    [first, row(3, 8, 11)],
    [first, row(7, 9, 16), { input: { b: '5', a: '3' }, output: '8' }],
    [row(0, 0, 0), row(2, 2, 4)],
    [row(9, 9, 0), row(7, 7, 0)],
    [first, row(7, 9, 174)],
    [first, row(7, 9, '016')],
    [first, { input: { a: '7', c: '9' }, output: '16' }],
    [first, triple(2, 3, 4, 9)],
    [
      { input: { a: '1' }, output: '1' },
      { input: { a: '2' }, output: '2' },
    ],
  ])
    assert.equal(inferRelation(rows), undefined)
})

test('rejects noncanonical arguments, unknown fields and malformed or recursive rules', () => {
  const sum = inferRelation([row(3, 4, 7), row(5, 6, 11)])
  for (const a of ['', ' 2', '2\n', '2.0', '2e0', '+2', '-2', '02', '０２', '1000000', 2, null]) {
    const input = { a, b: '8' }
    assert.equal(inferRelation([row(3, 4, 7), { input, output: '10' }]), undefined)
    assert.ok(!matchesRelation(sum, input, '10'))
  }
  const input = { a: '3', b: '4' }
  assert.ok(!matchesRelation(sum, { ...input, c: '1' }, '7'))
  assert.ok(!matchesRelation(sum, { a: '3' }, '7'))
  const cyclic = { ...sum }
  cyclic.left = cyclic
  for (const invalid of [null, cyclic, { ...sum, op: '^' }, { ...sum, extra: 2 }, { arg: 'a' }])
    assert.ok(!matchesRelation(invalid, input, '7'))
  assert.ok(!matchesRelation({ ...sum, right: { arg: 'a' } }, input, '6'))
})
