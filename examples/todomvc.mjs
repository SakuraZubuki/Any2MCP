// Opt-in external benchmark. Only serve pinned, unmodified project files on loopback.
// Third-party source stays in the ignored cache and is never shipped with Any2MCP.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { launch } from '../dist/browser.js'
import { teachFlow } from '../dist/flow.js'
import { saveTool } from '../dist/capability.js'
import { withClient, call } from '../dist/client.js'

const pinned = {
  'index.html': 'd84724f9a3b5de3a6cf87b79d3efda1156663e964bba4e43f18b3755fee2ff36',
  'index.css': 'd7ebcb5a6adfe097c9c355e9a2548eacf000e3c70b061346b5550617dfacc3fe',
  'base.css': '5c67ddc771b558bc07b58695c9c4b7f663d2ba813edb4810341799c47ba0822d',
  'js/director.js': '14865b5da5286e38fee44584f0eaa228f16e66d34829e1d53ab593c61fe98cac',
  'js/bundle.js': '0e639b342c23262b71c7f41d353aa7d16a69ea0563ceeda1ab7f04beb870b07b',
}
const files = new Map()
for (const [name, hash] of Object.entries(pinned)) {
  const path = join('.any2mcp', 'todomvc', name)
  let data = await readFile(path).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  const missing = !data
  if (!data) {
    const url = 'https://demo.playwright.dev/todomvc/' + (name === 'index.html' ? '' : name)
    const r = await promisify(execFile)('curl', ['-q', '-fsS', '--max-time', '45', url], {
      encoding: 'buffer',
      maxBuffer: 2048000,
    })
    data = r.stdout
  }
  if (createHash('sha256').update(data).digest('hex') !== hash)
    throw new Error('Changed upstream file: ' + name + '. Review before updating pins.')
  if (missing) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data, { flag: 'wx' })
  }
  files.set('/' + name, data)
}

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
