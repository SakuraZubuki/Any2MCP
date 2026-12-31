import { strict as assert } from 'node:assert'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { fixtures, png } from './fixtures.mjs'

const opts = new Command()
  .requiredOption('--out <fresh-directory>')
  .option('--installed')
  .parse()
  .opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { mode: 0o700, recursive: true })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, read, save } = commands(root, opts.installed)
const records = await fixtures(root)
const known = records.slice(0, 3)
const base = (await read('images.json')).items.slice(0, 3)
await save('start.json', { version: 1, items: base })
await save(
  'cases.json',
  known.map(({ image, text }) => ({ input: { image }, output: { serial: text } })),
)

// Fix every unseen number and bitmap before running any reader. Include leading zeroes.
const expected = Array.from({ length: 60 }, (_, i) =>
  String((1049 + 2371 * i) % 10000).padStart(4, '0'),
)
assert.equal(new Set([...records.map((r) => r.text), ...expected]).size, 68)
const tests = []
for (const [i, value] of expected.entries()) {
  const id = 'scan' + (i + 1)
  const file = id + '.png'
  await writeFile(join(root, file), png(value, 300, 128), { mode: 0o600, flag: 'wx' })
  tests.push({ id, file })
}
await save('all.json', { version: 1, items: [...base, ...tests] })
const scope = await run('review-images', 'all.json')
assert.equal(scope.images, 63)
const learn = (file, dir, ...rest) =>
  run(
    'learn-image',
    file,
    '--name',
    'read_mark',
    '--reader',
    'tesseract',
    '--confirm-images',
    '--examples',
    'cases.json',
    '--tools',
    dir,
    ...rest,
  )
const original = await learn('start.json', 'original')
const current = await learn(
  'all.json',
  'candidate',
  '--previous',
  original.file,
  '--pin',
  original.fingerprint,
  '--expect-images',
  scope.sourceDigest,
)
assert.equal(current.added, 60)
assert.equal(current.changedReaders, false)
const config = async (dir) =>
  (
    await run(
      'config',
      '--tools',
      dir,
      '--allow-images',
      'all.json',
      '--allow-reader',
      'tesseract',
      '--only',
      'read_mark',
    )
  ).mcpServers.any2mcp
await assert.rejects(config('original'), /all required grants/)
const server = await config('candidate')
assert.ok(server.args.includes('--pin'))
// Use the independently generated labels as the oracle, never the OCR answers.
const oracle = [
  ...known.map((r) => [r.image, r.text]),
  ...tests.map(({ id }, i) => [id, expected[i]]),
]
await save('reference.json', {
  version: 1,
  cases: oracle.map(([image, serial]) => ({
    name: image,
    tool: 'read_mark',
    input: { image },
    expected: { serial },
  })),
})
const cases = []
await using(server, async ({ request }) => {
  for (const [i, { id }] of tests.entries()) {
    const r = await request('read_mark', { image: id })
    if (r.isError) assert.match(r.content[0]?.text, /RASTER_FAILED/)
    const actual = r.isError ? null : r.structuredContent.serial
    if (!r.isError) assert.equal(typeof actual, 'string')
    const value = expected[i]
    cases.push({
      id,
      expected: value,
      actual,
      outcome: r.isError ? 'rejected' : actual === value ? 'exact' : 'incorrect',
    })
  }
})
// Confirm the entire new revision in a separate MCP session. A mismatch prevents
// this example from exporting a runnable client file, even for a valid-looking ID.
const report = await run('verify', 'reference.json', ...server.args.slice(2)).catch((error) => {
  if (error.code !== 1 || !error.stdout) throw error
  return JSON.parse(error.stdout)
})
await save('verification.json', report)
assert.equal(report.summary.executed, oracle.length)
assert.deepEqual(
  report.cases.slice(0, known.length).map((r) => r.status),
  known.map(() => 'passed'),
)
const status = { exact: 'passed', incorrect: 'mismatch', rejected: 'call-failed' }
assert.deepEqual(
  report.cases.slice(known.length).map((r) => r.status),
  cases.map((c) => status[c.outcome]),
)
assert.equal(
  report.ok,
  cases.every((c) => c.outcome === 'exact'),
)
if (report.ok) await save('mcp.json', { mcpServers: { any2mcp: server } })
const count = (kind) => cases.filter((c) => c.outcome === kind).length
const result = {
  examples: known.length,
  added: current.added,
  checked: report.summary.executed,
  configExported: report.ok,
  sourceDigest: scope.sourceDigest,
  engine: (await read(current.file)).contract.engines[0],
  total: cases.length,
  exact: count('exact'),
  incorrect: count('incorrect'),
  rejected: count('rejected'),
  otherAssignedID: cases.filter(
    (c) => c.outcome === 'incorrect' && oracle.some(([, mark]) => mark === c.actual),
  ).length,
}
assert.equal(result.exact + result.incorrect + result.rejected, 60)
await save('checks.json', { ...result, cases })
console.log(JSON.stringify(result, null, 2))
