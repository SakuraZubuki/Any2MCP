import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { learned, saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'
import { showHeadless } from '../../dist/show/index.js'
import { fixture } from './app.mjs'

// A repeatable stand-in for the human. All CSS selectors and test values stay
// here in the demo and never enter the CLI, recording schema or MCP interface.
export async function demonstrate(page) {
  for (const [i, [stock, held]] of [
    ['37', '9'],
    ['91', '16'],
    ['58', '7'],
  ].entries()) {
    await page.locator('[data-any2mcp-show="' + (i + 1) + '"]').waitFor()
    await page.getByLabel('库存数量').fill(stock)
    await page.getByLabel('已预留').fill(held)
    await page.getByRole('button', { name: '计算可用数量' }).click()
    await page.locator('output').last().click()
  }
}
export async function showDemo() {
  const app = await fixture()
  const tools = await mkdtemp(join(tmpdir(), 'any2mcp-show-'))
  try {
    const spec = await showHeadless(app.url, demonstrate)
    const name = 'available'
    await saveTool(tools, learned({ name, ...spec }))
    const result = await withClient(
      tools,
      { allowOrigin: [app.origin], allowWrite: [], only: [name] },
      (client) => call(client, name, { field1: '63', field2: '14' }),
    )
    assert.deepEqual(result, { result: '49 件' })
    assert.equal(app.requests.length, 5)
    assert.ok(
      app.requests.every(
        (r) => r.path === '/stock' && r.method === 'GET' && r.cookie === undefined,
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
  console.log(JSON.stringify(await showDemo(), null, 2))
