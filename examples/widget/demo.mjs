import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { learned, saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'
import { discoverWidget } from '../../dist/widget/index.js'
import { fixtures } from './app.mjs'

const app = await fixtures()
const dir = await mkdtemp(join(tmpdir(), 'any2mcp-widget-'))
try {
  const tools = []
  for (const name of ['inventory', 'labels']) {
    const spec = await discoverWidget(app.origin + '/' + name, { examples: app.examples[name] })
    await saveTool(dir, learned({ name, ...spec }))
    const { route, candidates, training, heldOut } = spec.contract
    tools.push({ name, route, candidates, training, heldOut })
  }
  const results = await withClient(
    dir,
    { allowOrigin: [app.origin], allowWrite: [] },
    async (client) => ({
      inventory: await call(client, 'inventory', { stock: '63', held: '14' }),
      labels: await call(client, 'labels', { prefix: 'blue', batch: '12', size: 'M' }),
    }),
  )
  assert.deepEqual(results, { inventory: { result: '49 units' }, labels: { result: 'BLUE-012/M' } })
  assert.equal(app.requests.length, 4)
  assert.ok(app.requests.every((r) => r.method === 'GET' && r.cookie === undefined))
  console.log(JSON.stringify({ tools, results, documentReads: app.requests.length }, null, 2))
} finally {
  app.close()
  await rm(dir, { recursive: true, force: true })
}
