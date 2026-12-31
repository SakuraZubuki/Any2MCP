import assert from 'node:assert/strict'
import { Command } from 'commander'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { commands, using } from '../walkthrough/support.mjs'
import { compileWat } from '../wasm/demo.mjs'
import { writeWorkbook } from '../ods/workbook.mjs'
import { document, ledger, store } from './store.mjs'

const local = (p) => fileURLToPath(new URL(p, import.meta.url))
const cases = [
  [1, 2, 750],
  [3, 4, -1870],
  [5, 6, 730],
  [7, 9, 0],
  [12, 10, 4190],
  [10, 12, -4190],
  [4, 8, 550],
  [11, 6, 1065],
  [9, 11, -650],
  [12, 12, 0],
  [8, 5, 910],
  [1, 6, 880],
  [3, 7, -95],
  [2, 9, -285],
  [11, 4, -1125],
].map(([a, b, change]) => {
  const [left, x] = ledger[a - 1],
    [right, y] = ledger[b - 1]
  assert.equal(x - y, change)
  return {
    input: { left, right },
    output: { leftCents: String(x), rightCents: String(y), delta: String(change) },
  }
})
const samples = ledger
  .slice(0, 3)
  .map(([key, v]) => ({ input: { key }, output: { price: String(v) } }))
const opts = new Command()
  .requiredOption('--out <directory>')
  .option('--installed')
  .option('--live')
  .option('--check-trial')
  .parse()
  .opts()
const dir = resolve(opts.out)
await mkdir(dirname(dir), { recursive: true, mode: 0o700 })
await mkdir(dir, { mode: 0o700 })
const root = await realpath(dir)
const { read, run, save } = commands(root, opts.installed)
await writeWorkbook(join(root, 'prices.ods'), [
  ['id', 'cents'],
  ...ledger.map(([id, v]) => [id, v]),
])
await writeFile(
  join(root, 'math.wasm'),
  await compileWat(await readFile(local('../wasm/stock.wat'), 'utf8')),
  { flag: 'wx', mode: 0o600 },
)
await run('learn-dataset', 'prices.ods', '--name', 'sheet_price', '--tools', 'tools')
await run(
  'learn-wasm',
  'math.wasm',
  '--examples',
  local('../wasm/examples.json'),
  '--confirm-wasm',
  '--name',
  'difference',
  '--tools',
  'tools',
)
const app = await store()
const outcomes = []
const check = async (call, row) => {
  const actual = await call('price_gap', row.input)
  assert.deepEqual(actual, row.output)
  outcomes.push({ ...row, actual })
}
let report, service
const refused = []
try {
  const sources = [
    { name: 'sheet_price', kind: 'catalog' },
    {
      name: 'api_price',
      kind: 'spec',
      origin: app.origin,
      operation: 'api_price',
      document,
      lookupKey: 'sku',
    },
    { name: 'page_price', kind: 'table', url: app.origin + '/table', examples: samples },
  ]
  const files = []
  for (const source of sources) {
    const name = source.name.replace('_price', '_view')
    const file = name + '.json'
    await save(file, {
      version: 1,
      name,
      maxSteps: 3,
      maxUsesPerTool: 2,
      examples: cases.slice(0, 3),
      sources: [source, { kind: 'catalog', name: 'difference' }],
    })
    files.push(file)
  }
  const flags = [
    '--tools',
    'tools',
    '--confirm-read',
    '--confirm-samples',
    '--allow-dataset',
    'prices.ods',
    '--allow-origin',
    app.origin,
    '--allow-wasm',
    'math.wasm',
  ]
  console.log('Learning paired lookups from ODS, OpenAPI and a visible table.')
  report = await run('generate', ...files, '--out', 'bundle', '--agree-as', 'price_gap', ...flags)
  assert.equal(report.agreement.verification.passed, 3)
  for (const [i, task] of report.tasks.entries()) {
    const lookup = sources[i].name
    const steps = task.plan.steps
    assert.deepEqual(
      steps.map((s) => s.tool),
      [lookup, lookup, 'difference'],
    )
    assert.deepEqual(
      steps.slice(0, 2).map((s) => s.args.key),
      ['input.left', 'input.right'],
    )
    assert.equal(task.selected.length, 2)
    assert.equal(task.verification.passed, 3)
    const cfg = (await read('bundle/' + task.name + '/mcp.json')).mcpServers.any2mcp
    assert.deepEqual(
      cfg.args.filter((_, k) => cfg.args[k - 1] === '--only').sort(),
      ['difference', lookup].sort(),
    )
  }
  console.log('Verified all three workflows. Testing drift and missing rows.')
  const config = (await read('bundle/agreement.json')).mcpServers.any2mcp_agreement
  await using(config, async ({ client, request, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['price_gap'],
    )
    for (const row of cases.slice(3, 9)) await check(call, row)
    const probe = cases[4].input
    for (const [property, value, reason] of [
      ['offset', 5, 'AGREEMENT_MISMATCH'],
      ['missing', true, 'AGREEMENT_UNAVAILABLE'],
    ]) {
      const prior = app.state[property]
      app.state[property] = value
      const reply = await request('price_gap', probe)
      assert.equal(reply.isError, true)
      assert.equal(reply.structuredContent, undefined)
      assert.deepEqual(reply.content, [{ type: 'text', text: reason }])
      refused.push(reason)
      app.state[property] = prior
    }
    assert.deepEqual(await call('price_gap', probe), cases[4].output)
    for (const name of ['sheet_view', 'page_price', 'difference'])
      assert.ok((await request(name, probe)).isError)
  })
  assert.ok(app.state.requests.list && app.state.requests.table)
  assert.equal(app.state.requests.other, 0)
  service = {
    command: process.execPath,
    args: [
      local('serve.mjs'),
      root,
      new URL(app.origin).port,
      report.pin,
      ...(opts.installed ? [process.cwd()] : []),
    ],
    env: config.env,
  }
} finally {
  app.close()
}

await using(service, async ({ call, client }) => {
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    ['price_gap'],
  )
  for (const row of cases.slice(9)) await check(call, row)
})
await save('quotes.json', { mcpServers: { quotes: service } })
const summary = {
  pin: report.pin,
  tasks: report.tasks.map((t) => ({
    name: t.name,
    calls: t.search.calls,
    verified: t.verification.passed,
  })),
  newInputs: outcomes.length,
  refused,
}
const results = { summary, ledger, outcomes }
await save('results.json', results)
const template = await readFile(local('index.html'), 'utf8')
await writeFile(
  join(root, 'index.html'),
  template.replace('@@DATA@@', () => JSON.stringify(results).replaceAll('<', '\\u003c')),
  { flag: 'wx', mode: 0o600 },
)
console.log(JSON.stringify(summary, null, 2))
if (opts.checkTrial) {
  const { checkTrial } = await import('./trial-test.mjs')
  await checkTrial(service, (await read('bundle/gateway.json')).mcpServers.any2mcp)
}
if (opts.live) {
  const { withTrial } = await import('../trial/app.mjs')
  await withTrial(service, {
    examples: { price_gap: cases[4].input },
    hints: { price_gap: '输入 P01 到 P12。金额单位为分，delta 为左边单价减去右边单价。' },
  })
}
