import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { mkdtemp, readFile, writeFile, mkdir, rm, realpath, copyFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Command } from 'commander'
import { compileWat } from '../wasm/demo.mjs'
import { call } from '../../dist/client.js'

const settings = new Command()
  .option(
    '--out <folder>',
    'keep the self-contained local sample inputs, session and generated MCP bundles',
  )
  .option('--installed', 'use a trusted local npm installation of any2mcp in the current project')
  .parse()
  .opts()
const file = (path) => fileURLToPath(new URL(path, import.meta.url))
const cli = settings.installed
  ? resolve('node_modules/any2mcp/dist/cli.js')
  : file('../../dist/cli.js')
async function output() {
  if (!settings.out) return await mkdtemp(join(tmpdir(), 'any2mcp-studio-demo-'))
  const root = resolve(settings.out)
  await mkdir(dirname(root), { recursive: true, mode: 0o700 })
  await mkdir(root, { mode: 0o700 })
  return root
}
const root = await realpath(await output())
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
const save = (filename, data) =>
  writeFile(join(root, filename), JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
const run = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, [cli, ...args, '--tools', 'sources'], {
        cwd: root,
      })
    ).stdout,
  )
const line = (i) => ({
  input: { reference: 'REF-' + i, held: String(i * 3 + 5) },
  output: { item: 'Tile ' + i, available: String(105 + 8 * i) },
})
const target = ({ name, pin }) => ({ name, pin })
async function connect(config, op) {
  const c = new Client({ name: 'studio-operator', version: '1' })
  try {
    await c.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
    return await op(c)
  } finally {
    await c.close()
  }
}

try {
  // The operator approves exactly two synthetic tables and one numeric plugin.
  const rows = Array.from({ length: 23 }, (_, i) =>
    ['REF-' + i, 'Tile ' + i, 110 + 11 * i].join(','),
  )
  await writeFile(join(root, 'parts.csv'), 'id,item,units\n' + rows.join('\n') + '\n', {
    flag: 'wx',
  })
  await copyFile(file('../challenge/prices.csv'), join(root, 'prices.csv'))
  await writeFile(
    join(root, 'stock.wasm'),
    await compileWat(await readFile(file('../wasm/stock.wat'), 'utf8')),
    { flag: 'wx' },
  )
  await run('learn-dataset', 'parts.csv', '--name', 'inventory')
  await run('learn-dataset', 'prices.csv', '--name', 'prices')
  const module = await run(
    'learn-wasm',
    'stock.wasm',
    '--name',
    'calculator',
    '--examples',
    file('../wasm/examples.json'),
    '--confirm-wasm',
  )
  const cfg = await run(
    'studio-config',
    '--workspace',
    'tasks',
    '--allow-dataset',
    'parts.csv',
    '--allow-dataset',
    'prices.csv',
    '--allow-wasm',
    'stock.wasm',
    '--confirm-samples',
  )
  await save('studio.json', cfg)
  const host = cfg.mcpServers.any2mcp_studio
  const { examples } = await read(file('../challenge/task.json'))
  const { inputs: probes } = await read(file('../challenge/probes.json'))
  const { input, output: expected, probe } = await read(file('../challenge/answer.json'))
  const price = { name: 'web_quote', examples, candidates: ['prices'] }
  const lesson = { name: 'available_parts', examples: [0, 1, 2].map(line) }
  await save('lesson.json', lesson)
  await save('compare.json', { ...price, probes })
  const evidence = await connect(host, async (c) => {
    const tools = (await c.listTools()).tools
    const catalog = await call(c, 'a2m_catalog', {})
    assert.equal(catalog.approved, 3)
    const ambiguous = await c.callTool({ name: 'a2m_learn', arguments: price })
    assert.equal(ambiguous.isError, true)
    assert.equal(ambiguous.content[0].text, 'GENERATE_AMBIGUOUS')
    const comparison = await call(c, 'a2m_compare', { ...price, probes })
    assert.equal(comparison.recommended.probe, probe)
    // The fixture owner supplied the answer outside the inference engine.
    const corrected = {
      ...price,
      examples: [...examples.slice(0, -1), { input, output: expected }, examples.at(-1)],
    }
    const quote = await call(c, 'a2m_learn', corrected)
    assert.equal(quote.verification.passed, 4)
    const result = await call(c, 'a2m_run', { ...target(quote), input: { sku: 'GL-07' } })
    assert.deepEqual(result.output, { product: 'Glaze', price: '41' })
    const stock = await call(c, 'a2m_learn', lesson)
    assert.deepEqual(
      stock.plan.steps.map((s) => s.tool),
      ['inventory', 'calculator'],
    )
    assert.equal(stock.mode, 'team')
    const checked = await call(c, 'a2m_check', {
      ...target(stock),
      examples: Array.from({ length: 10 }, (_, i) => line(i + 3)),
    })
    assert.equal(checked.verification.summary.passed, 10)
    assert.deepEqual((await c.listTools()).tools, tools)
    return { catalog, comparison, quote, stock, checked }
  })
  // A fresh client can use a receipt without access to training samples.
  const request = { ...target(evidence.stock), input: line(13).input }
  await save('request.json', request)
  await connect(host, async (c) =>
    assert.deepEqual((await call(c, 'a2m_run', request)).output, line(13).output),
  )
  const standalone = await read(join(root, 'tasks', evidence.stock.config))
  const config = standalone.mcpServers.any2mcp
  assert.ok(!config.args.includes(join(root, 'prices.csv')))
  const results = await connect(config, async (c) => {
    assert.deepEqual(
      (await c.listTools()).tools.map((t) => t.name),
      ['available_parts'],
    )
    const rows = []
    for (let i = 13; i < 23; i++) {
      const { input, output } = line(i)
      const observed = await call(c, 'available_parts', input)
      assert.deepEqual(observed, output)
      rows.push({ input, output: observed })
    }
    assert.equal(
      (await c.callTool({ name: 'calculator', arguments: { inventory: '9', held: '2' } })).isError,
      true,
    )
    return rows
  })
  await save('evidence.json', { ...evidence, results })
  // The visualization reads only this demo's simple, fixed synthetic CSV.
  // The comparison API itself never returns candidate prices.
  const fixture = async (name) =>
    (await readFile(join(root, name), 'utf8'))
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => line.split(','))
  const replay = {
    results,
    lesson,
    price,
    probes,
    answer: { input, output: expected },
    comparison: evidence.comparison,
    checks: evidence.checked.verification.summary.passed,
    plan: evidence.stock.plan,
    stock: await fixture('parts.csv'),
    prices: await fixture('prices.csv'),
  }
  const view = (await readFile(file('index.html'), 'utf8')).replace('@@DATA@@', () =>
    JSON.stringify(replay).replaceAll('<', '\\u003c'),
  )
  await writeFile(join(root, 'index.html'), view, { mode: 0o600, flag: 'wx' })
  console.log(
    JSON.stringify(
      {
        module: module.exportName,
        recommended: probe,
        solved: evidence.quote.name,
        workflow: evidence.stock.plan,
        independentChecks: evidence.checked.verification.summary.passed,
        freshInputs: results.length,
        hiddenCallsRejected: true,
        clientSettingsChanged: false,
        ...(settings.out ? { directory: root } : {}),
      },
      null,
      2,
    ),
  )
} finally {
  if (!settings.out) await rm(root, { recursive: true, force: true })
}
