import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { mkdir, realpath, writeFile, readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { Command } from 'commander'
import { commands, records, using, quote, verifyPlugin } from '../walkthrough/support.mjs'

const digest = (v) => createHash('sha256').update(v).digest('hex')
const oldFile = 'original.csv',
  newFile = 'expanded.csv'
const charge = 'shipment',
  length = 'to_cm'
const measures = [
  ['10', '25.4'],
  ['2', '5.08'],
  ['1', '2.54'],
  ['3.5', '8.89'],
]
const convert = ([inch, cm]) => ({ input: { inch }, output: { cm } })
async function teach(teacher) {
  return using(teacher, async ({ call }) => {
    const step = async (tool, input) => (await call('a2m_step', { tool, input })).output
    for (const row of records.slice(0, 2)) {
      const { input } = quote(row)
      await call('a2m_begin', { input })
      const packet = await step('parcel_data', { key: input.parcel })
      const grams = await step('units_kg_to_gram', { value: packet.value_1 })
      const route = await step('delivery_zone', { hall: packet.value_2 })
      const amount = await step('freight_cost', { grams: grams.value, zone: route.zone })
      await call('a2m_finish', { output: { fee: amount.cents } })
    }
    const plan = await call('a2m_preview', {})
    assert.deepEqual(plan.workflow.steps[3].args, { grams: 'step2.value', zone: 'step3.zone' })
    const shipping = await call('a2m_publish', { name: charge, holdout: quote(records[2]) })
    for (const row of measures.slice(0, 2)) {
      const { input } = convert(row)
      await call('a2m_begin', { input })
      const result = await step('units_inch_to_cm', { value: input.inch })
      await call('a2m_finish', { output: { cm: result.value } })
    }
    await call('a2m_preview', {})
    const size = await call('a2m_publish', { name: length, holdout: convert(measures[2]) })
    return [shipping, size]
  })
}

export async function delivery(folder, installed = false) {
  const path = resolve(folder)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await mkdir(path, { mode: 0o700 })
  const root = await realpath(path)
  const { read, run, save, text } = commands(root, installed)
  const units = await run('discover-units', '--tools', 'tools')
  assert.ok(units.report.verified >= 2)
  const plugin = await verifyPlugin(root, run)
  const kg = (s) => String(Number(s) / 1000)
  const previous =
    'parcel,hall,kilograms\n' +
    records
      .slice(0, 3)
      .map(([id, location, mass]) => [id, location, kg(mass)].join(','))
      .join('\n') +
    '\n'
  const next =
    'kilograms,parcel,hall\n' +
    records.map(([id, location, mass]) => [kg(mass), id, location].join(',')).join('\n') +
    '\n'
  for (const [file, body] of [
    [oldFile, previous],
    [newFile, next],
  ])
    await writeFile(join(root, file), body, { mode: 0o600, flag: 'wx' })
  await run(
    'learn-dataset',
    oldFile,
    '--tools',
    'tools',
    '--name',
    'parcel_data',
    '--key',
    'parcel',
    '--column',
    'kilograms',
    '--column',
    'hall',
  )
  const flags = ['--allow-dataset', oldFile, ...plugin, '--allow-units', '--confirm-samples']
  const selected = [
    'parcel_data',
    'units_kg_to_gram',
    'delivery_zone',
    'freight_cost',
    'units_inch_to_cm',
  ]
  const teacher = await run(
    'teacher-config',
    '--tools',
    'tools',
    '--workspace',
    'original',
    '--keep-examples',
    ...flags,
    ...selected.flatMap((t) => ['--only', t]),
  )
  const tasks = await teach(teacher.mcpServers.any2mcp_teacher)
  const pin = (await text('batch-pin', ...tasks.map((t) => t.name + '=' + t.pin))).trim()
  assert.match(pin, /^[a-f0-9]{64}$/)
  const base = [
    'refresh',
    ...tasks.map((t) => 'original/' + t.exampleFile),
    '--bundle',
    'original',
    '--recorded',
    '--pin',
    pin,
    ...flags,
  ]
  assert.equal((await run(...base)).status, 'healthy')
  const change = [
    '--allow-dataset',
    newFile,
    '--replace-dataset',
    digest(previous) + '=' + digest(next),
    '--out',
    'candidate',
  ]
  await assert.rejects(run(...base, ...change), /REFRESH_SNAPSHOT_COLUMNS/)
  const report = await run(...base, ...change, '--allow-column-reorder')
  assert.equal(report.status, 'refreshed')
  assert.notEqual(report.pin, pin)
  assert.equal(report.tasks[1].pin, tasks[1].pin)
  assert.notEqual(report.tasks[0].pin, tasks[0].pin)
  const affected = report.maintenance.impact[0].consumers
  assert.deepEqual(affected, [{ name: charge, steps: ['step1'], outputs: ['fee'] }])
  const before = await read('original/shipment/tools/parcel_data.json')
  const after = await read('candidate/shipment/tools/parcel_data.json')
  assert.deepEqual(before.contract.selected, [3, 2])
  assert.deepEqual(after.contract.selected, [1, 3])
  const client = (await read('candidate/gateway.json')).mcpServers.any2mcp
  assert.ok(client.args.includes('--recorded'))
  assert.ok(client.args.includes(join(root, newFile)) && !client.args.includes(join(root, oldFile)))
  const trials = []
  // Only synthetic observations from the demo, kept outside customer bundles.
  const probe = async (server, rows, batch = true) =>
    using(server, async ({ request, call }) => {
      const outputs = []
      for (const row of rows) {
        const { input, output } = quote(row)
        const result = await request(charge, input)
        if (row === records[3]) assert.equal(result.isError, true)
        else assert.deepEqual(result.structuredContent, output)
        outputs.push({ input, actual: result.isError ? null : result.structuredContent })
      }
      if (batch) assert.deepEqual(await call(length, { inch: '3.5' }), { cm: '8.89' })
      return outputs
    })
  const seen = await probe(
    (await read('original/shipment/mcp.json')).mcpServers.any2mcp,
    records.slice(0, 4),
    false,
  )
  await using(client, async ({ call, request, client: c }) => {
    assert.deepEqual((await c.listTools()).tools.map((t) => t.name).sort(), [charge, length])
    for (const r of records) {
      const { input, output } = quote(r)
      const actual = await call(charge, input)
      assert.deepEqual(actual, output)
      trials.push({ input, actual })
    }
    assert.deepEqual(await call(length, { inch: '3.5' }), { cm: '8.89' })
    assert.ok((await request('parcel_data', { key: 'BOX-104' })).isError)
  })
  const restored = await run(...base, '--restore', '--out', 'restored')
  assert.equal(restored.pin, pin)
  const rollback = (await read('restored/gateway.json')).mcpServers.any2mcp
  const last = await probe(rollback, records.slice(0, 4))
  assert.deepEqual(last, seen)
  const result = {
    verifiedUnits: units.report.verified,
    affected,
    original: pin,
    candidate: report.pin,
    restored: restored.pin,
    newOrders: trials.length - 3,
    unchanged: length,
    gateway: 'candidate/gateway.json',
  }
  await save('comparison.json', result)
  const view = {
    ...result,
    observations: { original: seen, candidate: trials, restored: last },
    columns: {
      original: before.contract,
      candidate: after.contract,
      restored: (await read('restored/shipment/tools/parcel_data.json')).contract,
    },
    methods: report.tasks.map((t) => ({
      name: t.name,
      current: t.pin,
      previous: t.maintenance.previous,
      passed: t.verification.passed,
    })),
  }
  const html = await readFile(new URL('./comparison.html', import.meta.url), 'utf8')
  await writeFile(
    join(root, 'index.html'),
    html.replace('@@RESULT@@', () => JSON.stringify(view).replaceAll('<', '\\u003c')),
    { mode: 0o600, flag: 'wx' },
  )
  return result
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = new Command()
    .requiredOption('--out <dir>', 'fresh private demonstration directory')
    .option('--installed', 'use the trusted local installation under node_modules')
    .parse()
    .opts()
  console.log(JSON.stringify(await delivery(opts.out, opts.installed), null, 2))
}
