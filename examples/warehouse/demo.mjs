import assert from 'node:assert/strict'
import { Command } from 'commander'
import { join, resolve, dirname } from 'node:path'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fixture, demonstrate } from '../show-select/app.mjs'
import { writeWorkbook } from '../xlsx/workbook.mjs'
import { commands, using } from '../walkthrough/support.mjs'

// Independent synthetic shipping ledger. Expectations are based on integer
// grams. The workbook contains only gross and tare in kilograms and the zone.
export const ledger = [
  ['PK-101', 1375, 125, 'East', 360],
  ['PK-102', 2420, 410, 'West', 900],
  ['PK-103', 1785, 285, 'South', 900],
  ['PK-104', 310, 309, 'North', 240],
  ['PK-105', 650, 151, 'West', 180],
  ['PK-106', 600, 100, 'East', 120],
  ['PK-107', 704, 203, 'South', 600],
  ['PK-108', 1164, 165, 'West', 360],
  ['PK-109', 1234, 234, 'East', 240],
  ['PK-110', 1597, 596, 'North', 720],
  ['PK-111', 3501, 499, 'East', 840],
  ['PK-112', 5225, 225, 'South', 3000],
  ['PK-113', 4783, 280, 'North', 2400],
  ['PK-114', 9310, 310, 'East', 2160],
  ['PK-115', 9999, 1, 'West', 3600],
]
const row = ([parcel, gross, tare, zone, fee]) => ({
  parcel,
  gross: String(gross / 1000),
  tare: String(tare / 1000),
  zone,
  net: String((gross - tare) / 1000),
  grams: String(gross - tare),
  fee: String(fee),
})
const expected = ({ grams, fee }) => ({ grams, fee })
const samples = ledger.map(row)
export const project = {
  version: 1,
  name: 'shipment',
  sources: 'granted',
  maxCalls: 512,
  maxSteps: 4,
  conversions: [{ step: 3, from: 'kg', to: 'gram' }],
  examples: samples.slice(0, 3).map((e, i) => ({
    input: { parcel: e.parcel },
    output: expected(e),
    ...(i === 2 ? {} : { via: [e.gross, e.net, e.grams] }),
  })),
}

export async function warehouse(out, installed = false) {
  const dir = resolve(out)
  await mkdir(dirname(dir), { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 })
  const root = await realpath(dir)
  const { read, run, save } = commands(root, installed)
  const runtime = installed
    ? pathToFileURL(resolve('node_modules/any2mcp/dist') + '/')
    : new URL('../../dist/', import.meta.url)
  const { showHeadless } = await import(new URL('show/index.js', runtime))
  const { learned, saveTool } = await import(new URL('capability.js', runtime))
  await writeWorkbook(join(root, 'parcels.xlsx'), [
    ['id', 'gross_kg', 'tare_kg', 'zone'],
    ...ledger.map(([id, gross, tare, zone]) => [id, gross / 1000, tare / 1000, zone]),
  ])
  await save('lesson.json', project)
  const calc = await run('discover-calc', '--tools', 'tools')
  const units = await run('discover-units', '--tools', 'tools')
  await run('learn-dataset', 'parcels.xlsx', '--name', 'packages', '--tools', 'tools')
  const app = await fixture(0, true)
  const flags = [
    '--allow-origin',
    app.origin,
    '--allow-dataset',
    'parcels.xlsx',
    '--allow-calc',
    '--allow-units',
    '--confirm-samples',
  ]
  const port = new URL(app.origin).port
  let result
  try {
    const spec = await showHeadless(app.url, demonstrate)
    await saveTool(join(root, 'tools'), learned({ name: 'region_quote', ...spec }))
    console.log(
      'Demonstrated the calculator. Searching',
      2 + calc.report.verified + units.report.verified,
      'approved operations.',
    )
    result = await run(
      'generate',
      'lesson.json',
      '--discover',
      '--tools',
      'tools',
      '--out',
      'shipment',
      ...flags,
    )
    const names = result.plan.steps.map((s) => s.tool)
    assert.deepEqual(names, ['packages', 'calc_subtract', 'units_kg_to_gram', 'region_quote'])
    assert.equal(result.search.poolSize, 2 + calc.report.verified + units.report.verified)
    assert.deepEqual(result.plan.steps[1].args, {
      left: 'packages.value_1',
      right: 'packages.value_2',
    })
    assert.deepEqual(result.plan.steps[3].args, {
      field1: 'units_kg_to_gram.value',
      field2: 'packages.value_3',
    })
    assert.equal(result.verification.passed, 3)
    assert.equal(result.confirmedConversions[0].input, 'calc_subtract.value')
    const { args } = (await read('shipment/mcp.json')).mcpServers.any2mcp
    assert.deepEqual(args.filter((_, i) => args[i - 1] === '--only').sort(), names.sort())
    assert.ok(app.requests.every((r) => r.path === '/shipping' && r.method === 'GET' && !r.cookie))
    await save('learning.json', { calc: calc.report, units: units.report, report: result })
    console.log('Selected four operations and verified training plus holdout.')
  } finally {
    app.close()
  }
  const gateway = {
    command: process.execPath,
    args: [
      fileURLToPath(new URL('gateway.mjs', import.meta.url)),
      root,
      port,
      result.pin,
      ...(installed ? [process.cwd()] : []),
    ],
    env: (await read('shipment/mcp.json')).mcpServers.any2mcp.env,
  }
  const outcomes = []
  const validate = async (rows) =>
    using(gateway, async ({ client, request, call }) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ['shipment'],
      )
      for (const entry of rows) {
        const actual = await call('shipment', { parcel: entry.parcel })
        assert.deepEqual(actual, expected(entry))
        outcomes.push({ ...entry, actual })
      }
      assert.ok((await request('packages', { key: 'PK-101' })).isError)
      assert.ok((await request('shipment', { parcel: 'PK-999' })).isError)
    })
  // A separate application and transport must survive a full restart.
  await validate(samples.slice(3, 9))
  await validate(samples.slice(9))
  assert.equal(outcomes.length, 12)
  await save('gateway.json', { mcpServers: { warehouse: gateway } })
  const summary = {
    pool: result.search.poolSize,
    calls: result.search.calls,
    pruned: result.search.prunedByInput,
    tasks: result.plan.steps.map((s) => s.tool),
    pin: result.pin,
    verified: result.verification.passed,
    newInputs: outcomes.length,
  }
  const report = { summary, outcomes }
  await save('results.json', report)
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8')
  await writeFile(
    join(root, 'index.html'),
    html.replace('@@RESULT@@', () => JSON.stringify(report).replaceAll('<', '\\u003c')),
    { mode: 0o600, flag: 'wx' },
  )
  return summary
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = new Command()
    .requiredOption('--out <dir>', 'new local demonstration folder')
    .option('--installed', 'use the trusted installation under node_modules')
    .parse()
    .opts()
  console.log(JSON.stringify(await warehouse(opts.out, opts.installed), null, 2))
}
