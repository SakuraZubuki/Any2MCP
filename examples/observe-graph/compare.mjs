import { Command } from 'commander'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { using } from '../walkthrough/support.mjs'
import { session } from './session.mjs'

const opts = new Command().requiredOption('--out <directory>').option('--installed').parse().opts()
const root = resolve(opts.out)
await mkdir(dirname(root), { recursive: true, mode: 0o700 })
await mkdir(root, { mode: 0o700 })
const cases = []
// Independent face-price and fee schedules for this synthetic benchmark.
// Nothing here is supplied to discovery except the two observed amounts.
for (const [i, oldPrice] of [128, 185, 210, 96, 180, 260].entries()) {
  for (const [j, newPrice] of [168, 158, 298, 159, 240, 210].entries()) {
    const input = { original: 'OLD-0' + (i + 1), replacement: 'NEW-0' + (j + 1) }
    const face = newPrice - oldPrice
    const total = face + [8, 8, 8, 8, 12, 15][j] - [8, 8, 8, 8, 8, 11][i]
    cases.push({ input, example: i === j && i < 4, expected: { face, total }, actual: {} })
  }
}
const reports = {}
for (const [kind, values, column] of [
  ['face', ['128', '185'], 2],
  ['total', ['136', '193'], 3],
]) {
  const app = await session({ out: join(root, kind), installed: opts.installed })
  const tie = await app.train({ step: 'compare', approved: true })
  assert.deepEqual(tie.columns, [2, 3])
  await app.train({ step: 'view', source: 1 })
  const result = await app.train({ step: 'apply', source: 1, values })
  assert.equal(result.column, column, result.error)
  assert.equal(result.passed, 4)
  const { config, report, name } = app.published
  reports[kind] = { pin: report.pin, flow: report.discovery.flow.digest, column }
  await using(config, async ({ client, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [name],
    )
    for (const row of cases) {
      const output = await call(name, row.input)
      assert.deepEqual(output, { extra: String(row.expected[kind]) })
      row.actual[kind] = Number(output.extra)
    }
  })
}
for (const file of [
  'policy.json',
  'original.csv',
  'replacement.tsv',
  'difference.wasm',
  'request.json',
]) {
  const [a, b] = await Promise.all(['face', 'total'].map((d) => readFile(join(root, d, file))))
  assert.deepEqual(a, b, file)
}
assert.equal(reports.face.flow, reports.total.flow)
assert.notEqual(reports.face.pin, reports.total.pin)
const different = cases.filter((c) => c.actual.face !== c.actual.total)
assert.equal(different.length, 16)
assert.ok(different.every((c) => !c.example))
const summary = {
  combinations: cases.length,
  calls: cases.length * 2,
  original: cases.filter((c) => c.example).length,
  newCombinations: cases.filter((c) => !c.example).length,
  different: different.length,
  reports,
}
await writeFile(join(root, 'comparison.json'), JSON.stringify({ summary, cases }, null, 2) + '\n', {
  flag: 'wx',
  mode: 0o600,
})
console.log(JSON.stringify(summary, null, 2))
