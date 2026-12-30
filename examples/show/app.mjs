import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

export async function fixture() {
  const page = { html: await readFile(new URL('./stock.html', import.meta.url), 'utf8') }
  const requests = []
  const server = createServer((req, res) => {
    requests.push({ method: req.method, path: req.url, cookie: req.headers.cookie })
    if (req.url !== '/stock' || req.method !== 'GET') return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page.html)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    url: origin + '/stock',
    page,
    requests,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url, origin } = await fixture()
  console.log(
    'node dist/cli.js show-widget ' +
      url +
      ' --name available --confirm-widget --tools .any2mcp/show',
  )
  console.log(
    'node dist/cli.js call available \'{"field1":"63","field2":"14"}\' --allow-origin ' +
      origin +
      ' --only available --tools .any2mcp/show',
  )
}
