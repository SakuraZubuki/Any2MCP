import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseExamples } from '../dist/jsdoc/parse.js'

function block(...lines) {
  return ['/**', ' * @example', ...lines.map((line) => ' * ' + line), ' */'].join('\n')
}
const library = (path) => readFileSync(new URL('../node_modules/' + path, import.meta.url), 'utf8')

test('Acorn finds only example sections of actual JSDoc comments, without loading source or evaluating examples', () => {
  const fake = '/** @example lib.f(1) // => false */'
  const text = [
    '#!/usr/bin/env node',
    'throw Error("never run")',
    'const fake=' + JSON.stringify(fake),
    'const template=`' + fake + '`',
    '// ' + fake,
    '/* @example lib.f(2) // => true */',
    '/**',
    ' * lib.f(3) // => false',
    ' * See @example lib.f(4) // => false',
    ' * @examples lib.f(5) // => false',
    ' * @example',
    " * _.format('a// => b', -1.5, true);",
    " * // => 'a// => b'",
    ' * @returns a formatted value',
    " * _.other('no') // => false",
    ' * @example $$.check(1e2); // === false',
    ' */',
    '/** @example $$.check(1e2); // === false */',
  ].join('\r\n')
  assert.deepEqual(parseExamples(text), {
    blocks: 3,
    rejected: [],
    examples: [
      {
        method: 'format',
        args: ['a// => b', -1.5, true],
        expected: 'a// => b',
        line: 12,
        answerLine: 13,
      },
      { method: 'check', args: [100], expected: false, line: 16, answerLine: 16 },
      { method: 'check', args: [100], expected: false, line: 18, answerLine: 18 },
    ],
  })
})

test('literal spelling is decoded once, including punctuation and Unicode, with original source lines', () => {
  const report = parseExamples(
    block(
      String.raw`a1.under_score('a\'b', "\u8336", false) // === "茶; // === \u8336"`,
      'lib.match(0)',
      '//=> -2',
      'lib.match(0); //=> -2',
    ).replaceAll('\n', '\u2028'),
  )
  assert.deepEqual(report.rejected, [])
  assert.deepEqual(report.examples, [
    {
      method: 'under_score',
      args: ["a'b", '茶', false],
      expected: '茶; // === 茶',
      line: 3,
      answerLine: 3,
    },
    { method: 'match', args: [0], expected: -2, line: 4, answerLine: 5 },
    { method: 'match', args: [0], expected: -2, line: 6, answerLine: 6 },
  ])
})

test('only complete direct calls and primitive arguments and answers are accepted', () => {
  const calls = [
    'run(1)',
    '_.f()',
    '_.f(1,2,3,4)',
    '_.f(...[1])',
    "_.f('a' 1)",
    '_.f(1); _.g(2)',
    '_.f(1);;',
    '_.x.f(1)',
    "_[\'f\'](1)",
    '_.f?.(1)',
    '_?.f(1)',
    '(_).f(1)',
    '(_.f(1))',
    'new _.f(1)',
    'x=_.f(1)',
    '_.f(1) + 2',
    '_.constructor(1)',
    '_.__proto__(1)',
    '_.toString(1)',
    '_.prototype(1)',
    String.raw`_.\u0066(1)`,
    String.raw`\u005f.f(1)`,
  ]
  const invalid = [
    "'SECRET_MARKER'+' suffix'",
    '`abc`',
    'false || true',
    '(123)',
    '7*2',
    'run(1)',
    'x=>x',
    '(function(){throw Error()})()',
    '[1]',
    '{a:1}',
    '/pattern/',
    'null',
    'undefined',
    'NaN',
    'Infinity',
    '1e999',
    '-1e999',
    '-0',
    '-0.00',
    '-1e-999',
    '+1',
    '- -2',
    '2n',
    'this',
    'SECRET_MARKER',
  ]
  const lines = [
    ...calls.map((s) => s + ' // => 1'),
    ...invalid.map((s) => '_.run(' + s + ') // => true'),
    ...invalid.map((s) => '_.run(1) // === ' + s),
    "_.run(1) // => 'SECRET_MARKER'; _.run(2)",
    '_.run(1) // => 2 // trailing',
  ]
  const { examples, rejected } = parseExamples(block(...lines))
  assert.deepEqual(examples, [])
  assert.equal(rejected.length, lines.length)
  for (const [i, record] of rejected.entries()) {
    assert.deepEqual(Object.keys(record), ['line', 'reason'])
    assert.equal(record.line, i + 3)
    assert.match(record.reason, /^(?:SYNTAX|METHOD|ARITY|ARGUMENT|CALL|ANSWER)$/)
  }
  assert.doesNotMatch(JSON.stringify(rejected), /SECRET_MARKER/)
})

