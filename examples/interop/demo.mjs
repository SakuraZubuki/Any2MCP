import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { JSONRPCServer } from 'json-rpc-2.0'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { compileWat } from '../wasm/demo.mjs'
import { call } from '../../dist/client.js'

const file = (path) => fileURLToPath(new URL(path, import.meta.url))
const method = 'lookupCapacity'
const row = (i) => ({ code: 'P-' + (301 + i), model: 'Panel ' + i, units: String(83 + i * 11) })
const items = Array.from({ length: 13 }, (_, i) => row(i))
const text = { type: 'string', minLength: 1, maxLength: 32 }
function document(mode) {
  return {
    openrpc: '1.4.0',
    info: { title: 'Local packing desk', version: mode === 'by-name' ? '1' : '2' },
    methods: [
      {
        name: method,
        paramStructure: mode,
        'x-any2mcp-read-only': true,
        params: [
          { name: 'code', required: true, schema: text },
          { name: 'depot', required: true, schema: { type: 'string', enum: ['north', 'south'] } },
        ],
        result: {
          name: 'item',
          schema: {
            type: 'object',
            required: ['model', 'units'],
            properties: { model: text, units: text },
            additionalProperties: false,
          },
        },
      },
    ],
  }
}
async function start() {
  let mode = 'by-name'
  const server = new JSONRPCServer({ errorListener: () => {} })
  server.addMethod(method, (params) => {
    if (Array.isArray(params) !== (mode === 'by-position'))
      throw new Error('Parameter format changed')
    const [code, depot] = Array.isArray(params) ? params : [params.code, params.depot]
    const item = items.find((i) => i.code === code)
    if (!item) throw new Error('No match')
    return { model: item.model, units: depot === 'north' ? item.units : '0' }
  })
  const service = createServer(async (req, res) => {
    try {
      if (req.url !== '/capacity' || req.method !== 'POST') return res.writeHead(404).end()
      const chunks = []
      for await (const chunk of req) {
        chunks.push(chunk)
        if (Buffer.concat(chunks).length > 16384) throw new Error()
      }
      const value = JSON.parse(Buffer.concat(chunks).toString())
      if (value.method !== method) throw new Error()
      const reply = await server.receive(value)
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply))
    } catch {
      res.writeHead(400).end()
    }
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  const origin = 'http://127.0.0.1:' + service.address().port
  return {
    origin,
    url: origin + '/capacity',
    upgrade: () => {
      mode = 'by-position'
    },
    close() {
      service.close()
      service.closeAllConnections()
    },
  }
}

export async function interop() {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-interop-'))
  const api = await start()
  const client = new Client({ name: 'capacity-acceptance', version: '1' })
  const cli = async (...argv) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [file('../../dist/cli.js'), ...argv], {
          cwd: dir,
          timeout: 120000,
        })
      ).stdout,
    )
  const load = async (path) => JSON.parse(await readFile(join(dir, path), 'utf8'))
  const files = ['capacity.json', 'product.json']
  async function publish(mode) {
    const rpc = {
      kind: 'rpc',
      name: method,
      operation: method,
      document: document(mode),
      url: api.url,
    }
    const tasks = [
      {
        name: 'promise_units',
        sources: [rpc, { kind: 'catalog', name: 'free_units' }],
        examples: [0, 1, 2].map((i) => ({
          input: { part: row(i).code, reserved: String(7 + i * 3) },
          output: { item: row(i).model, remaining: String(76 + i * 8) },
        })),
      },
      {
        name: 'reported_stock',
        sources: [rpc],
        examples: [0, 1, 2].map((i) => ({
          input: { part: row(i).code },
          output: { product: row(i).model, count: row(i).units },
        })),
      },
    ]
    for (const [i, task] of tasks.entries())
      await writeFile(join(dir, files[i]), JSON.stringify({ version: 1, ...task }))
  }
  try {
    const bytes = await compileWat(await readFile(file('../wasm/stock.wat'), 'utf8'))
    await writeFile(join(dir, 'component.wasm'), bytes)
    const module = await cli(
      'learn-wasm',
      'component.wasm',
      '--confirm-wasm',
      '--examples',
      file('../wasm/examples.json'),
      '--name',
      'free_units',
      '--tools',
      'sources',
    )
    const approved = [
      '--allow-origin',
      api.origin,
      '--allow-rpc',
      method,
      '--allow-wasm',
      'component.wasm',
      '--confirm-samples',
    ]
    await publish('by-name')
    const before = await cli(
      'generate',
      ...files,
      '--out',
      'original',
      '--tools',
      'sources',
      ...approved,
    )
    assert.equal(before.tasks[0].mode, 'team')
    assert.equal(before.tasks[1].mode, 'workflow')
    assert.deepEqual(
      before.tasks[0].plan.steps.map((s) => s.tool),
      [method, 'free_units'],
    )
    assert.deepEqual(before.tasks[0].plan.steps[0].args.depot, { constant: true })
    const originalGraph = await load('original/promise_units/promise_units.json')
    assert.deepEqual(originalGraph.workflow.steps[0].args.depot, { constant: 'north' })
    const grants = (await load('original/mcp.json')).mcpServers
    assert.ok(!grants.any2mcp_reported_stock.args.includes('--allow-wasm'))
    api.upgrade()
    const review = ['refresh', ...files, '--bundle', 'original', '--pin', before.pin, ...approved]
    await publish('by-position')
    await assert.rejects(cli(...review, '--out', 'candidate'), /REFRESH_INTERFACE_CHANGED/)
    const changed = await cli(...review, '--confirm-rpc-rebind', '--out', 'candidate')
    assert.equal(changed.status, 'refreshed')
    assert.equal(changed.maintenance.revisions.length, 1)
    assert.deepEqual(changed.maintenance.impact[0].interrupted, ['promise_units', 'reported_stock'])
    const [a, b] = ['original', 'candidate'].map((v) =>
      join(dir, v, 'promise_units/tools/free_units.json'),
    )
    assert.deepEqual(await readFile(a), await readFile(b))
    const unified = (await load('candidate/gateway.json')).mcpServers.any2mcp
    await client.connect(new StdioClientTransport({ ...unified, cwd: tmpdir() }))
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['promise_units', 'reported_stock'],
    )
    for (let i = 3; i < 13; i++) {
      const part = row(i).code
      const held = 5 + i
      const result = await call(client, 'promise_units', { part, reserved: String(held) })
      assert.deepEqual(result, { item: row(i).model, remaining: String(78 + 10 * i) })
    }
    assert.deepEqual(await call(client, 'reported_stock', { part: 'P-313' }), {
      product: 'Panel 12',
      count: '215',
    })
    await writeFile(join(dir, 'component.wasm'), Buffer.from([0, 1, 2]))
    const stale = await client.callTool({
      name: 'promise_units',
      arguments: { part: 'P-312', reserved: '2' },
    })
    assert.equal(stale.isError, true)
    assert.deepEqual(await call(client, 'reported_stock', { part: 'P-312' }), {
      product: 'Panel 11',
      count: '204',
    })
    return {
      operation: module.exportName,
      steps: before.tasks[0].plan.steps,
      affected: changed.maintenance.impact[0].interrupted,
      approvedParameterChange: true,
      verified: changed.tasks.map((t) => t.verification.passed),
      newOrders: 10,
      changedModuleRejected: true,
      unrelatedTaskHealthy: true,
    }
  } finally {
    await client.close()
    api.close()
    await rm(dir, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await interop(), null, 2))
