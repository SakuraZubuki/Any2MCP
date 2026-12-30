import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFile, writeFile, copyFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const local = (path) => fileURLToPath(new URL(path, import.meta.url))
export function commands(root, installed = false) {
  const cli = installed ? resolve('node_modules/any2mcp/dist/cli.js') : local('../../dist/cli.js')
  const text = async (...args) =>
    (
      await promisify(execFile)(process.execPath, [cli, ...args], {
        cwd: root,
        timeout: 300000,
        maxBuffer: 8388608,
      })
    ).stdout
  const run = async (...args) => JSON.parse(await text(...args))
  const read = async (name) => JSON.parse(await readFile(join(root, name), 'utf8'))
  const save = async (name, data) =>
    writeFile(join(root, name), JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  return { run, read, save, text }
}
export async function verifyPlugin(root, run) {
  await copyFile(local('../peer/service.mjs'), join(root, 'delivery.mjs'))
  for (const [op, name, example] of [
    ['deliveryZone', 'delivery_zone', 'zones'],
    ['estimateFreight', 'freight_cost', 'freight'],
  ]) {
    const report = await run(
      'learn-peer',
      'delivery.mjs',
      '--operation',
      op,
      '--name',
      name,
      '--examples',
      local('../peer/' + example + '.json'),
      '--confirm-peer',
      '--tools',
      'tools',
    )
    assert.equal(report.heldOut, 1)
  }
  return [
    '--allow-peer',
    'delivery.mjs',
    '--allow-peer-tool',
    'delivery_zone',
    '--allow-peer-tool',
    'freight_cost',
  ]
}
export async function using(config, action) {
  const c = new Client({ name: 'parcel-consumer', version: '1' })
  try {
    await c.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
    const request = async (name, args) =>
      c.callTool({ name, arguments: args }, undefined, { timeout: 360000 })
    const call = async (name, args) => {
      const r = await request(name, args)
      assert.ok(!r.isError, r.content[0]?.text)
      return r.structuredContent
    }
    return await action({ call, request, client: c })
  } finally {
    await c.close()
  }
}

// Pair two different routes whose training prices coincide. A held-out row separates them.
export const records = [
  ['BOX-101', 'H-10', '820', 'H-30', '430'],
  ['BOX-102', 'H-20', '2035', 'H-40', '1400'],
  ['BOX-103', 'H-40', '1850', 'H-10', '410'],
  ...Array.from({ length: 12 }, (_, i) => [
    'BOX-' + (104 + i),
    'H-' + 10 * (1 + (i % 4)),
    String([1, 499, 500, 501, 999, 1000, 1001, 1122, 1750, 2345, 725, 2600][i]),
    'H-' + 10 * (1 + ((i + 1) % 4)),
    String(150 + i * 35),
  ]),
]
const rates = { 'H-10': 120, 'H-20': 180, 'H-30': 240, 'H-40': 300 }
export const zones = { 'H-10': 'East', 'H-20': 'West', 'H-30': 'North', 'H-40': 'South' }
export const quote = ([parcel, hall, grams]) => ({
  input: { parcel },
  output: { fee: String(Math.ceil(Number(grams) / 500) * rates[hall]) },
})
export const lesson = {
  name: 'shipping_fee',
  maxSteps: 3,
  maxCalls: 512,
  examples: records
    .slice(0, 3)
    .map((r, i) => ({ ...quote(r), ...(i < 2 ? { via: [r[1], zones[r[1]]] } : {}) })),
}
export async function consume(cfg) {
  const service = cfg.mcpServers.any2mcp
  assert.deepEqual(
    service.args.filter(
      (v) =>
        v.startsWith('--allow-') &&
        !['--allow-origin', '--allow-dataset', '--allow-peer', '--allow-peer-tool'].includes(v),
    ),
    [],
  )
  return using(service, async ({ client, call, request }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [lesson.name],
    )
    const out = []
    for (const r of records.slice(3)) {
      const { input, output } = quote(r)
      const actual = await call(lesson.name, input)
      assert.deepEqual(actual, output)
      out.push({ input, output: actual })
    }
    assert.equal((await request('delivery_zone', { hall: 'H-20' })).isError, true)
    assert.equal((await request('a2m_learn', lesson)).isError, true)
    return out
  })
}
