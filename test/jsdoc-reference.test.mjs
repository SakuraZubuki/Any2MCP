import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareJsdoc } from '../dist/jsdoc/reference.js'

async function fixture(t, rows, markdown) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-docs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'lib.cjs'),
    reference = join(dir, 'README.md')
  await writeFile(
    file,
    [
      'throw Error("Never load this source")',
      '/** @example',
      ...rows.map((line) => ' * ' + line),
      ' */',
    ].join('\n'),
  )
  await writeFile(reference, markdown.join('\r\n'))
  return { file, reference, dir }
}

test('Inflection README has two conflicting examples, both attributed to their original lines', async () => {
  const base = fileURLToPath(new URL('../node_modules/inflection/', import.meta.url))
  const file = join(base, 'lib/inflection.js'),
    reference = join(base, 'README.md')
  const report = await compareJsdoc(file, reference)
  const digest = async (path) =>
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
  assert.equal(report.sourceDigest, await digest(file))
  assert.equal(report.referenceDigest, await digest(reference))
  assert.equal(report.authorization, 'none')
  assert.equal(report.sourceExamples, 32)
  assert.equal(report.referenceExamples, 35)
  assert.equal(report.matches.length, 28)
  assert.equal(report.sourceOnly.length, 2)
  assert.equal(report.referenceOnly.length, 5)
  assert.deepEqual(report.conflicts, [
    {
      method: 'pluralize',
      sourceLine: 609,
      sourceAnswerLine: 609,
      referenceLine: 76,
      referenceAnswerLine: 76,
    },
    {
      method: 'inflect',
      sourceLine: 650,
      sourceAnswerLine: 650,
      referenceLine: 140,
      referenceAnswerLine: 140,
    },
  ])
  assert.doesNotMatch(
    JSON.stringify(report),
    /octop|people|sourceExpected|referenceExpected|args|README\.md|node_modules/,
  )
  const shown = await compareJsdoc(file, reference, true)
  assert.deepEqual(
    shown.conflicts.map((x) => [x.args, x.sourceExpected, x.referenceExpected]),
    [
      [['octopus'], 'octopuses', 'octopi'],
      [['octopus', 2], 'octopuses', 'octopi'],
    ],
  )
  assert.deepEqual(
    shown.rejected.source.filter((e) => e.reason === 'SYNTAX').map((e) => e.line),
    [644, 645, 646],
  )
})

test('only indented or JS-fenced examples are compared, preserving types, escapes and call/answer lines', async (t) => {
  const { file, reference } = await fixture(
    t,
    [
      'a.size(1)',
      "// => 'PRIVATE_RESULT'",
      String.raw`a.mark('*\/') // => true`,
      "a.size(2) // => 'PRIVATE_SOURCE'",
      'a.fit(false, -2.5) // => 1',
    ],
    [
      "b.size(1) // => 'prose'",
      '',
      '    b.size(1);',
      "    // === 'PRIVATE_RESULT'",
      '',
      '```python',
      "    b.size(1) // => 'foreign'",
      '```',
      '~~~JavaScript',
      "b.mark('*/') // === true",
      "b.size('1') // => 'PRIVATE_REFERENCE'",
      '~~~',
      '```js',
      'b.fit(false,-2.5)',
      "// => '1'",
      '```',
      'Not code',
      "    b.size(1) // => 'continuation'",
    ],
  )
  const report = await compareJsdoc(file, reference)
  assert.deepEqual(report.matches, [
    {
      method: 'size',
      sourceLine: 3,
      sourceAnswerLine: 4,
      referenceLine: 3,
      referenceAnswerLine: 4,
    },
    {
      method: 'mark',
      sourceLine: 5,
      sourceAnswerLine: 5,
      referenceLine: 10,
      referenceAnswerLine: 10,
    },
  ])
  assert.deepEqual(report.conflicts, [
    {
      method: 'fit',
      sourceLine: 7,
      sourceAnswerLine: 7,
      referenceLine: 14,
      referenceAnswerLine: 15,
    },
  ])
  assert.deepEqual(report.referenceOnly, [
    { method: 'size', referenceLine: 11, referenceAnswerLine: 11 },
  ])
  assert.deepEqual(report.sourceOnly, [{ method: 'size', sourceLine: 6, sourceAnswerLine: 6 }])
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_|\*\/|lib.cjs|args/)
  const shown = await compareJsdoc(file, reference, true)
  assert.equal(shown.matches[1].args[0], '*/')
  assert.equal(shown.sourceOnly[0].sourceExpected, 'PRIVATE_SOURCE')
  assert.equal(shown.referenceOnly[0].referenceExpected, 'PRIVATE_REFERENCE')
  assert.equal(shown.conflicts[0].sourceExpected, 1)
  assert.equal(shown.conflicts[0].referenceExpected, '1')
})

test('duplicate calls cannot conceal an opposing answer, and invalid rows stay redacted even in expanded output', async (t) => {
  const { file, reference } = await fixture(
    t,
    ['a.step(1) // => true', 'a.step(1) // => false'],
    [
      '\tb.step(1) // => true',
      '\tb.step(1) // => true',
      '',
      '```js',
      'b.step(SECRET_NAME) // => 1',
      'b.step(1) // => SECRET_NAME',
      'b.step(1) // => 1',
      '// => 2',
      'b.step(1)',
      '```',
      '```js',
      'b.step(1) // => true',
    ],
  )
  const report = await compareJsdoc(file, reference, true)
  assert.equal(report.matches.length, 2)
  assert.equal(report.conflicts.length, 2)
  assert.deepEqual(report.rejected.reference, [
    { line: 5, reason: 'ARGUMENT' },
    { line: 6, reason: 'ANSWER' },
    { line: 7, reason: 'AMBIGUOUS' },
    { line: 9, reason: 'MISSING' },
    { line: 11, reason: 'UNCLOSED' },
  ])
  assert.doesNotMatch(JSON.stringify(report), /SECRET_NAME/)
})

test('bounded regular UTF-8 references only, with no path or value in failures', async (t) => {
  const { file, reference, dir } = await fixture(
    t,
    ['a.step(1)//=>true'],
    ['    b.step(1)//=>true'],
  )
  const link = join(dir, 'link.md')
  await symlink(reference, link)
  for (const name of [link, file, dir, join(dir, 'missing.md')])
    await assert.rejects(compareJsdoc(file, name), { message: 'JSDOC_REFERENCE' })
  for (const bytes of [Buffer.from([255]), Buffer.from([0]), Buffer.alloc(524289, 32)]) {
    await writeFile(reference, bytes)
    await assert.rejects(compareJsdoc(file, reference), { message: 'JSDOC_REFERENCE' })
  }
  await writeFile(reference, Buffer.alloc(524288, 32))
  assert.equal((await compareJsdoc(file, reference)).referenceExamples, 0)
  await writeFile(reference, '    b.f(1) // => 1\n'.repeat(4097))
  await assert.rejects(compareJsdoc(file, reference), { message: 'JSDOC_LIMIT' })
})

test('a large duplicate cross-product fails before emitting a partial comparison', async (t) => {
  const row = 'a.step(1)//=>true'
  const { file, reference } = await fixture(t, Array(91).fill(row), Array(91).fill('    ' + row))
  await assert.rejects(compareJsdoc(file, reference), { message: 'JSDOC_LIMIT' })
})
