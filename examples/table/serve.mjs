import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

export async function library() {
  const html = await readFile(new URL('./index.html', import.meta.url))
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/') {
      res.writeHead(404).end()
      return
    }
    res
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(html)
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin } = await library()
  const dir = '.any2mcp/books-' + origin.split(':').at(-1)
  console.log(
    'Open ' +
      origin +
      ' and run these commands in a second terminal while the server is running.\n',
  )
  console.log(
    'node dist/cli.js learn-table ' +
      origin +
      ' --name find_book --key 编号 --caption 馆藏目录 --tools ' +
      dir,
  )
  console.log('node dist/cli.js inspect --tools ' + dir)
  console.log(
    'node dist/cli.js call find_book \'{"column_1":"BK-013"}\' --tools ' +
      dir +
      ' --allow-origin ' +
      origin +
      ' --only find_book',
  )
}
