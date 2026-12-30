import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { warehouse } from './json/warehouse.mjs'
import { fixtures } from './widget/app.mjs'

const dir = await mkdtemp(join(tmpdir(), 'any2mcp-upgrade-'))
const api = await warehouse(),
  ui = await fixtures()
const client = new Client({ name: 'upgrade-check', version: '1' })
const read = async (file) => JSON.parse(await readFile(file, 'utf8'))
try {
  const source = await read(new URL('./json/examples.json', import.meta.url))
  const task = {
    version: 1,
    name: 'remaining',
    sources: [
      { kind: 'json', name: 'lookup', url: api.url, examples: source, from: ['input.slot'] },
      {
        kind: 'widget',
        name: 'desk',
        url: ui.origin + '/inventory',
        examples: ui.examples.inventory,
        from: ['input.reserved', 'lookup.stock'],
      },
    ],
    examples: [1, 2, 3].map((slot, i) => ({
      input: { slot: 'Bin ' + slot, reserved: String(5 + i) },
      output: { item: 'Model ' + i, balance: 101 + 16 * i + ' units' },
    })),
  }
  await writeFile(join(dir, 'task.json'), JSON.stringify(task))
  const grants = ['--allow-origin', api.origin, '--allow-origin', ui.origin, '--confirm-samples']
  const cli = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [fileURLToPath(new URL('../dist/cli.js', import.meta.url)), ...args, ...grants],
          { cwd: dir, timeout: 150000 },
        )
      ).stdout,
    )
  const confirm = ['--confirm-read', '--confirm-widget']
  const original = await cli('generate', 'task.json', '--out', 'first', ...confirm)
  const graph = await read(join(dir, 'first/remaining.json'))
  const before = await read(join(dir, 'first/tools/desk.json'))
  // A new API nests the quantity differently. The same local calculator
  // has swapped button positions while preserving both business operations.
  for (const item of api.products) {
    item.availability = { onHand: item.inventory.units }
    delete item.inventory
  }
  ui.pages['/inventory'] = ui.pages['/inventory']
    .replace(
      '<button>Add delivery</button>\n    <button>Check balance</button>',
      '<button>Check balance</button>\n    <button>Add delivery</button>',
    )
    .replace('[add, subtract]', '[subtract, add]')
  const revised = await cli(
    'refresh',
    'task.json',
    '--bundle',
    'first',
    '--pin',
    original.pin,
    '--out',
    'candidate',
    ...confirm,
  )
  assert.equal(revised.status, 'refreshed')
  assert.deepEqual(
    revised.maintenance.rounds.map((r) => r.relearned),
    [['lookup'], ['desk']],
  )
  assert.notEqual(revised.pin, original.pin)
  assert.deepEqual(await read(join(dir, 'candidate/remaining.json')), graph)
  assert.deepEqual(await read(join(dir, 'first/tools/desk.json')), before)
  const after = await read(join(dir, 'candidate/tools/desk.json'))
  assert.notEqual(before.contract.route.button, after.contract.route.button)
  const config = await read(join(dir, 'candidate/mcp.json'))
  await client.connect(new StdioClientTransport(config.mcpServers.any2mcp))
  for (let i = 3; i < 13; i++) {
    const result = await client.callTool({
      name: 'remaining',
      arguments: { slot: 'Bin ' + (i + 1), reserved: String(i) },
    })
    assert.deepEqual(result.structuredContent, {
      item: 'Model ' + i,
      balance: 106 + i * 16 + ' units',
    })
  }
  console.log(
    JSON.stringify(
      {
        firstInterruption: revised.maintenance.diagnosis.interrupted,
        rounds: revised.maintenance.rounds,
        changes: revised.maintenance.changes,
        verified: revised.verification.passed,
        newInputs: 10,
        graphPreserved: true,
        originalPreserved: true,
      },
      null,
      2,
    ),
  )
} finally {
  await client.close()
  ui.close()
  api.close()
  await rm(dir, { recursive: true, force: true })
}
