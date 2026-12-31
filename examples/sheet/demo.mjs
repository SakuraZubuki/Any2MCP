import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { seating, staffing } from './templates.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, read, save } = commands(root, opts.installed)
for (const file of ['seating.json', 'staffing.json', 'exams.csv', 'project.json']) {
  await copyFile(new URL(file, import.meta.url), join(root, file), constants.COPYFILE_EXCL)
}
await seating(join(root, 'seating.xlsx'))
await staffing(join(root, 'staffing.xlsx'))
await staffing(join(root, 'revised.xlsx'), true)
const catalog = ['--tools', 'tools']
const rejected = []
const verified = []
const learned = []

async function inspect(name, kinds) {
  const file = name + '.xlsx'
  const preview = await run('inspect-sheet', file)
  const digest = createHash('sha256')
    .update(await readFile(join(root, file)))
    .digest('hex')
  assert.equal(preview.sourceDigest, digest)
  assert.equal(preview.rows, 4)
  assert.equal(preview.authorization, 'none')
  assert.deepEqual(preview.conflicts, [])
  assert.deepEqual(
    preview.columns.map((c) => c.column),
    ['A', 'B', 'C', 'D', 'E'],
  )
  assert.deepEqual(
    preview.columns.map((c) => c.kind),
    kinds,
  )
  await save(name + '-preview.json', preview)
  return preview
}

const learn = (source, pin, name, examples) =>
  run(
    'learn-sheet',
    source + '.xlsx',
    '--pin',
    pin,
    '--name',
    name,
    '--examples',
    examples,
    '--confirm-sheet',
    ...catalog,
  )

async function verifyLesson(name, preview, input, output) {
  const result = await learn(name, preview.sourceDigest, name, name + '.json')
  assert.equal(result.name, name)
  assert.equal(result.sourceDigest, preview.sourceDigest)
  assert.equal(result.graphDigest, preview.graphDigest)
  assert.deepEqual(result.conflicts, [])
  assert.equal(result.authorization, 'none')
  assert.equal(result.training, 3)
  assert.equal(result.heldOut, 1)
  const mapping = (fields) => Object.fromEntries(fields.map((f) => [f.name, f.column]))
  assert.deepEqual(mapping(result.inputs), input)
  assert.deepEqual(mapping(result.outputs), output)
  await save(name + '-learned.json', result)
  learned.push({
    name,
    inputs: input,
    outputs: output,
    training: result.training,
    heldOut: result.heldOut,
    candidates: result.candidates,
  })
}

const roomSheet = await inspect('seating', ['input', 'input', 'formula', 'formula', 'formula'])
const columns = ['input', 'formula', 'formula', 'formula', 'formula']
const staffSheet = await inspect('staffing', columns)
const revision = await inspect('revised', columns)
assert.notEqual(staffSheet.sourceDigest, revision.sourceDigest)
assert.notEqual(staffSheet.graphDigest, revision.graphDigest)
assert.equal(roomSheet.cached, 0)
assert.equal(staffSheet.cached, 16)
assert.equal(revision.cached, 16)
// Check every stored value, not just the number of cached cells. Keep the
// detailed inspection in memory for these generated fixtures only.
async function storedValues(file) {
  const { examples } = await run('inspect-sheet', file, '--show-examples')
  return examples.map((row) => row.cells.map((cell) => cell.value ?? cell.cache))
}
assert.deepEqual(await storedValues('staffing.xlsx'), await storedValues('revised.xlsx'))
const cases = await read('staffing.json')
// Until a training case exceeds three rooms, both staffing policies fit.
// The held-out answer is deliberately different for the two columns.
await save('ambiguous.json', cases.slice(0, 3))
const incorrect = structuredClone(cases)
incorrect.at(-1).output.proctors = '15'
await save('incorrect.json', incorrect)
for (const [examples, error] of [
  ['ambiguous.json', 'SHEET_AMBIGUOUS'],
  ['incorrect.json', 'SHEET_HOLDOUT_FAILED'],
]) {
  await assert.rejects(
    learn('staffing', staffSheet.sourceDigest, 'unverified', examples),
    new RegExp(error),
  )
  await assert.rejects(lstat(join(root, 'tools', 'unverified.json')), { code: 'ENOENT' })
  rejected.push(error)
}
await verifyLesson(
  'seating',
  roomSheet,
  { capacity: 'A', students: 'B' },
  { rooms: 'C', spare: 'D' },
)
await verifyLesson('staffing', staffSheet, { rooms: 'A' }, { proctors: 'E' })
await run('learn-dataset', 'exams.csv', '--key', 'exam', '--name', 'exams', ...catalog)

const fileGrant = ['--allow-sheet', 'seating.xlsx']
const toolGrant = ['--allow-sheet-tool', 'seating']
for (const [label, grants] of [
  ['missing-workbook', toolGrant],
  ['missing-tool', fileGrant],
  ['wrong-workbook', ['--allow-sheet', 'staffing.xlsx', ...toolGrant]],
]) {
  await assert.rejects(
    run('config', ...catalog, '--only', 'seating', ...grants),
    /Each --only must refer to a learned tool with all required grants/,
  )
  rejected.push(label)
}

