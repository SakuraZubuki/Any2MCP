import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, lstat } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { staffing } from './templates.mjs'
import { writeTemplate } from './workbook.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, save } = commands(root, opts.installed)
const name = 'staff_count'
const cases = JSON.parse(await readFile(new URL('./staffing.json', import.meta.url), 'utf8'))
await save('lesson.json', cases)
await save('uncertain.json', [cases[0], cases[1], cases[3]])
await staffing(join(root, 'before.xlsx'))
await staffing(join(root, 'changed.xlsx'), true)
// A compatible rewrite moves the input and result, keeps the threshold
// and contains a deliberately stale cache on the third result.
await writeTemplate(
  join(root, 'moved.xlsx'),
  ['Inside', 'Extra', 'Total', 'Rooms', 'Old'],
  [1, 5, 9, 12].map((n, i) => {
    const r = i + 2
    return [
      { formula: 'D' + r + '*2' },
      { formula: 'IF(D' + r + '>3,2,1)' },
      { formula: 'A' + r + '+B' + r, ...(i === 2 ? { cache: 0 } : {}) },
      n,
      { formula: 'A' + r + '+1' },
    ]
  }),
)
const pins = {}
for (const stem of ['before', 'moved', 'changed']) {
  const report = await run('inspect-sheet', stem + '.xlsx')
  await save(stem + '-preview.json', report)
  pins[stem] = report.sourceDigest
  if (stem === 'moved') assert.deepEqual(report.conflicts, [{ column: 'C', row: 4 }])
  else {
    assert.equal(report.cached, 16)
    assert.deepEqual(report.conflicts, [])
  }
}
const learn = (stem, out, file = 'lesson.json', ...previous) =>
  run(
    'learn-sheet',
    stem + '.xlsx',
    '--pin',
    pins[stem],
    '--name',
    name,
    '--examples',
    file,
    '--tools',
    out,
    '--confirm-sheet',
    ...previous,
  )
const rejected = []
async function refuse(out, cmd, reason) {
  await assert.rejects(cmd, new RegExp(reason))
  await assert.rejects(lstat(join(root, out, name + '.json')), { code: 'ENOENT' })
  rejected.push(reason)
}
await refuse('pending', learn('before', 'pending', 'uncertain.json'), 'SHEET_AMBIGUOUS')
const comparison = await run(
  'compare-sheet',
  'before.xlsx',
  '--pin',
  pins.before,
  '--examples',
  'uncertain.json',
  '--confirm-sheet',
  '--show-examples',
)
assert.equal(comparison.status, 'question')
const { input, alternatives } = comparison.question
assert.deepEqual(input, { rooms: '4' })
assert.deepEqual(
  alternatives.map((t) => t.prediction.proctors),
  ['9', '10'],
)
await save('question.json', comparison)
// The independent staffing policy fixture supplies the answer. Never copy
// a candidate prediction into the demonstration or touch the final row.
assert.deepEqual(cases[2], { input, output: { proctors: '10' } })
const old = await learn('before', 'original')
const prior = ['--previous', old.file]
await refuse('drifted', learn('changed', 'drifted', 'lesson.json', ...prior), 'SHEET_NO_MATCH')
const relabeled = structuredClone(cases)
relabeled[1].output.proctors = '8'
await save('relabeled.json', relabeled)
await refuse('altered', learn('changed', 'altered', 'relabeled.json', ...prior), 'SHEET_PREVIOUS')
const moved = await learn('moved', 'approved', 'lesson.json', ...prior)
assert.equal(moved.previous.sourceDigest, pins.before)
assert.ok(moved.previous.mappingChanged && moved.previous.graphChanged)
assert.deepEqual(old.outputs, [{ name: 'proctors', column: 'E' }])
assert.deepEqual(moved.outputs, [{ name: 'proctors', column: 'C' }])
const verified = []
for (const [stem, tools] of [
  ['before', 'original'],
  ['moved', 'approved'],
]) {
  const config = await run(
    'config',
    '--tools',
    tools,
    '--allow-sheet',
    stem + '.xlsx',
    '--allow-sheet-tool',
    name,
    '--only',
    name,
  )
  await save(stem + '-mcp.json', config)
  await using(config.mcpServers.any2mcp, async ({ client, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [name],
    )
    for (const [rooms, proctors] of [
      ['6', '14'],
      ['14', '30'],
    ]) {
      const output = await call(name, { rooms })
      assert.deepEqual(output, { proctors })
      verified.push({ stem, rooms, ...output })
    }
  })
}
const checks = {
  fitting: comparison.fitting,
  question: comparison.question,
  from: [old.inputs, old.outputs],
  to: [moved.inputs, moved.outputs],
  stale: moved.conflicts,
  rejected,
  verified,
}
await save('checks.json', checks)
console.log(JSON.stringify(checks, null, 2))
