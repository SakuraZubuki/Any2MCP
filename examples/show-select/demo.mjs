import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { learned, saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'
import { showHeadless } from '../../dist/show/index.js'
import { fixture, demonstrate } from './app.mjs'

export async function shippingDemo() {
  const app = await fixture(0, true)
  const tools = await mkdtemp(join(tmpdir(), 'any2mcp-shipping-'))
  try {
    const spec = await showHeadless(app.url, demonstrate)
    const name = 'shipping'
    await saveTool(tools, learned({ name, ...spec }))
    const result = await withClient(
      tools,
      { allowOrigin: [app.origin], allowWrite: [], only: [name] },
      (client) => call(client, name, { field1: '1501', field2: 'South' }),
    )
    assert.deepEqual(result, { result: '1200' })
    assert.equal(app.requests.length, 5)
    assert.ok(
      app.requests.every(
        (r) => r.path === '/shipping' && r.method === 'GET' && r.cookie === undefined,
      ),
    )
    const { route, training, heldOut } = spec.contract
    return { name, route, training, heldOut, result, documentReads: app.requests.length }
  } finally {
    app.close()
    await rm(tools, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await shippingDemo(), null, 2))
