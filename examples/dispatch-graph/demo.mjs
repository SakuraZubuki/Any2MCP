import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import {
  arithmetic,
  arithmeticExamples,
  checks,
  name,
  openSites,
  operation,
  wasm,
} from './fixtures.mjs'

const opts = new Command()
  .requiredOption('--out <folder>')
  .option('--installed')
  .option('--live')
  .parse()
  .opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, read, save } = commands(root, opts.installed)
const local = (file) => new URL(file, import.meta.url)
for (const file of ['docks.csv', 'retired.csv'])
  await copyFile(local(file), join(root, file), constants.COPYFILE_EXCL)
await writeFile(join(root, 'delta.wasm'), wasm, { flag: 'wx', mode: 0o600 })
await save('arithmetic.json', arithmeticExamples)
const delta = await run(
  'learn-wasm',
  'delta.wasm',
  '--name',
  arithmetic,
  '--examples',
  'arithmetic.json',
  '--tools',
  'candidates',
  '--confirm-wasm',
)
assert.equal(delta.exportName, 'delta')
assert.deepEqual(delta.parameters, ['ready', 'requested'])
assert.equal(delta.heldOut, 1)

// Verify references by provider and column, independent of the order in
// which the two lookups and the two downstream consumers were scheduled.
function checkGraph(report) {
  assert.equal(report.status, 'published')
  assert.equal(report.mode, 'team')
  assert.equal(report.verification.passed, 5)
  const { discovery: d } = report
  assert.equal(d.topology, 'graph')
  assert.deepEqual([d.training, d.sourceHoldout, d.taskHoldout], [3, 1, 1])
  const { steps, outputs } = d.graph
  assert.equal(steps.length, 4)
  const { dataset, table, spec, catalog } = Object.fromEntries(steps.map((s) => [s.kind, s]))
  assert.deepEqual([catalog.source, dataset.source, spec.source, table.source], [1, 2, 3, 4])
  assert.equal(catalog.tool, arithmetic)
  assert.equal(spec.operation, operation)
  assert.deepEqual(spec.args, { key: 'input.order' })
  assert.deepEqual(table.args, { key: 'input.bin' })
  function ref(step, key, column) {
    const field = step.fields.find((f) => f.key === key && f.column === column)
    assert.ok(field)
    return step.id + '.' + field.alias
  }
  assert.deepEqual(dataset.args, { key: ref(spec, 'order', 'lane') })
  assert.deepEqual(catalog.args, {
    ready: ref(table, 1, 2),
    requested: ref(spec, 'order', 'units'),
  })
  assert.deepEqual(outputs, { balance: catalog.id + '.result', dock: ref(dataset, 1, 2) })
  return steps.indexOf(catalog) + 1
}
function checkScope(config, sites, report) {
  const values = (flag) =>
    config.args.flatMap((v, i) => (v === flag ? [config.args[i + 1]] : [])).sort()
  assert.deepEqual(values('--allow-origin'), [sites.stock, sites.sales].sort())
  assert.deepEqual(values('--allow-wasm'), [join(root, 'delta.wasm')])
  assert.deepEqual(values('--allow-dataset'), [join(root, 'docks.csv')])
  assert.deepEqual(values('--only'), report.selected.map((t) => t.name).sort())
  assert.deepEqual(values('--pin'), [report.pin])
  assert.deepEqual(config.args.filter((s) => s.startsWith('--allow-')).sort(), [
    '--allow-dataset',
    '--allow-origin',
    '--allow-origin',
    '--allow-wasm',
  ])
  assert.ok(!JSON.stringify(config).includes('retired.csv'))
}
async function publicTool(client) {
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map((t) => t.name),
    [name],
  )
  assert.equal(tools[0].annotations.readOnlyHint, true)
  assert.deepEqual(Object.keys(tools[0].inputSchema.properties).sort(), ['bin', 'order'])
  assert.deepEqual(Object.keys(tools[0].outputSchema.properties).sort(), ['balance', 'dock'])
}
const verified = []
async function verify(call, { input, output }) {
  const actual = await call(name, input)
  assert.deepEqual(actual, output)
  verified.push({ input, output: actual })
}
async function refused(request, tool, input) {
  const reply = await request(tool, input)
  assert.equal(reply.isError, true)
  assert.equal(reply.structuredContent, undefined)
}

