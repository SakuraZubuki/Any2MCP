import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { writeWorkbook } from '../xlsx/workbook.mjs'
import { rooms } from './app.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, read, save } = commands(root, opts.installed)
for (const file of ['lesson.json', 'studio.py', 'meter.py', 'rooms.csv']) {
  await copyFile(new URL(file, import.meta.url), join(root, file), constants.COPYFILE_EXCL)
}
const original = await readFile(join(root, 'lesson.json'))
// Move columns, reverse the row order and store numeric XLSX cells. Only this
// four-column synthetic fixture is split on commas. It contains no quoted data.
const rows = (await readFile(join(root, 'rooms.csv'), 'utf8')).trim().split('\n').slice(1)
await writeWorkbook(join(root, 'rooms.xlsx'), [
  ['赠送时长', '分区', '单价分', '房间'],
  ...rows.reverse().map((line) => {
    const [unit, room, area, bonus] = line.split(',')
    return [Number(bonus), area, Number(unit), room]
  }),
])

const rejected = []
const versions = []
const trials = [
  [
    { room: 'R-07', minutes: '20' },
    { blocks: '0', cents: '0' },
  ],
  [
    { room: 'R-08', minutes: '101' },
    { blocks: '4', cents: '1440' },
  ],
  [
    { room: 'R-09', minutes: '90' },
    { blocks: '3', cents: '825' },
  ],
]
const approved = ['--confirm-samples', '--confirm-run']
const studio = {
  file: 'studio.py',
  method: 'studio',
  other: 'completed',
  parameters: ['duration', 'included', 'unit'],
  fields: { blocks: 'count', cents: 'due' },
}
const meter = {
  file: 'meter.py',
  method: 'meter',
  other: 'nearest',
  parameters: ['unit', 'duration', 'included'],
  fields: { blocks: '2', cents: '0' },
}

async function denied(code, args) {
  await assert.rejects(run(...args), new RegExp(code))
  await assert.rejects(lstat(join(root, 'refused')), { code: 'ENOENT' })
  rejected.push(code)
}

function scope(config, pin, source, engine, app) {
  const values = (flag) => config.args.filter((_, i, a) => a[i - 1] === flag).sort()
  assert.deepEqual(values('--only'), ['calculator', 'tariffs'])
  assert.deepEqual(values('--pin'), [pin])
  assert.deepEqual(values('--allow-function'), ['calculator'])
  assert.deepEqual(values('--allow-python'), [join(root, engine.file)])
  assert.deepEqual(values('--allow-origin'), app ? [app.origin] : [])
  assert.deepEqual(values('--allow-dataset'), app ? [] : [join(root, source)])
  assert.deepEqual(
    config.args.filter((v) => v.startsWith('--allow-')).sort(),
    ['--allow-function', '--allow-python', app ? '--allow-origin' : '--allow-dataset'].sort(),
  )
}

async function verifyService(config, mode, app) {
  const verified = []
  const probe = async (call, [input, expected]) => {
    const output = await call('room_quote', input)
    assert.deepEqual(output, expected)
    verified.push({ input, output })
  }
  await using(config, async ({ client, call, request }) => {
    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map((t) => t.name),
      ['room_quote'],
    )
    assert.equal(tools[0].annotations.readOnlyHint, true)
    assert.deepEqual(Object.keys(tools[0].inputSchema.properties).sort(), ['minutes', 'room'])
    assert.deepEqual(Object.keys(tools[0].outputSchema.properties).sort(), ['blocks', 'cents'])
    for (const trial of trials.slice(0, 2)) await probe(call, trial)
    const reject = async (reason, name, input) => {
      const error = await request(name, input)
      assert.equal(error.isError, true, reason)
      assert.equal(error.structuredContent, undefined)
      rejected.push(mode + '-' + reason)
    }
    await reject('extra-field', 'room_quote', { ...trials[0][0], unit: '0' })
    await reject('internal', 'tariffs', { key: 'R-07' })
    // Deliberately change a private fixture while this exact MCP session lives.
    if (app) {
      const html = app.page.html
      try {
        app.page.html = html.replace('<th>教室代码</th>', '<th>楼层</th>')
        assert.notEqual(app.page.html, html)
        await reject('header', 'room_quote', trials[1][0])
      } finally {
        app.page.html = html
      }
    } else {
      const file = join(root, mode === 'csv' ? 'rooms.csv' : 'meter.py')
      const content = await readFile(file, 'utf8')
      const changed =
        mode === 'csv'
          ? content.replace('360,R-08', '410,R-08')
          : content.replace('elapsed // 30', 'elapsed // 60')
      assert.notEqual(changed, content)
      try {
        await writeFile(file, changed)
        await reject('source', 'room_quote', trials[1][0])
      } finally {
        await writeFile(file, content)
      }
    }
  })
  await using(config, async ({ call }) => probe(call, trials[2]))
  return verified
}

