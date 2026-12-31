import assert from 'node:assert/strict'
import { mkdir, realpath, copyFile, writeFile } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const dir = resolve(opts.out)
await mkdir(dirname(dir), { mode: 0o700, recursive: true })
await mkdir(dir, { mode: 0o700 })
const root = await realpath(dir)
const { read, save, run } = commands(root, opts.installed)
for (const item of ['desk.py', 'desk.json'])
  await copyFile(new URL(item, import.meta.url), join(root, item))

// Both new implementations change positional order and return a tuple.
// The first also accidentally excludes the last day of the month.
const v2 = [
  'def estimate(first: int, fee: int, span: int):',
  '    if first < 1 or first > span or span < 28 or span > 31 or fee < 1:',
  '        raise ValueError()',
  '    n = span - first + 1',
  '    return (n, (fee * n + span // 2) // span)',
  '',
].join('\n')
const put = (name, s) => writeFile(join(root, name + '.py'), s, { flag: 'wx', mode: 0o600 })
await put('good', v2)
await put(
  'miss',
  v2.replace('n = span - first + 1', 'n = 0 if first == span else span - first + 1'),
)
const name = 'desk_charge'
const sample = (id, rate, cycle, activated, debit, served) => ({
  name: id,
  tool: name,
  input: { rate, cycle, activated },
  expected: { debit, served },
})
const controls = [
  sample('leap_last', '97500', '29', '29', '3362', '1'),
  sample('first', '97500', '31', '1', '97500', '31'),
  sample('short', '54900', '28', '28', '1961', '1'),
  sample('period', '54900', '29', '28', '3786', '2'),
]
await save('controls.json', { version: 1, cases: controls })
async function learn(key, old) {
  const file = key + '.py'
  const { sourceDigest } = await run('inspect-python', file)
  return run(
    'learn-python',
    file,
    '--name',
    name,
    '--examples',
    'desk.json',
    '--expect-source',
    sourceDigest,
    '--candidate',
    old ? 'estimate' : 'prorate',
    '--confirm-python',
    '--tools',
    key,
    ...(old ? ['--previous', old.file, '--pin', old.fingerprint] : []),
  )
}
const args = (module, tools = module) => [
  '--tools',
  tools,
  '--only',
  name,
  '--allow-python',
  module + '.py',
  '--allow-function',
  name,
]
async function verify(module, tools) {
  const config = await run('config', ...args(module, tools))
  const { args: flags } = config.mcpServers.any2mcp
  assert.ok(flags.includes('--pin'))
  const report = await run('verify', 'controls.json', ...flags.slice(2)).catch((e) => {
    if (e.code !== 1 || !e.stdout) throw e
    return JSON.parse(e.stdout)
  })
  assert.equal(report.summary.executed, controls.length)
  await save((tools ?? module) + '-verification.json', report)
  return { report, config }
}

const prior = await learn('desk')
const original = await verify('desk')
assert.ok(original.report.ok)
const first = await learn('miss', prior)
const { report: failed } = await verify('miss')
assert.equal(first.heldOut, 1)
assert.deepEqual(
  failed.cases.map((r) => r.status),
  ['mismatch', 'passed', 'mismatch', 'passed'],
)
const second = await learn('good', prior)
assert.ok(
  second.changedMethod &&
    second.changedParameters &&
    second.changedProjection &&
    second.changedSource,
)
const check = await verify('good')
assert.ok(check.report.ok)
const compare = await run('diff', 'good', '--tools', 'desk')
await save('diff.json', compare)
await assert.rejects(
  run('promote', 'miss', '--review', compare.review, '--tools', 'desk', '--out', 'wrong'),
  /STALE_REVIEW/,
)
await run('promote', 'good', '--review', compare.review, '--tools', 'desk', '--out', 'released')
const final = await verify('good', 'released')
assert.ok(final.report.ok)
const backup = await verify('desk', 'released/.any2mcp-release/previous')
assert.ok(backup.report.ok)
for (const [id, { config }] of [
  ['current', final],
  ['rollback', backup],
]) {
  await save(id + '.json', config)
  await using(config.mcpServers.any2mcp, async ({ call }) => {
    assert.deepEqual(await call(name, { rate: '3100', cycle: '31', activated: '21' }), {
      debit: '1100',
      served: '11',
    })
  })
}
const summary = {
  original: prior.fingerprint,
  refused: first.fingerprint,
  released: second.fingerprint,
  review: compare.review,
  originalChecks: original.report.summary,
  refusedChecks: failed.summary,
  finalChecks: final.report.summary,
  rollbackChecks: backup.report.summary,
  newParameters: second.parameters,
  newFields: second.fields,
  restarted: true,
}
await save('checks.json', summary)
console.log(JSON.stringify(summary, null, 2))
