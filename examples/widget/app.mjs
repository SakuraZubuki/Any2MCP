import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

export async function fixtures() {
  const names = ['inventory', 'labels']
  const examples = {}
  const pages = {}
  for (const name of names) {
    examples[name] = JSON.parse(
      await readFile(new URL('./' + name + '.json', import.meta.url), 'utf8'),
    )
    pages['/' + name] = await readFile(new URL('./' + name + '.html', import.meta.url), 'utf8')
  }
  const requests = []
  const server = createServer((req, res) => {
    requests.push({ method: req.method, path: req.url, cookie: req.headers.cookie })
    if (req.method !== 'GET' || !Object.hasOwn(pages, req.url)) return res.writeHead(404).end()
    const page = pages[req.url]
    if (typeof page === 'function') return page(res)
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)
  })
  server.on('upgrade', (req, socket) => {
    requests.push({ method: 'WS', path: req.url })
    socket.destroy()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    examples,
    pages,
    requests,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin } = await fixtures()
  console.log('Open ' + origin + '/inventory or ' + origin + '/labels to try the calculators.')
  console.log(
    'node dist/cli.js learn-widget ' +
      origin +
      '/inventory --name balance --examples examples/widget/inventory.json --tools .any2mcp/widgets --confirm-widget',
  )
  console.log('node dist/cli.js list --tools .any2mcp/widgets --allow-origin ' + origin)
}
