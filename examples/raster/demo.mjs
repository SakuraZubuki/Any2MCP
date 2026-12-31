import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { fixtures } from './fixtures.mjs'
import {
  name,
  measure,
  recognize,
  dimensions,
  ocr,
  readers,
  examples,
  fresh,
  request,
  rules,
} from './task.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, read, save } = commands(root, opts.installed)
const records = await fixtures(root)
const rejected = []
const csv = 'archive.csv'
await copyFile(new URL(csv, import.meta.url), join(root, csv), constants.COPYFILE_EXCL)
const snapshot = createHash('sha256')
  .update(await readFile(join(root, csv)))
  .digest('hex')
const manifest = 'images.json'
const tools = ['--tools', 'tools']
const flags = (name, items) => items.flatMap((item) => [name, item])
const images = ['--allow-images', manifest]
const readerGrants = (items) => flags('--allow-reader', items)
const approved = [...images, ...readerGrants(readers), '--allow-dataset', csv, '--confirm-samples']

const inventory = await run('discover-readers', ...flags('--reader', readers), '--confirm-images')
assert.equal(inventory.authorization, 'none')
for (const reader of readers) {
  const item = inventory.readers.find((x) => x.reader === reader)
  assert.ok(item?.available, 'Required local image reader unavailable: ' + reader)
}
await save('readers.json', inventory)

const size = ({ image, width, height }) => ({
  input: { image },
  output: { wide: width, tall: height, area: String(Number(width) * Number(height)) },
})
const printed = ({ image, text }) => ({ input: { image }, output: { serial: text } })
async function learn(tool, programs, example, fields, expected) {
  const file = tool + '.json'
  await save(file, records.slice(0, 3).map(example))
  const report = await run(
    'learn-image',
    manifest,
    ...flags('--reader', programs),
    '--name',
    tool,
    '--examples',
    file,
    ...tools,
    '--confirm-images',
    ...(expected ? ['--expect-images', expected] : []),
  )
  assert.equal(report.name, tool)
  assert.equal(report.authorization, 'none')
  assert.deepEqual([report.training, report.heldOut], [2, 1])
  assert.deepEqual([...report.readers].sort(), [...programs].sort())
  assert.deepEqual(
    Object.fromEntries(report.fields.map(({ alias, field }) => [alias, field])),
    fields,
  )
  return report
}
const measured = await learn(measure, dimensions, size, {
  wide: 'width',
  tall: 'height',
  area: 'pixels',
})
const recognized = await learn(recognize, ocr, printed, { serial: 'text' }, measured.sourceDigest)
assert.equal(measured.sourceDigest, recognized.sourceDigest)
assert.match(measured.sourceDigest, /^[a-f0-9]{64}$/)

// The first two answers still match, but the third image must fail the
// independent check. No declaration may be produced for this lesson.
const bad = records.slice(0, 3).map(printed)
bad[2].output.serial = '0000'
await save('bad-holdout.json', bad)
await assert.rejects(
  run(
    'learn-image',
    manifest,
    '--reader',
    'tesseract',
    '--name',
    'incorrect',
    '--examples',
    'bad-holdout.json',
    ...tools,
    '--confirm-images',
  ),
  (e) => e.code === 1 && e.stderr.trim() === 'RASTER_HOLDOUT',
)
await assert.rejects(lstat(join(root, 'tools', 'incorrect.json')), { code: 'ENOENT' })
rejected.push('bad-ocr-holdout')

// Check the two learned tools with a fourth ID. The final three labels
// remain outside both the reader lessons and the end-to-end request.
for (const [tool, programs, example] of [
  [measure, dimensions, size],
  [recognize, ocr, printed],
]) {
  const { input, output } = example(records[3])
  const got = await run(
    'call',
    tool,
    JSON.stringify(input),
    ...tools,
    '--only',
    tool,
    ...images,
    ...readerGrants(programs),
  )
  assert.deepEqual(got, output)
}

await save('request.json', request(snapshot))
const preview = await run('preview-discovery', 'request.json', ...tools)
assert.deepEqual(
  preview.sources.map((s) => s.snapshot ?? s.name),
  [snapshot, measure, recognize],
)
assert.deepEqual(
  preview.sources.slice(1).map((s) => s.fingerprint),
  [measured.fingerprint, recognized.fingerprint],
)
await save('preview.json', preview)
await save('policy.json', { ...preview.policy, rules })
const discover = [
  'discover',
  'request.json',
  ...tools,
  ...flags('--only', [measure, recognize]),
  '--flow-policy',
  'policy.json',
  '--keep-examples',
]
// Check image approval and all four readers in isolation. Each reader
// has already worked, so absence of a grant is significant.
for (const grant of [...readers, manifest]) {
  const out = 'without-' + (grant === manifest ? 'images' : grant)
  const grants = approved.slice()
  grants.splice(grants.indexOf(grant) - 1, 2)
  await assert.rejects(
    run(...discover, ...grants, '--out', out),
    (e) =>
      e.code === 1 &&
      e.stderr.includes('Each --only must refer to a learned tool with all required grants'),
  )
  await assert.rejects(lstat(join(root, out)), { code: 'ENOENT' })
  rejected.push(out)
}

