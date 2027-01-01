import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { effectArgument, effectSamples } from '../dist/live/desktop-effect-samples.js'

const field = (kind, value = '') => ({ kind, value, disabled: false })
const range = (min, max, value) => ({ ...field('range', value), min, max })
const rejected = (control) =>
  assert.throws(() => effectSamples(control), { message: 'DESKTOP_EFFECT_SCOPE' })

test('short text probes exercise case changes and multiline joins without reading labels', () => {
  for (const kind of ['text', 'multiline']) {
    const probes = effectSamples(field(kind))
    assert.equal(probes.length, 3)
    assert.equal(new Set(probes).size, 3)
    assert.deepEqual(probes, effectSamples({ ...field(kind), label: 'different' }))
    const counts = new Set()
    const titles = new Set()
    const joined = new Set()
    for (const s of probes) {
      assert.ok(s.length <= 64)
      assert.match(s, /[A-Z]/)
      const lines = s.split('\n')
      counts.add(lines.length)
      for (const line of lines) assert.match(line, /^[a-zA-Z]+( [a-zA-Z]+)+$/)
      const title = s.replace(/\b[a-z]/g, (c) => c.toUpperCase())
      assert.notEqual(title, s)
      titles.add(title)
      joined.add(lines.join(' '))
    }
    assert.deepEqual(counts, new Set(kind === 'text' ? [1] : [2, 3]))
    assert.equal(titles.size, 3)
    assert.equal(joined.size, 3)
  }
})

test('integer probes spread across the range while omitting the current value and both endpoints', () => {
  const font = { ...range(5, 400, '12.0'), label: 'Font Size' }
  assert.deepEqual(effectSamples(font), ['105', '203', '301'])
  assert.deepEqual(effectSamples(font), effectSamples(range(5, 400, '12')))
  assert.deepEqual(effectSamples(range(-8, -1, '-5.00')), ['-6', '-4', '-3'])
  assert.deepEqual(effectSamples(range(-2, 2, '2')), ['-1', '0', '1'])
  assert.deepEqual(effectSamples(range(0, 5, '2')), ['1', '3', '4'])
  const limit = Number.MAX_SAFE_INTEGER
  for (const [min, max] of [
    [-limit, limit],
    [limit - 5, limit],
    [-limit, -limit + 5],
  ]) {
    const current = min + 2
    const probes = effectSamples(range(min, max, String(current)))
    assert.equal(probes.length, 3)
    assert.equal(new Set(probes).size, 3)
    for (const s of probes) {
      assert.match(s, /^(?:0|-?[1-9][0-9]*)$/)
      assert.ok(min < Number(s) && Number(s) < max && Number(s) !== current)
    }
  }
})

test('refuse disabled, selected, occupied, non-integer or narrow controls', () => {
  for (const control of [field('text'), field('multiline'), range(0, 10, '5')]) {
    rejected({ ...control, selected: 'prior' })
    rejected({ ...control, disabled: true })
  }
  for (const kind of ['menu', 'radio', 'press', 'check']) rejected(field(kind))
  rejected(field('text', ' '))
  rejected(field('multiline', 'prior'))
  for (const value of [
    undefined,
    false,
    2,
    '',
    ' 2',
    '01',
    '0x2',
    '2e0',
    '2.1',
    '2.000000000000001',
    '-1',
    '11',
  ])
    rejected(range(0, 10, value))
  for (const [min, max] of [
    [0, 3],
    [0, 4],
    [4, 0],
    [-0.5, 10],
    [0, 8.5],
    [0, Infinity],
    [NaN, 8],
    [0, Number.MAX_SAFE_INTEGER + 1],
  ])
    rejected(range(min, max, '2'))
})

test('the published integer domain rejects invalid downstream fields before any write', () => {
  const limit = Number.MAX_SAFE_INTEGER
  const validator = new AjvJsonSchemaValidator()
  for (const [min, max] of [
    [0, 255],
    [5, 400],
    [-42, 0],
    [-910, -86],
    [-5, 13],
    [89, 101],
    [-limit, limit],
    [limit - 17, limit],
    [-limit, -limit + 23],
  ]) {
    const field = effectArgument(range(min, max, String(min)))
    const validate = validator.getValidator(
      z.toJSONSchema(z.strictObject({ value: field }), { io: 'input' }),
    )
    for (const value of ['-0', '01', '1.0', '1e1', '+1', ' 5', '', '2\n'])
      assert.equal(validate({ value }).valid, false)
    const inputs = new Set([min - 1, min, min + 1, max - 1, max, max + 1, -limit, limit, 0])
    for (let n = -920; n <= 415; n++) inputs.add(n)
    for (const n of inputs)
      assert.equal(
        validate({ value: String(n) }).valid,
        n >= min && n <= max,
        JSON.stringify({ min, max, n }),
      )
  }
})
