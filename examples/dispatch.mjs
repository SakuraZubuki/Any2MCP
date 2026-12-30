import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { foundry } from './site/app.mjs'

const base = await mkdtemp(join(tmpdir(), 'any2mcp-dispatch-'))
const app = await foundry()
const client = new Client({ name: 'dispatch-test', version: '1' })
const load = async (path) => JSON.parse(await readFile(join(base, path), 'utf8'))
const local = (path) => fileURLToPath(new URL(path, import.meta.url))
const run = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, [local('../dist/cli.js'), ...args], {
        cwd: base,
        timeout: 180000,
      })
    ).stdout,
  )
try {
  const orders = Array.from({ length: 13 }, (_, i) => ({
    id: 'ORD-' + (101 + i),
    lot: 'LOT-' + (830 - i),
    bay: 'B' + ((i % 4) + 1),
    pick: ['strap ' + (i + 1), 'bag ' + i, 'strap ' + (i + 1), 'lid ' + (i + 5)],
  }))
  app.pages['/shipments'] =
    '<!doctype html><meta charset="utf-8"><table><caption>Outbound</caption><tr><th>Order ID</th><th>Lot</th><th>Bay</th></tr>' +
    orders
      .map((o) => '<tr><td>' + o.id + '</td><td>' + o.lot + '</td><td>' + o.bay + '</td></tr>')
      .join('') +
    '</table>'
  const csv =
    'id,parts\n' + orders.map((o) => o.lot + ',"' + o.pick.join('\n') + '"').join('\n') + '\n'
  await writeFile(join(base, 'parts.csv'), csv)
  const tools = ['--tools', 'tools']
  const site = await run('learn-site', app.origin + '/shipments', '--confirm-read', ...tools)
  const data = await run('learn-dataset', 'parts.csv', '--name', 'parts', ...tools)
  const edit = await run(
    'learn-vim',
    '--name',
    'tidy',
    '--confirm-vim',
    '--examples',
    local('./vim/lines.json'),
    ...tools,
  )
  assert.ok(data.automatic)
  assert.equal(site.files.length, 1)
  // No list of tool names, target function, intermediate fields, step order or manual mappings.
  const task = {
    version: 1,
    name: 'packing_slip',
    sources: 'granted',
    examples: [
      {
        input: { reference: 'ORD-101' },
        output: { dock: 'B1', checklist: 'bag 0\nlid 5\nstrap 1' },
      },
      {
        input: { reference: 'ORD-102' },
        output: { dock: 'B2', checklist: 'bag 1\nlid 6\nstrap 2' },
      },
      {
        input: { reference: 'ORD-103' },
        output: { dock: 'B3', checklist: 'bag 2\nlid 7\nstrap 3' },
      },
    ],
  }
  await writeFile(join(base, 'task.json'), JSON.stringify(task))
  const flags = ['--allow-origin', app.origin, '--allow-dataset', 'parts.csv', '--allow-vim']
  const report = await run(
    'generate',
    'task.json',
    ...tools,
    ...flags,
    '--out',
    'bundle',
    '--discover',
    '--confirm-samples',
  )
  assert.equal(report.search.depth, 3)
  assert.equal(Object.keys(report.roles).length, 3)
  assert.deepEqual(
    report.plan.steps.map((s) => s.tool),
    [site.report.pages[0].tables[0].tool, 'parts', 'tidy'],
  )
  const config = (await load('bundle/mcp.json')).mcpServers.any2mcp
  await client.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    ['packing_slip'],
  )
  const request = (reference) => client.callTool({ name: 'packing_slip', arguments: { reference } })
  for (const order of orders.slice(3)) {
    const response = await request(order.id)
    assert.deepEqual(response.structuredContent, {
      dock: order.bay,
      checklist: [...new Set(order.pick)].sort().join('\n'),
    })
  }
  await writeFile(join(base, 'parts.csv'), csv.replace('strap 1', 'missing'))
  assert.equal((await request('ORD-101')).isError, true)
  console.log(
    JSON.stringify(
      {
        pageTables: site.report.summary.generated,
        csvRows: data.rows,
        vimCandidates: edit.candidates,
        exposed: report.name,
        plan: report.plan,
        roles: report.roles,
        search: report.search,
        verified: report.verification.passed,
        newInputs: 10,
        changedFileRejected: true,
      },
      null,
      2,
    ),
  )
} finally {
  await client.close()
  app.close()
  await rm(base, { recursive: true, force: true })
}
