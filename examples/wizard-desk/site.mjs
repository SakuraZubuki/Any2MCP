import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { Command } from 'commander'

export async function startSite(port = 0, changed = false) {
  const source = await readFile(new URL('frames.html', import.meta.url), 'utf8')
  const html = changed ? source.replace('放映设置', '新的放映设置') : source
  const stats = { reads: 0, rejected: 0 }
  const server = createServer((req, res) => {
    if (
      req.method !== 'GET' ||
      req.url !== '/frames' ||
      req.headers.host !== '127.0.0.1:' + server.address().port ||
      req.headers.cookie ||
      req.headers.authorization ||
      req.headers['transfer-encoding'] ||
      Number(req.headers['content-length'] ?? 0) !== 0
    ) {
      stats.rejected++
      res.writeHead(404).end()
      return
    }
    stats.reads++
    res
      .writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'content-security-policy':
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
      })
      .end(html)
  })
  await new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', ok)
  })
  const actual = server.address().port
  return {
    url: 'http://127.0.0.1:' + actual + '/frames',
    port: actual,
    html,
    stats,
    close: async () => {
      if (server.listening)
        await new Promise((resolve) => {
          server.close(resolve)
          server.closeAllConnections()
        })
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = new Command().requiredOption('--port <number>', 'Original local port').parse().opts()
  if (!/^[1-9]\d{3,4}$/.test(opts.port) || Number(opts.port) < 1024 || Number(opts.port) > 65535)
    throw new Error('请选择原始端口。')
  const site = await startSite(Number(opts.port))
  console.log('本机示例服务', site.url)
}
