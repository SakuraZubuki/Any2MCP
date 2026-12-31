import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

export async function fixture(port = 0) {
  const page = { html: await readFile(new URL('./catalog.html', import.meta.url), 'utf8') }
  const requests = []
  const server = createServer((req, res) => {
    if (requests.length < 1024)
      requests.push({
        method: req.method,
        path: req.url === '/catalog' ? req.url : 'other',
        cookie: req.headers.cookie === undefined ? undefined : true,
      })
    if (req.method !== 'GET' || req.url !== '/catalog') return res.writeHead(404).end()
    if (page.redirect) return res.writeHead(302, { location: '/ignored' }).end()
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page.html)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    url: origin + '/catalog',
    requests,
    page,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin, url } = await fixture()
  console.log(
    'node dist/cli.js learn-table ' +
      url +
      ' --name quote --examples examples/table-examples/samples.json --tools .any2mcp/quotes',
  )
  for (const key of ['D40', 'E50'])
    console.log(
      `node dist/cli.js call quote '${JSON.stringify({ key })}' --tools .any2mcp/quotes --only quote --allow-origin ${origin}`,
    )
}
