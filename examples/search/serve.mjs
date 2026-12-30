import { once } from 'node:events'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const entries = [
  ['海岸拓印展', '南馆'],
  ['山谷风物展', '西馆'],
  ['冬夜星图', '北馆'],
  ['玻璃器物展', '东馆'],
]
const style = `
  body { font: 17px/1.65 system-ui,sans-serif; background:#f3efe6; color:#2d2936; margin:8vh auto; max-width:43rem; padding:0 6vw }
  header { font: bold .85rem monospace; text-transform:uppercase; letter-spacing:.12em; padding:1rem 0; border-top:5px solid #af3a26; color:#af3a26 }
  h1,caption { font: 500 2.3rem serif; text-align:left; margin:1.4rem 0 2.5rem }
  table { border-collapse:collapse; text-align:left; width:100%; margin-bottom:2rem }
  th,td { border-bottom:1px solid #c9bfb4; padding:1rem .6rem }
  th { background:#e7dfd3; font-size:.9rem }
  label { display:block; margin-bottom:.5rem }
  input,button { font:inherit; padding:.6rem 1rem; border:1px solid #af3a26 }
  input { width:70%; background:#fffdf8 }
  button { background:#af3a26; color:white; cursor:pointer }
  p,a { font-size:.9rem; color:#67534d }
`
const search = `
  <h1>展览检索</h1>
  <form aria-label="展览检索" method="get" action="/results">
    <label for="terms">展览名称</label>
    <input id="terms" name="q" type="search" required maxlength="60">
    <button type="submit">查询</button>
  </form>
  <p>输入展名中的任意文字，如“星图”或“展”。此处是本地演示，展览和馆区均为虚构。</p>
`
function results(term) {
  const rows = entries.filter(([title]) => title.includes(term))
  return `<table>
    <caption>展览列表</caption>
    <thead><tr><th>展览</th><th>馆区</th></tr></thead>
    <tbody>${rows.map(([title, hall]) => '<tr><td>' + title + '</td><td>' + hall + '</td></tr>').join('')}</tbody>
  </table>
  ${!rows.length ? '<p>没有找到符合条件的展览。</p>' : ''}
  <a href="/">返回检索</a>`
}

export async function exhibitions() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const term = url.searchParams.get('q')
    const body =
      url.pathname === '/' && !url.search
        ? search
        : url.pathname === '/results' && term && url.searchParams.size === 1
          ? results(term)
          : null
    if (!body || req.method !== 'GET') return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>纸上美术馆</title><style>${style}</style></head>
      <body><header>纸上美术馆 · Museum on Paper</header><main>${body}</main></body></html>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin } = await exhibitions()
  const tools = ' --tools .any2mcp/exhibitions-' + new URL(origin).port
  console.log('Open ' + origin + ' and run in a second terminal.\n')
  console.log(
    'node dist/cli.js learn-search ' +
      origin +
      ' --name search_art --examples examples/search/queries.json --form 展览检索' +
      tools,
  )
  console.log('node dist/cli.js inspect' + tools)
  console.log(
    'node dist/cli.js call search_art \'{"q":"星图"}\'' +
      tools +
      ' --allow-origin ' +
      origin +
      ' --only search_art',
  )
}