function checkScope(config, names, pin) {
  const values = (flag) => config.args.filter((_, i, args) => args[i - 1] === flag).sort()
  const sheets = names.filter((n) => n !== 'exams').sort()
  const csv = names.includes('exams')
  assert.deepEqual(values('--only'), [...names].sort())
  assert.deepEqual(
    values('--allow-sheet'),
    sheets.map((name) => join(root, name + '.xlsx')),
  )
  assert.deepEqual(values('--allow-sheet-tool'), sheets)
  assert.deepEqual(values('--allow-dataset'), csv ? [join(root, 'exams.csv')] : [])
  assert.ok(
    config.args.every(
      (v) =>
        !v.startsWith('--allow-') ||
        ['--allow-sheet', '--allow-sheet-tool', '--allow-dataset'].includes(v),
    ),
  )
  if (pin) assert.deepEqual(values('--pin'), [pin])
}

async function refuse(request, label, name, input) {
  const result = await request(name, input)
  assert.equal(result.isError, true, label)
  assert.equal(result.structuredContent, undefined, label)
  rejected.push(label)
}
const direct = (await run('config', ...catalog, '--only', 'seating', ...fileGrant, ...toolGrant))
  .mcpServers.any2mcp
checkScope(direct, ['seating'])
await using(direct, async ({ client, call, request }) => {
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    ['seating'],
  )
  assert.deepEqual(await call('seating', { capacity: '20', students: '108' }), {
    rooms: '6',
    spare: '12',
  })
  await refuse(request, 'invalid-integer', 'seating', { capacity: '020', students: '108' })
  await refuse(request, 'other-workbook', 'staffing', { rooms: '6' })
})

const grants = [
  ...fileGrant,
  ...toolGrant,
  '--allow-sheet',
  'staffing.xlsx',
  '--allow-sheet-tool',
  'staffing',
  '--allow-dataset',
  'exams.csv',
  '--confirm-samples',
]
const names = ['exams', 'seating', 'staffing']
const report = await run(
  'generate',
  'project.json',
  '--out',
  'bundle',
  ...catalog,
  ...grants,
  ...names.flatMap((n) => ['--only', n]),
)
const { plan, pin, verification } = report
assert.deepEqual(
  plan.steps.map((s) => s.tool),
  names,
)
assert.deepEqual(
  plan.steps.map((s) => s.args),
  [
    { key: 'input.exam' },
    { capacity: 'exams.value_2', students: 'exams.value_1' },
    { rooms: 'seating.rooms' },
  ],
)
assert.equal(verification.passed, 3)
await save('generated.json', report)

const service = async () => (await read('bundle/mcp.json')).mcpServers.any2mcp
const config = await service()
checkScope(config, names, pin)
async function listed(client) {
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map((t) => t.name),
    ['exam_plan'],
  )
  assert.equal(tools[0].annotations.readOnlyHint, true)
  assert.deepEqual(Object.keys(tools[0].inputSchema.properties), ['exam'])
  assert.deepEqual(Object.keys(tools[0].outputSchema.properties).sort(), [
    'proctors',
    'rooms',
    'spare',
  ])
}
async function verify(call, exam, rooms, spare, proctors) {
  const output = await call('exam_plan', { exam })
  assert.deepEqual(output, { rooms, spare, proctors }, exam)
  verified.push({ exam, ...output })
}
await using(config, async ({ client, call, request }) => {
  await listed(client)
  await verify(call, 'EX-34', '3', '0', '7')
  await verify(call, 'EX-35', '8', '17', '18')
  await refuse(request, 'internal-tool', 'seating', { students: '54', capacity: '18' })
  await refuse(request, 'extra-input', 'exam_plan', { exam: 'EX-34', rooms: '2' })
  await refuse(request, 'unknown-exam', 'exam_plan', { exam: 'EX-00' })

  // Only the generated workbook in this new private directory is changed.
  // The replacement has identical cached results but a different threshold.
  const file = join(root, 'staffing.xlsx')
  const original = await readFile(file)
  try {
    await copyFile(join(root, 'revised.xlsx'), file)
    await refuse(request, 'changed-threshold', 'exam_plan', { exam: 'EX-34' })
  } finally {
    await writeFile(file, original)
  }
  assert.deepEqual(await readFile(file), original)
})
await using(await service(), async ({ client, call }) => {
  await listed(client)
  await verify(call, 'EX-36', '11', '18', '24')
})
const refresh = await run('refresh', 'project.json', '--bundle', 'bundle', '--pin', pin, ...grants)
assert.equal(refresh.status, 'healthy')
await save('refresh.json', refresh)
const checks = {
  learned,
  steps: plan.steps,
  passed: verification.passed,
  verified,
  rejected,
  restarted: true,
  refresh: refresh.status,
}
await save('checks.json', checks)
console.log(JSON.stringify(checks, null, 2))
