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
import { fixtures } from './widget/app.mjs'

const file = (s) => fileURLToPath(new URL(s, import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'any2mcp-generated-'))
const data = await warehouse(),
  page = await fixtures()
const client = new Client({ name: 'check-bundle', version: '1.0.0' })
try {
  const samples = JSON.parse(await readFile(file('./json/examples.json'), 'utf8'))
  for (const example of samples.examples)
    example.output = example.output.map(({ label, stock }) => ({ label, quantity: stock }))
  // No target method, DOM selectors, parameter correspondence or graph.
  const task = {
    version: 1,
    name: 'remaining',
    sources: [
      {
        kind: 'widget',
        name: 'desk',
        url: page.origin + '/inventory',
        examples: page.examples.inventory,
      },
      { kind: 'json', name: 'lookup', url: data.url, examples: samples },
    ],
    examples: [
      {
        input: { shelf: 'Bin 1', reserved: '9' },
        output: { item: 'Model 0', balance: '97 units' },
      },
      {
        input: { shelf: 'Bin 2', reserved: '20' },
        output: { item: 'Model 1', balance: '103 units' },
      },
      {
        input: { shelf: 'Bin 3', reserved: '7' },
        output: { item: 'Model 2', balance: '133 units' },
      },
    ],
  }
  await writeFile(join(dir, 'task.json'), JSON.stringify(task))
  const run = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [file('../dist/cli.js'), ...args], {
          cwd: dir,
          timeout: 180000,
        })
      ).stdout,
    )
  const grants = ['--allow-origin', page.origin, '--allow-origin', data.origin]
  const report = await run(
    'generate',
    'task.json',
    '--out',
    'bundle',
    '--confirm-read',
    '--confirm-widget',
    '--confirm-samples',
    ...grants,
  )
  assert.equal(report.verification.passed, 3)
  assert.deepEqual(
    report.plan.steps.map((s) => s.tool),
    ['lookup', 'desk'],
  )
  assert.deepEqual(report.plan.steps[1].args, { stock: 'lookup.quantity', held: 'input.reserved' })
  assert.deepEqual(report.plan.outputs, { item: 'lookup.label', balance: 'desk.result' })
  assert.equal(report.mode, 'team')
  const config = JSON.parse(await readFile(join(dir, 'bundle', 'mcp.json'), 'utf8')).mcpServers
    .any2mcp
  await client.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    ['remaining'],
  )
  for (let i = 3; i < 13; i++) {
    const shelf = 'Bin ' + (i + 1),
      reserved = 2 * i + 5
    const result = await client.callTool({
      name: 'remaining',
      arguments: { shelf, reserved: String(reserved) },
    })
    assert.deepEqual(result.structuredContent, {
      item: 'Model ' + i,
      balance: 106 + 17 * i - reserved + ' units',
    })
  }
  const before = data.seen.length
  const verified = await run(
    'verify',
    'task.json',
    '--project',
    '--team',
    'bundle/remaining.json',
    '--tools',
    'bundle/tools',
    '--pin',
    report.pin,
    ...grants,
  )
  assert.equal(verified.summary.passed, 3)
  assert.ok(data.seen.length > before)
  page.pages['/inventory'] += '<!-- changed -->'
  const drift = await client.callTool({
    name: 'remaining',
    arguments: { shelf: 'Bin 1', reserved: '9' },
  })
  assert.equal(drift.isError, true)
  console.log(
    JSON.stringify(
      {
        report,
        newInputs: 10,
        verifiedAgain: verified.summary.passed,
        changedDocumentRejected: true,
      },
      null,
      2,
    ),
  )
} finally {
  await client.close()
  data.close()
  page.close()
  await rm(dir, { recursive: true, force: true })
}
