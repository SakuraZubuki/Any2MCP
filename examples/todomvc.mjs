// Opt-in external benchmark. Only serve pinned, unmodified project files on loopback.
// Third-party source stays in the ignored cache and is never shipped with Any2MCP.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { launch } from '../dist/browser.js'
import { teachFlow } from '../dist/flow.js'
import { saveTool } from '../dist/capability.js'
import { withClient, call } from '../dist/client.js'

import { todoFiles } from './live/todo.mjs'
const files = await todoFiles(join('.any2mcp', 'todomvc'), true)
const server = createServer((req, res) => {
  const path = req.url === '/' ? '/index.html' : req.url
  if (!files.has(path) || req.method !== 'GET') {
    res.writeHead(404)
    res.end()
    return
  }
  res.setHeader(
    'Content-Type',
    path.endsWith('.js')
      ? 'application/javascript'
      : path.endsWith('.css')
        ? 'text/css'
        : 'text/html',
  )
  res.end(files.get(path))
})
const dir = await mkdtemp(join(tmpdir(), 'any2mcp-todomvc-'))
server.listen(0, '127.0.0.1')
try {
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const browser = await launch()
  try {
    const tool = await teachFlow(
      browser,
      { url, name: 'add_todo', examples: 2, reload: true },
      async (page, i) => {
        const input = page.getByRole('textbox')
        const todo = 'Demo item ' + i
        await input.fill(todo)
        await input.press('Enter')
        await page.getByText(todo, { exact: true }).click({ modifiers: ['Shift'] })
      },
    )
    assert.equal(tool.contract.inputs.length, 1)
    assert.equal(tool.contract.steps.at(-1).action, 'enter')
    assert.ok(!JSON.stringify(tool).includes('Demo item'))
    await saveTool(dir, tool)
    console.log('Two examples aligned.', JSON.stringify(tool.contract))
  } finally {
    await browser.close()
  }
  await withClient(dir, { allowOrigin: [url], allowWrite: ['add_todo'] }, async (c) => {
    const { tools } = await c.listTools()
    const [key] = tools[0].inputSchema.required
    for (let i = 0; i < 10; i++) {
      const text = '待办 #' + i + ' / Learn & verify'
      assert.deepEqual(await call(c, 'add_todo', { [key]: text }), { confirmed: text })
    }
    console.log(
      'PASS • 10/10 new TodoMVC values confirmed after full page reload in fresh contexts.',
    )
  })
} finally {
  server.close()
  server.closeAllConnections()
  await rm(dir, { recursive: true, force: true })
}