const sites = await openSites()
const ports = [sites.stock, sites.sales].map((o) => new URL(o).port)
let exported, summary
try {
  await save('request.json', sites.request)
  const approved = [
    '--allow-origin',
    sites.stock,
    '--allow-origin',
    sites.sales,
    '--allow-operation',
    operation,
    '--allow-dataset',
    'docks.csv',
    '--allow-wasm',
    'delta.wasm',
    '--confirm-read',
    '--confirm-samples',
  ]
  const discover = [
    'discover',
    'request.json',
    '--tools',
    'candidates',
    ...approved,
    '--allow-dataset',
    'retired.csv',
    '--only',
    arithmetic,
    '--confirm-handoffs',
    '--keep-examples',
  ]
  // An additional catalog grant must be rejected before either site is read.
  await assert.rejects(
    run(...discover, '--only', 'other_tool', '--out', 'refused'),
    /DISCOVER_ONLY_MISMATCH/,
  )
  await assert.rejects(lstat(join(root, 'refused')), { code: 'ENOENT' })
  assert.deepEqual(sites.counts, { bins: 0, orders: 0, unexpected: 0 })
  const report = await run(...discover, '--out', 'bundle')
  const slot = checkGraph(report)
  const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
  checkScope(config, sites, report)
  await using(config, async ({ call, request, client }) => {
    await publicTool(client)
    await verify(call, checks[0])
    await refused(request, arithmetic, { ready: '20', requested: '10' })
    for (const fault of ['missing', 'drift']) {
      sites.state[fault] = true
      try {
        await refused(request, name, checks[0].input)
      } finally {
        sites.state[fault] = false
      }
    }
    await verify(call, checks[1])
  })
  const refresh = await run(
    'refresh',
    'bundle/evidence/project.json',
    '--bundle',
    'bundle',
    '--pin',
    report.pin,
    ...approved,
  )
  assert.equal(refresh.status, 'healthy')
  assert.equal(sites.counts.unexpected, 0)
  await save('refresh.json', refresh)
  exported = {
    command: process.execPath,
    args: [
      fileURLToPath(local('serve.mjs')),
      root,
      ...ports,
      report.pin,
      String(slot),
      ...(opts.installed ? [process.cwd()] : []),
    ],
    env: config.env,
  }
  summary = {
    name,
    status: report.status,
    mode: report.mode,
    pin: report.pin,
    discovery: report.discovery,
    verification: report.verification,
    verified,
    rejected: [
      'extra catalog grant',
      'direct arithmetic call',
      'missing order',
      'changed stock header',
    ],
    retiredSourceRemoved: true,
    refresh: refresh.status,
    initialRequests: sites.counts,
  }
} finally {
  await sites.close()
}

// Use a fresh process with the same pinned team and the two exact origins.
await using(exported, async ({ client, call, request }) => {
  await publicTool(client)
  for (const pair of checks.slice(2)) await verify(call, pair)
  await refused(request, name, { order: 'SO-65', bin: 'BIN-X' })
})
// Rebinding both ports verifies that disconnect ended both local fixtures.
const released = await openSites(...ports.map(Number))
await released.close()
summary.rejected.push('unknown bin')
summary.portsReleased = true
await save('task.json', { mcpServers: { any2mcp_dispatch: exported } })
await save('checks.json', summary)
console.log(JSON.stringify(summary, null, 2))
if (opts.live) {
  const { withTrial } = await import('../trial/app.mjs')
  await withTrial(exported, {
    examples: { [name]: checks[0].input },
    hints: {
      [name]:
        '试订单 SO-65、SO-19，库位 BIN-C、BIN-E、BIN-G。balance 为余量，负数表示缺口。dock 为装车口。',
    },
  })
}
