import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { exams } from './web-app.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, read, save } = commands(root, opts.installed)
const local = (file) => fileURLToPath(new URL(file, import.meta.url))
const catalog = ['--tools', 'tools']
for (const file of ['web-table.json', 'seating.json', 'staffing.json'])
  await copyFile(local(file), join(root, file), constants.COPYFILE_EXCL)

// Python is used only for the two third-party writers in this fixture.
// The generated MCP service needs neither Python nor a grant to run it.
await promisify(execFile)('python3', ['-B', local('web-office.py')], { cwd: root, timeout: 30000 })

const sheets = [
  {
    file: 'rooms.xlsx',
    writer: 'openpyxl',
    name: 'seating',
    cached: 0,
    inputs: { students: 'A', capacity: 'B' },
    outputs: { rooms: 'C', spare: 'D' },
  },
  {
    file: 'staff.xlsx',
    writer: 'XlsxWriter',
    name: 'staffing',
    cached: 8,
    inputs: { rooms: 'A' },
    outputs: { proctors: 'D' },
  },
]
for (const { file, name, cached, inputs, outputs } of sheets) {
  const review = await run('inspect-sheet', file)
  assert.equal(review.cached, cached)
  assert.deepEqual(review.conflicts, [])
  await save(name + '-preview.json', review)
  const result = await run(
    'learn-sheet',
    file,
    '--name',
    name,
    '--pin',
    review.sourceDigest,
    '--examples',
    name + '.json',
    '--confirm-sheet',
    ...catalog,
  )
  assert.equal(result.authorization, 'none')
  assert.equal(result.training, 3)
  assert.equal(result.heldOut, 1)
  const map = (fields) => Object.fromEntries(fields.map((f) => [f.name, f.column]))
  assert.deepEqual(map(result.inputs), inputs)
  assert.deepEqual(map(result.outputs), outputs)
  await save(name + '-learned.json', result)
}
const verified = []
const rejected = []
async function verify(call, exam, rooms, spare, proctors) {
  const output = await call('exam_plan', { exam })
  assert.deepEqual(output, { rooms, spare, proctors })
  verified.push({ exam, rooms: output.rooms, spare: output.spare, proctors: output.proctors })
}
async function reject(request, reason) {
  const reply = await request('exam_plan', { exam: 'EX-34' })
  assert.equal(reply.isError, true, reason)
  assert.equal(reply.structuredContent, undefined)
  rejected.push(reason)
}

const app = await exams()
try {
  await save('launch.json', { port: Number(new URL(app.url).port) })
  const table = await run(
    'learn-table',
    app.url,
    '--name',
    'exams',
    '--examples',
    'web-table.json',
    ...catalog,
  )
  assert.deepEqual(table.columns, [
    { header: '考试号', alias: 'key' },
    { header: '已报名', alias: 'registered' },
    { header: '单室座位', alias: 'seats' },
  ])
  assert.equal(table.projection.training, 2)
  assert.equal(table.projection.heldOut, 1)
  await save('table-learned.json', table)
  const before = app.audit.reads
  await assert.rejects(
    run('config', ...catalog, '--only', 'exams'),
    /Each --only must refer to a learned tool with all required grants/,
  )
  assert.equal(app.audit.reads, before)
  rejected.push('missing-origin')

  // Reuse the business examples, replacing only the CSV handoff candidates.
  const project = JSON.parse(await readFile(local('project.json'), 'utf8'))
  project.sources.find((s) => s.name === 'seating').from = ['exams.registered', 'exams.seats']
  await save('project.json', project)
  const grants = [
    '--allow-origin',
    app.origin,
    ...sheets.flatMap(({ name, file }) => ['--allow-sheet', file, '--allow-sheet-tool', name]),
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
  assert.equal(report.verification.passed, 3)
  assert.deepEqual(
    report.plan.steps.map((s) => s.tool),
    names,
  )
  assert.deepEqual(
    report.plan.steps.map((s) => s.args),
    [
      { key: 'input.exam' },
      { students: 'exams.registered', capacity: 'exams.seats' },
      { rooms: 'seating.rooms' },
    ],
  )
  await save('generated.json', report)
  const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
  const values = (flag) => config.args.filter((_, i, args) => args[i - 1] === flag).sort()
  assert.deepEqual(values('--pin'), [report.pin])
  assert.deepEqual(values('--only'), names)
  assert.deepEqual(values('--allow-origin'), [app.origin])
  assert.deepEqual(
    values('--allow-sheet'),
    sheets.map((s) => join(root, s.file)),
  )
  assert.deepEqual(
    values('--allow-sheet-tool'),
    sheets.map((s) => s.name),
  )
  assert.ok(
    config.args.every(
      (a) =>
        !a.startsWith('--allow-') ||
        ['--allow-origin', '--allow-sheet', '--allow-sheet-tool'].includes(a),
    ),
  )
  await using(config, async ({ client, call, request }) => {
    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map((t) => t.name),
      ['exam_plan'],
    )
    assert.equal(tools[0].annotations.readOnlyHint, true)
    assert.deepEqual(Object.keys(tools[0].inputSchema.properties), ['exam'])
    await verify(call, 'EX-34', '3', '0', '7')
    await verify(call, 'EX-35', '8', '17', '18')
    const original = app.page.html
    try {
      app.page.html = original.replace('<th>已报名</th>', '<th>待审核</th>')
      assert.notEqual(app.page.html, original)
      const reads = app.audit.reads
      await reject(request, 'changed-header')
      assert.ok(app.audit.reads > reads)
    } finally {
      app.page.html = original
    }
    const file = join(root, 'staff.xlsx')
    const prior = await readFile(file)
    try {
      await copyFile(join(root, 'revised.xlsx'), file)
      await reject(request, 'changed-threshold')
    } finally {
      await writeFile(file, prior)
    }
  })
  await using(config, async ({ call }) => verify(call, 'EX-36', '11', '18', '24'))
  assert.ok(app.audit.reads > 0)
  assert.equal(app.audit.unexpected, 0)
  const checks = {
    columns: table.columns,
    sheets,
    steps: report.plan.steps.map((s) => s.tool),
    passed: report.verification.passed,
    verified,
    rejected,
    restarted: true,
    unexpectedRequests: app.audit.unexpected,
  }
  await save('checks.json', checks)
  console.log(JSON.stringify(checks, null, 2))
} finally {
  await app.close()
}