test('answers belong only to their line or the immediately preceding call, with no ambiguity or cross-tag inference', () => {
  const report = parseExamples(
    block(
      'a.f(1)',
      '',
      '// => 1',
      'a.f(2) // => 2',
      '// => 3',
      'a.f(3)',
      '// === 3',
      '// === 4',
      'a.f(4) // == 4',
      'a.f(5)',
      '@returns',
      '// => 5',
      '@example',
      '@example',
      'a.f(6) // => 6',
    ),
  )
  assert.deepEqual(report.examples, [
    { method: 'f', args: [6], expected: 6, line: 17, answerLine: 17 },
  ])
  assert.deepEqual(report.rejected, [
    { line: 3, reason: 'MISSING' },
    { line: 5, reason: 'ORPHAN' },
    { line: 6, reason: 'AMBIGUOUS' },
    { line: 8, reason: 'AMBIGUOUS' },
    { line: 11, reason: 'MISSING' },
    { line: 12, reason: 'MISSING' },
    { line: 15, reason: 'EMPTY' },
  ])
})

test('bounds reject whole libraries or individual samples without echoing source', () => {
  for (const text of [
    '//' + '茶'.repeat(350_000),
    '('.repeat(97) + '0' + ')'.repeat(97),
    block(...Array(4097).fill('lib.f(1) // => 1')),
    '/** @example */\n'.repeat(2049),
    ';'.repeat(120001),
  ])
    assert.throws(() => parseExamples(text), { message: 'JSDOC_LIMIT' })
  assert.throws(() => parseExamples('broken(SECRET_MARKER'), { message: 'JSDOC_SOURCE' })
  const { rejected, examples } = parseExamples(
    block(
      '_.f(' + '('.repeat(10) + '1' + ')'.repeat(10) + ') // => 1',
      "_.f('" + 'x'.repeat(4097) + "') // => 1",
      "_.f(1) // => '" + 'x'.repeat(20481) + "'",
      '_.f(2) // => 3',
    ),
  )
  assert.deepEqual(
    rejected.map((r) => r.reason),
    ['LIMIT', 'ARGUMENT', 'LIMIT'],
  )
  assert.equal(examples.length, 1)
})

test('pinned development libraries yield reproducible evidence without importing them', () => {
  const lodash = parseExamples(library('lodash/lodash.js'))
  assert.equal(lodash.blocks, 306)
  assert.equal(lodash.examples.length, 131)
  assert.equal(new Set(lodash.examples.map((x) => x.method)).size, 65)
  assert.deepEqual(
    lodash.examples.filter((x) => x.method === 'kebabCase').map((x) => [x.line, x.answerLine]),
    [
      [14400, 14401],
      [14403, 14404],
      [14406, 14407],
    ],
  )
  const inflection = parseExamples(library('inflection/lib/inflection.js'))
  assert.equal(inflection.blocks, 16)
  assert.equal(inflection.examples.length, 32)
  assert.equal(new Set(inflection.examples.map((x) => x.method)).size, 14)
  assert.deepEqual(
    inflection.examples
      .filter((x) => x.method === 'pluralize')
      .map((x) => [x.line, x.answerLine, x.args.length]),
    [
      [608, 608, 1],
      [609, 609, 1],
      [610, 610, 1],
      [611, 611, 2],
    ],
  )
  assert.deepEqual(
    inflection.rejected.filter((r) => r.reason === 'SYNTAX').map((r) => r.line),
    [644, 645, 646],
  )
  assert.equal(inflection.examples.filter((x) => x.method === 'foreign_key').length, 2)
  assert.equal(inflection.examples.filter((x) => x.method === 'foreignKey').length, 0)
})
