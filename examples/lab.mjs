import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

async function start(handle) {
  const server = createServer(async (req, res) => {
    const reply = (status, data) => {
      const html = typeof data === 'string'
      res.writeHead(status, {
        'content-type': html ? 'text/html; charset=utf-8' : 'application/json',
        'cache-control': 'no-store',
      })
      res.end(html ? data : JSON.stringify(data))
    }
    try {
      await handle(req, reply)
    } catch {
      reply(400, { error: 'Bad request' })
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
export async function lab() {
  const html = await readFile(new URL('./notebook.html', import.meta.url), 'utf8')
  const notes = []
  const state = { html, malformed: false, reads: 0 }
  const titles = await start((req, reply) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    if (req.method !== 'GET' || u.pathname !== '/title') return reply(404, {})
    state.reads++
    const topic = u.searchParams.get('topic')
    if (!topic || topic.length > 64) return reply(400, {})
    reply(200, state.malformed ? { title: 12 } : { title: 'Reading · ' + topic })
  })
  const notebook = await start(async (req, reply) => {
    if (req.method === 'GET' && req.url === '/') return reply(200, state.html)
    if (req.method === 'GET' && req.url === '/notes') return reply(200, notes)
    if (req.method !== 'POST' || req.url !== '/notes') return reply(404, {})
    if (
      req.headers.origin !== notebook.origin ||
      req.headers['content-type'] !== 'application/json'
    )
      return reply(403, {})
    let data = ''
    for await (const part of req) {
      data += part
      if (data.length > 8192) return reply(413, {})
    }
    const { title } = JSON.parse(data)
    if (typeof title !== 'string' || !title.trim() || title.length > 100) return reply(400, {})
    const id = randomUUID()
    notes.push({ id, title })
    reply(201, { id })
  })
  return {
    state,
    titles: titles.origin,
    notebook: notebook.origin,
    read: async () => (await fetch(notebook.origin + '/notes')).json(),
    close() {
      titles.close()
      notebook.close()
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apps = await lab()
  const flags =
    '--allow-origin ' +
    apps.titles +
    ' --allow-origin ' +
    apps.notebook +
    ' --allow-write save_note'
  const dir = '.any2mcp/lab-' + apps.notebook.split(':').at(-1)
  console.log(
    'Test notebook',
    apps.notebook,
    '\nKeep this process open. Run in a second terminal from the repository root.\n',
  )
  console.log(
    'node dist/cli.js import examples/titles.openapi.json --origin ' +
      apps.titles +
      ' --tools ' +
      dir,
  )
  console.log('node dist/cli.js teach ' + apps.notebook + ' --confirm-write --tools ' + dir)
  console.log('node dist/cli.js inspect --tools ' + dir)
  console.log(
    'node dist/cli.js pipe make_title.title save_note.title \'{"topic":"MCP"}\' --tools ' +
      dir +
      ' ' +
      flags,
  )
  console.log('node dist/cli.js config --tools ' + dir + ' ' + flags)
  console.log('node dist/cli.js serve --tools ' + dir + ' ' + flags)
}
