import assert from 'node:assert/strict'
import { dirname, join, resolve } from 'node:path'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { Command } from 'commander'
import { testGrants } from '../studio/permissions.mjs'
import { commands, consume, lesson, records, using, verifyPlugin } from '../walkthrough/support.mjs'
import { exportProfiles } from './export.mjs'

const opts = new Command()
  .description(
    'Exercise local software and generate a scoped business tool from a large reviewed catalog.',
  )
  .requiredOption('--out <folder>', 'new private folder')
  .option('--with-units', 'also verify system unit conversions and use a scoped delivery lesson')
  .option('--with-office', 'also test LibreOffice')
  .option('--with-lsp', 'also test bundled local VS Code language services')
  .option(
    '--installed',
    'use a trusted installation under node_modules/any2mcp in the current directory',
  )
  .parse()
  .opts()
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
const flags = [
  ...testGrants(opts.withOffice),
  '--allow-icu',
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
const decision = await using(cfg.mcpServers.any2mcp_studio, async ({ call, client }) => {
  const { resources } = await client.listResources()
  const { prompts } = await client.listPrompts()
  const get = async (uri) => JSON.parse((await client.readResource({ uri })).contents[0].text)
  const summary = await get('any2mcp://catalog/index')
  assert.equal(summary.total, kit.total + 3)
  assert.equal(resources.length, summary.groups.length + 1)
  assert.equal(prompts.length, 3)
  for (const group of summary.groups) {
    const page = await get(group.uri)
    assert.equal(page.pin, summary.pin)
    assert.equal(page.tools.length, group.count)
  }
  await save('resources.json', { summary, prompts })
  const catalog = await call('a2m_catalog', {})
  assert.equal(catalog.approved, kit.total + 3)
  await save('catalog.json', catalog)
  // Keep the large independent-profile experiment separate from blind search.
  // The wider catalog contains numeric operations unrelated to these two sources.
  const candidates = opts.withUnits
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
  assert.equal(decision.mode, 'team')
  assert.equal(decision.verification.passed, 3)
  return decision
})
await save('decision.json', decision)
const results = await consume(await read('tasks/' + decision.config))
await save('results.json', results)
console.log('Verified isolated service against', results.length, 'new parcels.')
const count = await exportProfiles({ root, run, flags, decision, results, read })
assert.equal(count, kit.total + 3)
console.log(
  JSON.stringify(
    {
      directory: root,
      tools: count,
      kitProviders: kit.providers,
      independentProfiles: count,
      search: decision.search,
      verified: decision.verification.passed,
      newInputs: results.length,
    },
    null,
    2,
  ),
)
