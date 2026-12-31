import assert from 'node:assert/strict'
import { dirname, join, resolve } from 'node:path'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { Command } from 'commander'
import { testGrants } from '../studio/permissions.mjs'
import { commands, consume, lesson, records, using, verifyPlugin } from '../walkthrough/support.mjs'
import { exportProfiles } from './export.mjs'
import { includeJsdoc, jsdocCount } from '../jsdoc/kit.mjs'
import { includeSheets, sheetCount } from './sheet.mjs'
import { includePython, pythonNames } from './python.mjs'
import { includeImages } from './images.mjs'
import { measure } from './measure.mjs'

const opts = new Command()
  .description(
    'Exercise local software and generate a scoped business tool from a large reviewed catalog.',
  )
  .option(
    '--with-jsdoc',
    'verify selected JSDoc examples in the reviewed lodash and inflection sources',
  )
  .option(
    '--with-sheet',
    'learn five business calculations from synthetic XLSX templates using isolated LibreOffice Calc',
  )
  .option('--with-python', 'learn a reviewed set of functions in four Python standard modules')
  .option('--live', 'open a searchable local client after verification')
  .requiredOption('--out <folder>', 'new private folder')
  .option(
    '--with-images',
    'learn two PNG operations from synthetic labels with four native readers',
  )
  .option('--with-calc', 'verify LibreOffice Calc arithmetic in isolated temporary sheets')
  .option('--with-units', 'also verify system unit conversions')
  .option('--scoped', 'limit the shipping lesson to the table and plugin operations')
  .option('--measure', 'use the full catalog to distinguish unique and ambiguous numeric examples')
  .option('--with-office', 'also test LibreOffice')
  .option('--with-lsp', 'also test bundled local VS Code language services')
  .option(
    '--installed',
    'use a trusted installation under node_modules/any2mcp in the current directory',
  )
  .parse()
  .opts()
if (opts.measure && !opts.withUnits) throw new Error('--measure requires --with-units')
const folder = resolve(opts.out)
await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
await mkdir(folder, { mode: 0o700 })
const root = await realpath(folder)
const { run, save, read } = commands(root, opts.installed)
const kit = await run(
  'learn-kit',
  '--out',
  'tools',
  '--with-icu',
  ...(opts.withCalc ? ['--with-calc'] : []),
  ...(opts.withUnits ? ['--with-units'] : []),
  ...(opts.withLsp ? ['--with-lsp'] : []),
  ...(opts.withOffice ? ['--with-office'] : []),
)
await save('kit.json', kit)
const plugin = await verifyPlugin(root, run)
await writeFile(
  join(root, 'packages.csv'),
  'parcel,outbound,grams,returns,backweight\n' + records.map((r) => r.join(',')).join('\n') + '\n',
  { mode: 0o600, flag: 'wx' },
)
await run(
  'learn-dataset',
  'packages.csv',
  '--key',
  'parcel',
  '--name',
  'parcels',
  '--tools',
  'tools',
)
const expected =
  kit.total +
  3 +
  (opts.withImages ? 2 : 0) +
  (opts.withPython ? pythonNames.length : 0) +
  (opts.withSheet ? sheetCount : 0) +
  (opts.withJsdoc ? jsdocCount : 0)
const flags = [
  ...(opts.withSheet ? await includeSheets(root, run, save) : []),
  ...(opts.withJsdoc ? await includeJsdoc(root, run, save) : []),
  ...(opts.withPython ? await includePython(root, run, save) : []),
  ...(opts.withImages ? await includeImages(root, run, save) : []),
  ...testGrants(opts.withOffice),
  '--allow-icu',
  ...(opts.withCalc ? ['--allow-calc'] : []),
  ...(opts.withUnits ? ['--allow-units'] : []),
  ...(opts.withLsp ? ['json', 'css', 'html'].flatMap((language) => ['--allow-lsp', language]) : []),
  ...plugin,
  '--allow-dataset',
  'packages.csv',
]
const cfg = await run(
  'studio-config',
  '--workspace',
  'tasks',
  '--confirm-samples',
  '--tools',
  'tools',
  ...flags,
)
await save('studio.json', cfg)
let libraryPin
const decision = await using(cfg.mcpServers.any2mcp_studio, async ({ call, client }) => {
  const { resources } = await client.listResources()
  const { prompts } = await client.listPrompts()
  const get = async (uri) => JSON.parse((await client.readResource({ uri })).contents[0].text)
  const summary = await get('any2mcp://catalog/index')
  assert.equal(summary.total, expected)
  assert.equal(resources.length, summary.groups.length + 1)
  assert.equal(prompts.length, 3)
  for (const group of summary.groups) {
    const page = await get(group.uri)
    assert.equal(page.pin, summary.pin)
    assert.equal(page.tools.length, group.count)
  }
  await save('resources.json', { summary, prompts })
  const catalog = await call('a2m_catalog', {})
  libraryPin = catalog.pin
  assert.equal(catalog.approved, expected)
  await save('catalog.json', catalog)
  // The default lesson supplies no tool names. Use --scoped for the control.
  const candidates = opts.scoped
    ? catalog.tools.filter((t) => ['dataset', 'peer'].includes(t.provider)).map((t) => t.name)
    : undefined
  console.log(
    'Approved',
    catalog.approved,
    'operations. Searching',
    candidates?.length ?? catalog.approved,
    'candidates.',
  )
  const request = { ...lesson, ...(candidates ? { candidates } : {}) }
  await save('lesson.json', request)
  const decision = await call('a2m_learn', request)
  assert.deepEqual(
    decision.plan.steps.map((s) => s.tool),
    ['parcels', 'delivery_zone', 'freight_cost'],
  )
  assert.equal(decision.search.poolSize, candidates?.length ?? catalog.approved)
  assert.ok(decision.search.calls <= lesson.maxCalls)
  assert.equal(decision.mode, 'team')
  assert.equal(decision.verification.passed, 3)
  return decision
})
await save('decision.json', decision)
const published = await read('tasks/' + decision.config)
assert.ok(
  !published.mcpServers.any2mcp.args.some((s) =>
    [
      '--allow-function',
      '--allow-python',
      '--allow-jsdoc',
      '--allow-export',
      '--allow-sheet',
      '--allow-sheet-tool',
    ].includes(s),
  ),
)
const results = await consume(published)
await save('results.json', results)
console.log('Verified isolated service against', results.length, 'new parcels.')
const measures = opts.measure
  ? await measure({ root, studio: cfg.mcpServers.any2mcp_studio, read, save })
  : undefined
const count = await exportProfiles({ root, run, flags, decision, results, read, measures })
assert.equal(count, expected)
console.log(
  JSON.stringify(
    {
      directory: root,
      tools: count,
      pin: libraryPin,
      kitProviders: kit.providers,
      independentProfiles: count,
      search: decision.search,
      measures,
      verified: decision.verification.passed,
      newInputs: results.length,
    },
    null,
    2,
  ),
)
if (opts.live) {
  const { demoLibrary } = await import('../trial/library.mjs')
  await demoLibrary(root, libraryPin, opts)
}
