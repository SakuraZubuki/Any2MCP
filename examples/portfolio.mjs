import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, readFile, writeFile, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { warehouse } from './json/warehouse.mjs'

const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-portfolio-')))
const api = await warehouse()
const read = async (...p) => JSON.parse(await readFile(join(root, ...p), 'utf8'))
const cli = async (...args) =>
  (
    await promisify(execFile)(
      process.execPath,
      [fileURLToPath(new URL('../dist/cli.js', import.meta.url)), ...args],
      { cwd: root, timeout: 150000 },
    )
  ).stdout.trim()
const json = async (...args) => JSON.parse(await cli(...args))
const stock = (i) => String(106 + 17 * i)
const item = (i) => 'Model ' + i
const carrier = (i, update) => (update && i >= 3 ? '北港' : '南港') + '-' + (20 + i)
const shelf = (i) => 'Bin ' + (i + 1)
const fixtures = [0, 1, 2]
const snapshot = async (file, changed) => {
  const data =
    'id,carrier\n' +
    Array.from({ length: 20 }, (_, i) => item(i) + ',' + carrier(i, changed) + '\n').join('')
  await writeFile(join(root, file), data)
  return createHash('sha256').update(data).digest('hex')
}
async function exercise(folder, changed) {
  const { mcpServers } = await read(folder, 'mcp.json')
  const tools = Object.keys(mcpServers)
  assert.equal(tools.length, 3)
  let count = 0
  for (const [key, config] of Object.entries(mcpServers)) {
    const name = key.slice('any2mcp_'.length)
    assert.equal(config.args.includes('--allow-origin'), name !== 'find_carrier')
    assert.equal(config.args.includes('--allow-dataset'), name !== 'get_stock')
    if (name !== 'get_stock') {
      assert.ok(config.args.includes(join(root, changed ? 'after.csv' : 'before.csv')))
      assert.ok(!config.args.includes(join(root, changed ? 'before.csv' : 'after.csv')))
    }
    const client = new Client({ name: 'portfolio-review', version: '1' })
    try {
      await client.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        [name],
      )
      for (let i = 3; i < 13; i++) {
        const input = name === 'find_carrier' ? { product: item(i) } : { slot: shelf(i) }
        const expected =
          name === 'get_stock'
            ? { count: stock(i) }
            : name === 'find_carrier'
              ? { route: carrier(i, changed) }
              : { route: carrier(i, changed), count: stock(i) }
        const reply = await client.callTool({ name, arguments: input })
        assert.deepEqual(reply.structuredContent, expected)
        count++
      }
    } finally {
      await client.close()
    }
  }
  return count
}
try {
  const before = await snapshot('before.csv', false),
    after = await snapshot('after.csv', true)
  await json('learn-dataset', 'before.csv', '--name', 'routes', '--tools', 'tools')
  const lookup = {
    kind: 'json',
    name: 'lookup',
    url: api.url,
    examples: JSON.parse(await readFile(new URL('./json/examples.json', import.meta.url), 'utf8')),
  }
  const routes = { kind: 'catalog', name: 'routes' }
  const jobs = [
    {
      name: 'get_stock',
      sources: [lookup],
      examples: fixtures.map((i) => ({ input: { slot: shelf(i) }, output: { count: stock(i) } })),
    },
    {
      name: 'dispatch_bin',
      sources: [lookup, routes],
      examples: fixtures.map((i) => ({
        input: { slot: shelf(i) },
        output: { route: carrier(i, false), count: stock(i) },
      })),
    },
    {
      name: 'find_carrier',
      sources: [routes],
      examples: fixtures.map((i) => ({
        input: { product: item(i) },
        output: { route: carrier(i, false) },
      })),
    },
  ]
  const projects = []
  for (const job of jobs) {
    const file = job.name + '.json'
    projects.push(file)
    await writeFile(join(root, file), JSON.stringify({ version: 1, ...job }))
  }
  const grants = [
    '--confirm-samples',
    '--allow-origin',
    api.origin,
    '--allow-dataset',
    'before.csv',
  ]
  const original = await json(
    'generate',
    ...projects,
    '--out',
    'original',
    '--tools',
    'tools',
    '--confirm-read',
    ...grants,
  )
  const reconstruct = await cli(
    'batch-pin',
    ...original.tasks.map((t) => t.name + '=' + t.pin).reverse(),
  )
  assert.equal(reconstruct, original.pin)
  assert.equal(original.tasks[1].mode, 'team')
  assert.deepEqual(
    original.dependencies.map((d) => d.tasks.length),
    [2, 2],
  )
  const request = (bundle, pin, ...options) => [
    'refresh',
    ...projects,
    '--bundle',
    bundle,
    '--pin',
    pin,
    ...grants,
    ...options,
  ]
  for (const p of api.products) {
    p.availability = { onHand: p.inventory.units }
    delete p.inventory
  }
  const upgraded = await json(
    ...request('original', original.pin, '--confirm-read', '--out', 'upgraded'),
  )
  assert.equal(upgraded.status, 'refreshed')
  assert.equal(upgraded.maintenance.revisions.length, 1)
  assert.equal(upgraded.tasks[2].pin, original.tasks[2].pin)
  assert.notEqual(upgraded.tasks[0].pin, original.tasks[0].pin)
  assert.notEqual(upgraded.tasks[1].pin, original.tasks[1].pin)
  assert.deepEqual(upgraded.maintenance.impact[0].interrupted, ['get_stock', 'dispatch_bin'])
  const updated = await json(
    ...request(
      'upgraded',
      upgraded.pin,
      '--allow-dataset',
      'after.csv',
      '--replace-dataset',
      before + '=' + after,
      '--out',
      'updated',
    ),
  )
  assert.equal(updated.status, 'refreshed')
  assert.equal(updated.tasks[0].pin, upgraded.tasks[0].pin)
  assert.notEqual(updated.tasks[1].pin, upgraded.tasks[1].pin)
  assert.notEqual(updated.tasks[2].pin, upgraded.tasks[2].pin)
  assert.deepEqual(updated.maintenance.impact[0].consumers, [
    { name: 'dispatch_bin', outputs: ['route'] },
    { name: 'find_carrier', outputs: ['route'] },
  ])
  const changed = await exercise('updated', true)
  for (const p of api.products) {
    p.inventory = { units: p.availability.onHand }
    delete p.availability
  }
  const restored = await json(
    ...request('original', original.pin, '--restore', '--out', 'restored'),
  )
  assert.equal(restored.status, 'restored')
  assert.equal(restored.pin, original.pin)
  const recovered = await exercise('restored', false)
  console.log(
    JSON.stringify(
      {
        shared: original.dependencies,
        upgrade: upgraded.maintenance.impact,
        snapshot: updated.maintenance.impact,
        changed,
        recovered,
        originalPinRestored: true,
      },
      null,
      2,
    ),
  )
} finally {
  api.close()
  await rm(root, { recursive: true, force: true })
}
