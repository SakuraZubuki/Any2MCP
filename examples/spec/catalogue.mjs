// A Node-only equivalent of app.py for running the example without a Python install.
import { once } from 'node:events'
import { createServer } from 'node:http'

export async function catalogue() {
  const requests = []
  const state = { reply: undefined }
  const server = createServer((req, res) => {
    requests.push({ url: req.url, method: req.method })
    if (state.reply) return state.reply(req, res)
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method !== 'GET') return res.writeHead(405).end()
    const match = /^\/exhibits\/([123])$/.exec(url.pathname)
    const language = url.searchParams.get('language')
    let data
    if (match && ['en', 'zh'].includes(language)) {
      const number = Number(match[1])
      const names = [
        ['River light', '江上微光'],
        ['Cloud study', '云间习作'],
        ['Summer', '盛夏'],
      ]
      data = {
        title: names[number - 1][language === 'zh' ? 1 : 0],
        gallery: { name: language === 'zh' ? '东馆' : 'East', level: number },
        on_view: number !== 3,
      }
    } else if (url.pathname === '/labels' && url.searchParams.has('term'))
      data = { name: url.searchParams.get('term'), level: 2 }
    else return res.writeHead(404).end()
    res
      .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      .end(JSON.stringify(data))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    requests,
    state,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
