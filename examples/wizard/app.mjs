import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

export async function fixture(port = 0) {
  const page = { html: await readFile(new URL('./print.html', import.meta.url), 'utf8') }
  const audit = { reads: 0, unexpected: 0 }
  const server = createServer((req, res) => {
    if (
      req.url !== '/print' ||
      req.method !== 'GET' ||
      req.headers.cookie ||
      req.headers.authorization
    ) {
      audit.unexpected++
      return res.writeHead(404).end()
    }
    audit.reads++
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page.html)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    url: origin + '/print',
    page,
    audit,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? 0)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('INVALID_PORT')
  const app = await fixture(port)
  console.log(app.url)
}
