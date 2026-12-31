import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, readFile, rm, readdir, copyFile, symlink } from 'node:fs/promises'
import { adapt, previewAdapt } from '../dist/adapt/index.js'
import { using } from '../examples/walkthrough/support.mjs'
import { compileWat } from '../examples/wasm/demo.mjs'
import { staffing } from '../examples/sheet/templates.mjs'
import { writeWorkbook as xlsx } from '../examples/xlsx/workbook.mjs'
import { writeWorkbook as ods } from '../examples/ods/workbook.mjs'

const rows = [
  ['job', 'lane'],
  ['J26', 'west'],
  ['J48', 'east'],
  ['J72', 'south'],
  ['J98', 'north'],
]
const lesson = {
  version: 1,
  name: 'dispatch_job',
  examples: rows.slice(1, -1).map(([job, lane]) => ({ input: { job }, output: { lane } })),
}
const csv = rows.map((r) => r.join(',')).join('\n')
async function setup(t, task = lesson) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-adapt-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const at = (p) => join(dir, p)
  const save = (path, value) =>
    writeFile(
      at(path),
      typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
    )
  const read = async (p) => JSON.parse(await readFile(at(p), 'utf8'))
  const file = at('lesson.json')
  await save('lesson.json', task)
  const opts = (source = 'records.csv', extra = {}) => ({
    source: ['indexer=' + at(source)],
    out: at('bundle'),
    confirmSamples: true,
    ...extra,
  })
  const connect = async (callback, bundle = 'bundle') =>
    using((await read(bundle + '/mcp.json')).mcpServers.any2mcp, callback)
  return { dir, at, save, read, file, opts, connect }
}
test('one lesson transfers across files, binds authority, and leaves only checked publications', async (t) => {
  const { dir, at, save, file, opts, connect, read } = await setup(t)
  await save('records.csv', csv)
  const p = await previewAdapt(file, opts())
  assert.equal(p.sources[0].format, 'csv')
  assert.equal(p.confirmRun, false)
  assert.equal(p.ready, true)
  assert.doesNotMatch(JSON.stringify(p), /west|J26|records\.csv/)
  const run = (options = {}) => adapt(file, { ...opts(), pin: p.pin, ...options })
  await assert.rejects(run({ confirmSamples: false }), /ADAPT_CONFIRM_SAMPLES/)
  await copyFile(at('records.csv'), at('copy.csv'))
  await assert.rejects(run(opts('copy.csv')), /ADAPT_PIN/)
  await save('records.csv', csv + '\n')
  await assert.rejects(run(), /ADAPT_PIN/)
  await save('records.csv', csv)
  const report = await run()
  assert.equal(report.verification.passed, 3)
  assert.equal(report.adapt.pin, p.pin)
  assert.equal(report.plan.steps[0].args.key, 'input.job')
  await assert.rejects(run(), /DESTINATION_EXISTS/)
  await connect(async ({ client, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [lesson.name],
    )
    for (const [job, lane] of rows.slice(3).reverse())
      assert.deepEqual(await call(lesson.name, { job }), { lane })
  })
  const prior = await read('bundle/adapt.json')
  assert.equal(prior.runtimePin, report.pin)
  assert.doesNotMatch(JSON.stringify([prior, report]), /west|J26|records\.csv/)
  await save(
    'shift.json',
    rows.slice(1).map(([ticket, place]) => ({ place, ticket })),
  )
  const next = opts('shift.json', { out: at('new'), previous: at('bundle/adapt.json') })
  const preview = await previewAdapt(file, next)
  assert.equal(preview.changes[0].beforeFormat, 'csv')
  assert.equal(preview.changes[0].afterFormat, 'json')
  await adapt(file, { ...next, pin: preview.pin })
  assert.equal((await read('new/adapt.json')).previous, prior.checksum)
  await connect(
    async ({ call }) =>
      assert.deepEqual(await call(lesson.name, { job: 'J98' }), { lane: 'north' }),
    'new',
  )
  await save('forged.json', { ...prior, runtimePin: '0'.repeat(64) })
  await assert.rejects(
    previewAdapt(file, { ...next, previous: at('forged.json') }),
    /ADAPT_PREVIOUS/,
  )
  await save('lesson.json', { ...lesson, name: 'different' })
  await assert.rejects(previewAdapt(file, next), /ADAPT_PREVIOUS/)
  assert.ok(!(await readdir(dir)).some((n) => n.startsWith('.any2mcp')))
})
test('validate all sources, local paths, grants and data flow before training', async (t) => {
  const { at, opts, file, save } = await setup(t)
  await save('records.csv', csv)
  for (const source of [
    [],
    ['indexer=a.csv', 'indexer=b.csv'],
    ['indexer=http://example.org/'],
    ['indexer=http://127.0.0.1:8091/a?k=1'],
    ['indexer=file:///tmp/test.py'],
    ['indexer=a.bin'],
  ]) {
    await assert.rejects(previewAdapt(file, { source }), /ADAPT_SOURCE/)
  }
  await assert.rejects(
    previewAdapt(file, { source: ['indexer=http://127.0.0.1:8091/list'] }),
    /ADAPT_CONFIRM_READ/,
  )
  await assert.rejects(
    previewAdapt(file, { ...opts(), candidate: ['indexer.inc'] }),
    /ADAPT_CANDIDATE/,
  )
  await symlink(at('records.csv'), at('link.csv'))
  await assert.rejects(previewAdapt(file, opts('link.csv')), /DATASET_SOURCE/)
  for (const patch of [
    { url: 'http://127.0.0.1:8181/data' },
    { name: 'adapt' },
    { sources: [{ name: 'indexer', examples: lesson.examples, kind: 'dataset' }] },
  ]) {
    await save('lesson.json', { ...lesson, ...patch })
    await assert.rejects(previewAdapt(file, opts()), /ADAPT_LESSON/)
  }
  await save('lesson.json', {
    ...lesson,
    sources: [{ name: 'indexer', examples: lesson.examples, from: ['input.other'] }],
  })
  await assert.rejects(previewAdapt(file, opts()), /ADAPT_FLOW/)
  await save('lesson.json', '{"name":"z","name":"a"}')
  await assert.rejects(previewAdapt(file, opts()), /INVALID_PROJECT_FILE/)
})
test('failed and ambiguous demonstrations cannot be fixed by consulting the final row', async (t) => {
  const { file, opts, save, dir } = await setup(t)
  const p = opts()
  for (const [content, reason] of [
    [csv.replace('south', 'east'), /HOLDOUT_FAILED/],
    [
      rows
        .map(([job, lane], i) =>
          [job, lane, i === 0 ? 'another' : i === 3 ? 'diff' : lane].join(','),
        )
        .join('\n'),
      /AMBIGUOUS/,
    ],
  ]) {
    await save('records.csv', content)
    await assert.rejects(adapt(file, { ...p, pin: (await previewAdapt(file, p)).pin }), reason)
    assert.deepEqual((await readdir(dir)).sort(), ['lesson.json', 'records.csv'])
  }
})