const report = await run(...discover, ...approved, '--out', 'bundle')
assert.equal(report.status, 'published')
assert.equal(report.mode, 'team')
assert.equal(report.verification.passed, examples.length)
const { flow, graph, training, sourceHoldout, taskHoldout } = report.discovery
assert.deepEqual([training, sourceHoldout, taskHoldout], [3, 1, 1])
assert.equal(flow.scope, preview.scope)
assert.equal(flow.rules, rules.length)
assert.ok(flow.filtered > 0)
assert.equal(graph.steps.length, 3)
const lookup = graph.steps.find((s) => s.source === 1)
const geometry = graph.steps.find((s) => s.source === 2)
const mark = graph.steps.find((s) => s.source === 3)
for (const step of [geometry, mark]) assert.deepEqual(step.args, { image: 'input.scan' })
assert.equal(geometry.tool, measure)
assert.equal(mark.tool, recognize)
assert.equal(lookup.snapshot, snapshot)
assert.deepEqual(lookup.args, { key: mark.id + '.serial' })
assert.deepEqual(
  lookup.fields.map(({ key, column }) => [key, column]),
  [[1, 2]],
)
assert.deepEqual(graph.outputs, {
  series: lookup.id + '.' + lookup.fields[0].alias,
  width: geometry.id + '.wide',
})
const projectFile = 'bundle/evidence/project.json'
const project = await read(projectFile)
assert.deepEqual(project.bindings.arguments[lookup.tool], { key: [mark.id + '.serial'] })
assert.deepEqual(project.bindings.outputs.width, [geometry.id + '.wide'])

const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
const values = (flag) => config.args.flatMap((v, i) => (v === flag ? [config.args[i + 1]] : []))
assert.deepEqual(values('--allow-dataset'), [join(root, csv)])
assert.deepEqual(values('--allow-images'), [join(root, manifest)])
assert.deepEqual(values('--allow-reader').sort(), [...readers].sort())
assert.deepEqual(values('--only').sort(), [measure, recognize, lookup.tool].sort())
assert.deepEqual(values('--pin'), [report.pin])
assert.ok(
  config.args.every(
    (v) =>
      !v.startsWith('--allow-') ||
      ['--allow-reader', '--allow-images', '--allow-dataset'].includes(v),
  ),
)

const verified = []
async function inspect(client) {
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map((t) => t.name),
    [name],
  )
  assert.equal(tools[0].annotations.readOnlyHint, true)
  assert.deepEqual(Object.keys(tools[0].inputSchema.properties), ['scan'])
  assert.deepEqual(Object.keys(tools[0].outputSchema.properties).sort(), ['series', 'width'])
}
async function verify(call, pair) {
  const actual = await call(name, pair.input)
  assert.deepEqual(actual, pair.output)
  verified.push({ input: pair.input, output: actual })
}
async function reject(request, label, tool, input) {
  const reply = await request(tool, input)
  assert.equal(reply.isError, true)
  assert.equal(reply.structuredContent, undefined)
  rejected.push(label)
}

await using(config, async ({ client, call, request }) => {
  await inspect(client)
  await verify(call, fresh[0])
  await reject(request, 'unknown-id', name, { scan: 'label0' })
  await reject(request, 'filename', name, { scan: 'label6.png' })
  await reject(request, 'extra-field', name, { ...fresh[0].input, reader: 'magick' })
  await reject(request, 'internal-tool', recognize, { image: 'label6' })

  // Exchange two valid, distinct PNGs without changing any ID or filename.
  // This isolates an ID-to-content change from a duplicate or invalid PNG.
  const first = join(root, records[5].file)
  const second = join(root, records[6].file)
  const a = await readFile(first)
  const b = await readFile(second)
  try {
    await writeFile(first, b)
    await writeFile(second, a)
    await reject(request, 'replaced-image', name, fresh[0].input)
  } finally {
    await writeFile(first, a)
    await writeFile(second, b)
  }
  assert.deepEqual(await readFile(first), a)
  assert.deepEqual(await readFile(second), b)
})

// Reload from the same published configuration in an independent process.
const saved = (await read('bundle/mcp.json')).mcpServers.any2mcp
await using(saved, async ({ client, call }) => {
  await inspect(client)
  assert.deepEqual(await call(name, fresh[0].input), fresh[0].output)
  for (const pair of fresh.slice(1)) await verify(call, pair)
})
const refresh = await run(
  'refresh',
  projectFile,
  '--bundle',
  'bundle',
  '--pin',
  report.pin,
  ...approved,
)
assert.equal(refresh.status, 'healthy')
await save('refresh.json', refresh)
const summary = {
  status: report.status,
  mode: report.mode,
  name,
  pin: report.pin,
  images: records.length,
  readers: inventory.readers.map(({ reader, version }) => ({ reader, version })),
  sourceDigest: measured.sourceDigest,
  learned: [measured, recognized].map(
    ({ name, readers, fields, training, heldOut, fingerprint }) => ({
      name,
      readers,
      fields,
      training,
      heldOut,
      fingerprint,
    }),
  ),
  flow,
  graph,
  verification: report.verification,
  verified,
  rejected,
  restarted: true,
  refresh: refresh.status,
}
await save('checks.json', summary)
console.log(JSON.stringify(summary, null, 2))
