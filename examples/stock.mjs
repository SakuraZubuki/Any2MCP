import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { warehouse } from './json/warehouse.mjs'

const file = (name) => fileURLToPath(new URL(name, import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'any2mcp-stock-'))
const tools = join(root, 'tools')
const team = join(root, 'available-stock.json')
const draft = join(root, 'plan.json')
const panel = file('./native/StockDesk.swift')
const app = await warehouse()
const flags = ['--allow-origin', app.origin, '--allow-native', panel]
const run = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(
        process.execPath,
        [file('../dist/cli.js'), ...args, '--tools', tools],
        { timeout: 120000 },
      )
    ).stdout,
  )
const client = new Client({ name: 'inventory-check', version: '1.0.0' })
try {
  const samples = JSON.parse(await readFile(file('./json/examples.json'), 'utf8'))
  for (const sample of samples.examples)
    sample.output = sample.output.map(({ label, stock }) => ({ label, inventory: stock }))
  const data = join(root, 'data.json')
  await writeFile(data, JSON.stringify(samples))
  const query = await run(
    'learn-json',
    app.url,
    '--name',
    'lookup_inventory',
    '--examples',
    data,
    '--confirm-read',
  )
  const native = await run(
    'learn-native',
    panel,
    '--examples',
    file('./native/stock.json'),
    '--name',
    'subtract_held',
    '--confirm-native',
  )
  const request = join(root, 'goal.json')
  await writeFile(
    request,
    JSON.stringify({ target: 'subtract_held', inputs: { aisle: 'string', held: 'string' } }),
  )
  const before = app.seen.length
  const proposal = await run('suggest', request, '--out', draft, ...flags)
  assert.deepEqual(
    proposal.plan.steps.map((s) => s.tool),
    ['lookup_inventory', 'subtract_held'],
  )
  const roles = await run('draft-team', draft, '--out', team, ...flags)
  const config = await run('config', '--team', team, ...flags)
  assert.equal(app.seen.length, before)
  await client.connect(new StdioClientTransport(config.mcpServers.any2mcp))
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    ['available_stock'],
  )
  const check = async (aisle, held) =>
    client.callTool({ name: 'available_stock', arguments: { aisle, held: String(held) } })
  for (let i = 0; i < 20; i++) {
    const aisle = 'Bin ' + (i + 1),
      held = i * 3 + 1
    const result = await check(aisle, held)
    assert.equal(result.isError, undefined)
    assert.deepEqual(result.structuredContent, {
      result: String(app.expected.get(aisle)[0].stock - held),
    })
  }
  for (const aisle of ['Empty', '北 & 南']) assert.equal((await check(aisle, 1)).isError, true)
  console.log(
    JSON.stringify(
      {
        trainingRequests: query.requests,
        appKitRoutesTested: native.candidates,
        plan: proposal.explanation,
        roles: roles.roles,
        exposed: 'available_stock',
        checked: 20,
        nonUniqueRejected: 2,
      },
      null,
      2,
    ),
  )
} finally {
  await client.close()
  app.close()
  await rm(root, { recursive: true, force: true })
}