test('a JavaScript export and WebAssembly can fill the same slot with reversed parameters', async (t) => {
  const demo = {
    version: 1,
    name: 'availability',
    examples: [
      [20, 6, 14],
      [127, 83, 44],
      [74, 15, 59],
    ].map(([a, b, c]) => ({
      input: { reserved: String(b), onhand: String(a) },
      output: { available: String(c) },
    })),
  }
  const { at, file, save, opts, connect } = await setup(t, demo)
  const code = `/**
 * @example
 * stock.left(20, 6); // => 14
 * stock.left(127, 83); // => 44
 */
exports.left=(a,b)=>a-b
`
  await save('stock.cjs', code)
  const scope = opts('stock.cjs')
  const proposed = await previewAdapt(file, scope)
  assert.equal(proposed.ready, false)
  assert.equal(proposed.sources[0].method, 'left')
  assert.deepEqual(proposed.sources[0].order, ['onhand', 'reserved'])
  await assert.rejects(
    adapt(file, { ...scope, pin: proposed.pin, confirmRun: true }),
    /ADAPT_CANDIDATE/,
  )
  const selected = { ...scope, candidate: ['indexer.left'] }
  const { pin } = await previewAdapt(file, selected)
  assert.notEqual(pin, proposed.pin)
  await assert.rejects(adapt(file, { ...selected, pin }), /ADAPT_CONFIRM_RUN/)
  const js = await adapt(file, { ...selected, pin, confirmRun: true })
  assert.equal(js.selected[0].provider, 'jsdoc')
  await writeFile(
    at('stock.wasm'),
    await compileWat(await readFile('examples/wasm/stock.wat', 'utf8')),
  )
  const wasm = opts('stock.wasm', {
    out: at('new'),
    confirmRun: true,
    previous: at('bundle/adapt.json'),
  })
  const next = await previewAdapt(file, wasm)
  assert.equal(next.changes[0].after, 'wasm')
  await adapt(file, { ...wasm, pin: next.pin })
  for (const path of ['bundle', 'new'])
    await connect(async ({ call }) => {
      for (const [onhand, reserved, available] of [
        ['65', '12', '53'],
        ['44', '7', '37'],
      ]) {
        assert.deepEqual(await call(demo.name, { onhand, reserved }), { available })
      }
    }, path)
})
test('preview never executes JavaScript and rejects a documented holdout', async (t) => {
  const { save, file, opts } = await setup(t)
  await save(
    'one.js',
    `/**
 * @example
 * kit.lane('J26'); // => 'west'
 * kit.lane('J48'); // => 'east'
 */
 throw Error('this must not execute')`,
  )
  const o = opts('one.js', { candidate: ['indexer.lane'], confirmRun: true })
  const { pin } = await previewAdapt(file, o)
  await assert.rejects(adapt(file, { ...o, pin }), /JSDOC_/)
  await save(
    'one.js',
    `/**
 * @example
 * kit.lane('J26'); // => 'west'
 * kit.lane('J48'); // => 'east'
 * kit.lane('J72'); // => 'south'
 */`,
  )
  await assert.rejects(previewAdapt(file, o), /JSDOC_CHECK/)
})
test('recognize plain and formula workbooks before any native calculation', async (t) => {
  const { file, save, at, opts } = await setup(t)
  await xlsx(at('read.xlsx'), rows)
  await ods(at('read.ods'), rows)
  await save('read.tsv', csv.replaceAll(',', '\t'))
  for (const extension of ['tsv', 'ods', 'xlsx']) {
    const p = await previewAdapt(file, opts('read.' + extension))
    assert.equal(p.sources[0].format, extension)
    assert.equal(p.sources[0].provider, 'dataset')
    assert.equal(p.confirmRun, false)
  }
  await staffing(at('calc.xlsx'))
  await save('lesson.json', staff)
  const options = opts('calc.xlsx')
  const p = await previewAdapt(file, options)
  assert.equal(p.sources[0].provider, 'sheet')
  assert.equal(p.confirmRun, true)
  await assert.rejects(adapt(file, { ...options, pin: p.pin }), /ADAPT_CONFIRM_RUN/)
})
const staff = {
  version: 1,
  name: 'exam_staffing',
  examples: [
    [2, 5],
    [3, 7],
    [4, 10],
    [7, 16],
  ].map(([a, b]) => ({ input: { rooms: String(a) }, output: { proctors: String(b) } })),
}
test(
  'a reviewed formula template is recalculated and exposed as one task',
  { skip: process.env.ANY2MCP_SHEET_TEST !== '1' },
  async (t) => {
    const { at, opts, file, connect } = await setup(t, staff)
    await staffing(at('staff.xlsx'))
    const options = opts('staff.xlsx', { confirmRun: true })
    const report = await adapt(file, { ...options, pin: (await previewAdapt(file, options)).pin })
    assert.equal(report.selected[0].provider, 'sheet')
    await connect(async ({ call }) =>
      assert.deepEqual(await call(staff.name, { rooms: '10' }), { proctors: '22' }),
    )
  },
)

