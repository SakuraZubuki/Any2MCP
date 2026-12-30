import { createServer } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

const depot = `<!doctype html>
<meta charset="utf-8">
<title>Foundry desk</title>
<style>
 body{max-width:44rem;margin:3rem auto;font:17px/1.5 system-ui;background:#fcfaf4;color:#263935}
 table{border-collapse:collapse;width:100%;text-align:left;margin-bottom:2rem}
 caption{font:1.5rem Georgia;text-align:left}
 td,th{padding:.5rem;border-bottom:1px solid #ddd}
 .archived{display:none}
</style>
<h1>Foundry desk</h1>
<table>
  <caption>Parts</caption>
  <thead><tr><th scope="col">SKU</th><th scope="col">Item</th><th scope="col">Available</th></tr></thead>
  <tbody>
    <tr><td><code>CL-02</code></td><td>Blue clay</td><td>21</td></tr>
    <tr><td><code>GL-49</code></td><td>Glaze</td><td>15</td></tr>
    <tr class="archived"><td>CL-02</td><td>Archived private record</td><td>18</td></tr>
  </tbody>
</table>
<table>
  <caption>Docks</caption>
  <tr><th>Dock code</th><th>Zone</th><th>Opens</th></tr>
  <tr><td>D-3</td><td>East</td><td><time>08:00</time></td></tr>
  <tr><td>D-4</td><td>East</td><td><time>09:30</time></td></tr>
</table>
<a href="/partners">Partner directory</a>
<form action="/search" method="get"><label>Part <input type="search" name="part"></label><button>Search</button></form>
<form action="/update" method="post"><button>Update</button></form>
<button type="button">Estimate</button>
<script>fetch('/script-ran')</script>`
const partners = `<!doctype html>
<meta charset="utf-8">
<h1>Partner directory</h1>
<table>
  <tr><th>Name</th><th>Region</th></tr>
  <tr><td>Monarch</td><td>South</td></tr>
  <tr><td>Finch</td><td>South</td></tr>
  <tr><td>Wren</td><td>North</td></tr>
</table>`
const ambiguous = `<!doctype html>
<table>
  <caption>Crosswalk</caption>
  <tr><th>Part ID</th><th>SKU</th></tr>
  <tr><td>ID-100</td><td>CL-02</td></tr>
  <tr><td>ID-101</td><td>GL-49</td></tr>
</table>`

export async function foundry() {
  const pages = { '/': depot, '/partners': partners, '/crosswalk': ambiguous }
  const requests = []
  const server = createServer((req, res) => {
    requests.push({ method: req.method, path: req.url, cookie: req.headers.cookie })
    if (req.method !== 'GET' || !Object.hasOwn(pages, req.url)) return res.writeHead(404).end()
    const body = pages[req.url]
    if (typeof body === 'function') return body(res)
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    pages,
    requests,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin } = await foundry()
  console.log('Open ' + origin + ' to inspect the tables.')
  console.log(
    'node dist/cli.js learn-site ' +
      origin +
      ' ' +
      origin +
      '/partners ' +
      origin +
      '/crosswalk --prefix depot --confirm-read --tools .any2mcp/foundry',
  )
  console.log('node dist/cli.js list --allow-origin ' + origin + ' --tools .any2mcp/foundry')
}
