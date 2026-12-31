import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { libraries } from '../jsdoc/checks.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const out = resolve(opts.out)
await mkdir(dirname(out), { mode: 0o700, recursive: true })
await mkdir(out, { mode: 0o700 })
const root = await realpath(out)
const require = createRequire(import.meta.url)
const { save, run, read } = commands(root, opts.installed)
const sources = [
  { name: 'plural', check: { input: { word: 'child' }, output: { words: 'children' } } },
  {
    name: 'hyphens',
    check: { input: { text: 'ParcelBox' }, output: { normalized: 'parcel-box' } },
  },
]
const task = JSON.parse(await readFile(new URL('../jsdoc/project.json', import.meta.url), 'utf8'))
await save('lesson.json', { ...task, sources })
const args = ['lesson.json']
for (const [id, name, method] of [
  ['lodash', 'hyphens', 'kebabCase'],
  ['inflection', 'plural', 'pluralize'],
]) {
  const bytes = await readFile(require.resolve(id))
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    libraries.find((x) => x.id === id).sha256,
  )
  await writeFile(join(root, id + '.js'), bytes, { mode: 0o600, flag: 'wx' })
  args.push('--source', name + '=' + id + '.js', '--candidate', name + '.' + method)
}
const preview = await run('preview-adapt', ...args)
assert.equal(preview.ready, true)
assert.deepEqual(
  preview.sources.map((s) => s.provider),
  ['jsdoc', 'jsdoc'],
)
assert.deepEqual(
  preview.sources.map((s) => s.training),
  [3, 3],
)
assert.doesNotMatch(JSON.stringify(preview), /ParcelBox|SalesCategory|children/)
await save('preview.json', preview)
const report = await run(
  'adapt',
  ...args,
  '--pin',
  preview.pin,
  '--confirm-samples',
  '--confirm-run',
  '--out',
  'bundle',
)
assert.equal(report.verification.passed, 3)
assert.deepEqual(
  report.plan.steps.map((s) => s.tool),
  ['hyphens', 'plural'],
)
const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
const trials = []
for (const [label, slug] of [
  ['--OrderEntry--', 'order-entries'],
  ['TeamReport', 'team-reports'],
]) {
  await using(config, async ({ client, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['collection_slug'],
    )
    const output = await call(task.name, { label })
    assert.deepEqual(output, { slug })
    trials.push({ label, ...output })
  })
}
const checks = {
  task: task.name,
  methods: preview.sources.map((s) => ({
    name: s.method,
    documented: s.training,
    heldOut: s.heldOut,
  })),
  steps: report.plan.steps.map((s) => s.tool),
  verification: report.verification,
  trials,
}
await save('checks.json', checks)
console.log(JSON.stringify(checks, null, 2))