async function publish(mode, source, engine, expectedColumns, previous, app) {
  const args = [
    'lesson.json',
    '--source',
    'tariffs=' + source,
    '--source',
    'calculator=' + engine.file,
    '--candidate',
    'calculator.' + engine.other,
    '--candidate',
    'calculator.' + engine.method,
    ...(previous ? ['--previous', previous + '/adapt.json'] : []),
  ]
  if (app) {
    await denied('ADAPT_CONFIRM_READ', ['preview-adapt', ...args])
    assert.equal(app.audit.reads, 0)
    args.push('--confirm-read')
  }
  const preview = await run('preview-adapt', ...args)
  assert.match(preview.pin, /^[a-f0-9]{64}$/)
  assert.equal(preview.ready, true)
  assert.equal(preview.confirmRun, true)
  assert.equal(preview.confirmRead, !!app)
  assert.deepEqual(Object.fromEntries(preview.sources.map((s) => [s.name, s.provider])), {
    tariffs: app ? 'table' : 'dataset',
    calculator: 'python',
  })
  if (previous) {
    const priorReceipt = await read(previous + '/adapt.json')
    assert.equal(preview.previous, priorReceipt.checksum)
    assert.equal(preview.lessonDigest, priorReceipt.lessonDigest)
    const changes = Object.fromEntries(preview.changes.map((c) => [c.name, c]))
    assert.equal(changes.tariffs.afterFormat, mode)
    assert.equal(changes.tariffs.before, previous === 'web' ? 'table' : 'dataset')
    assert.equal(changes.tariffs.after, 'dataset')
    assert.equal(changes.tariffs.locationChanged, true)
    assert.equal(changes.tariffs.contentChanged, true)
    assert.equal(changes.calculator.contentChanged, previous === 'web')
    assert.equal(changes.calculator.locationChanged, previous === 'web')
  }
  await save(mode + '-preview.json', preview)
  const adapt = (pin, out, flags = approved) => [
    'adapt',
    ...args,
    '--pin',
    pin,
    '--out',
    out,
    ...flags,
  ]
  if (mode === 'csv') {
    const prior = await read('web-preview.json')
    assert.notEqual(preview.pin, prior.pin)
    await denied('ADAPT_PIN', adapt(prior.pin, 'refused'))
    await denied('ADAPT_CONFIRM_RUN', adapt(preview.pin, 'refused', ['--confirm-samples']))
    await denied('ADAPT_CONFIRM_SAMPLES', adapt(preview.pin, 'refused', ['--confirm-run']))
  }
  await run(...adapt(preview.pin, mode))
  const report = await read(mode + '/report.json')
  const adaptation = await read(mode + '/adapt.json')
  assert.equal(adaptation.pin, preview.pin)
  assert.equal(adaptation.runtimePin, report.pin)
  assert.equal(adaptation.previous, preview.previous)
  assert.equal(adaptation.lessonDigest, preview.lessonDigest)
  assert.deepEqual(
    adaptation.sources.map((s) => s.selected),
    [true, true],
  )
  assert.equal(report.verification.passed, 3)
  assert.deepEqual(
    report.plan.steps.map((s) => s.tool),
    ['tariffs', 'calculator'],
  )
  assert.deepEqual(
    report.plan.steps.map((s) => s.args),
    [
      { key: 'input.room' },
      { duration: 'input.minutes', unit: 'tariffs.unit', included: 'tariffs.included' },
    ],
  )
  const table = (await read(mode + '/tools/tariffs.json')).contract
  const py = (await read(mode + '/tools/calculator.json')).contract
  const positions = app
    ? Object.fromEntries(
        table.columns.map(({ alias }, i) => [alias, table.projection.positions[i] + 1]),
      )
    : {
        key: table.keyColumn,
        ...Object.fromEntries(table.outputs.map(({ name }, i) => [name, table.selected[i]])),
      }
  assert.deepEqual(positions, expectedColumns)
  assert.equal(py.method, engine.method)
  assert.deepEqual(
    py.parameters.map((p) => p.alias),
    engine.parameters,
  )
  const fields = Object.fromEntries(py.fields.map((f) => [f.alias, f.key]))
  assert.deepEqual(fields, engine.fields)
  const config = (await read(mode + '/mcp.json')).mcpServers.any2mcp
  scope(config, report.pin, source, engine, app)
  const verified = await verifyService(config, mode, app)
  assert.deepEqual(await readFile(join(root, 'lesson.json')), original)
  versions.push({
    mode,
    changes: preview.changes ?? [],
    columns: positions,
    method: py.method,
    parameters: engine.parameters,
    fields,
    verified,
    passed: report.verification.passed,
    restarted: true,
  })
}

const app = await rooms()
try {
  await save('launch.json', { port: Number(new URL(app.origin).port) })
  await publish('web', app.url, studio, { key: 3, unit: 4, included: 2 }, null, app)
  assert.ok(app.audit.reads > 0)
  assert.equal(app.audit.unexpected, 0)
} finally {
  await app.close()
}
// The earlier page is offline during both migrations.
await publish('csv', 'rooms.csv', meter, { key: 2, unit: 1, included: 4 }, 'web')
await publish('xlsx', 'rooms.xlsx', meter, { key: 4, unit: 3, included: 1 }, 'csv')
const checks = { name: 'room_quote', versions, rejected, unchangedLesson: true }
await save('checks.json', checks)
console.log(JSON.stringify(checks, null, 2))