test(
  'built-in Python choices have fixed names and the reviewed method is the only candidate',
  { skip: process.env.ANY2MCP_PYTHON_TEST !== '1' },
  async (t) => {
    const task = {
      version: 1,
      name: 'month_length',
      examples: JSON.parse(await readFile('examples/python/calendar.json', 'utf8')),
    }
    const { at, file, connect } = await setup(t, task)
    const scope = {
      source: ['calendar=stdlib:calendar'],
      out: at('bundle'),
      confirmSamples: true,
      confirmRun: true,
    }
    await assert.rejects(previewAdapt(file, { source: ['calendar=stdlib:other'] }), /ADAPT_SOURCE/)
    const info = await previewAdapt(file, scope)
    assert.equal(info.ready, false)
    const granted = { ...scope, candidate: ['calendar.monthrange'] }
    const plan = await previewAdapt(file, granted)
    assert.equal(plan.sources[0].library, 'stdlib:calendar')
    await assert.rejects(adapt(file, { ...granted, pin: info.pin }), /ADAPT_PIN/)
    await adapt(file, { ...granted, pin: plan.pin })
    await connect(async ({ call }) => {
      for (const [vintage, span] of [
        ['2000', '29'],
        ['1900', '28'],
      ])
        assert.deepEqual(await call(task.name, { period: '2', vintage }), { span })
    })
  },
)
test('one independent example is sufficient only for an explicitly chosen documented method', async (t) => {
  const check = { input: { text: 'ParcelBox' }, output: { slug: 'parcel-box' } }
  const { save, file, opts, at } = await setup(t, {
    ...lesson,
    sources: [{ name: 'indexer', check }],
  })
  await assert.rejects(previewAdapt(file, opts()), /ADAPT_DOCUMENTATION_REQUIRED/)
  await assert.rejects(previewAdapt(file, opts('kit.js')), /ADAPT_DOCUMENTATION_REQUIRED/)
  const spec = { source: ['indexer=' + at('kit.js')], candidate: ['indexer.kebabCase'] }
  await copyFile('node_modules/lodash/lodash.js', at('kit.js'))
  const reviewed = await previewAdapt(file, spec)
  assert.equal(reviewed.sources[0].training, 3)
  assert.equal(reviewed.sources[0].heldOut, 1)
  assert.equal(reviewed.sources[0].method, 'kebabCase')
  await save('lesson.json', {
    ...lesson,
    sources: [{ name: 'indexer', check: { input: { a: '2', b: '3' }, output: { v: '6' } } }],
  })
  await assert.rejects(
    previewAdapt(file, { ...spec, candidate: ['indexer.repeat'] }),
    /ADAPT_JSDOC_ORDER/,
  )
})
