import { once } from 'node:events'
import { createServer } from 'node:http'
import { JSONRPCServer } from 'json-rpc-2.0'

const books = new Map([
  ['001', { title: '长河', hall: 'H-10' }],
  ['002', { title: '海风', hall: 'H-20' }],
  ['003', { title: '远山', hall: 'H-30' }],
  ['004', { title: '秋日', hall: 'H-40' }],
])
const halls = new Map([
  ['H-10', '东馆'],
  ['H-20', '西馆'],
  ['H-30', '北馆'],
  ['H-40', '南馆'],
])
const lookup = (rows, code) => {
  if (!rows.has(code)) throw new Error('No matching record')
  return rows.get(code)
}

// Local demo data only. The service never receives a document or a function body.
export async function startLibrary() {
  const rpc = new JSONRPCServer({ errorListener: () => {} })
  rpc.addMethod('lookupBook', ({ code }) => lookup(books, code))
  rpc.addMethod('lookupHall', ([code]) => lookup(halls, code))
  rpc.addMethod('formatTitle', ([title, style]) => (style === 'book' ? '《' + title + '》' : title))
  const requests = []
  const server = createServer(async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== '/rpc' ||
      req.headers['content-type'] !== 'application/json'
    ) {
      res.writeHead(404).end()
      return
    }
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        if ((size += chunk.length) > 65536) throw new Error()
        chunks.push(chunk)
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (
        !input ||
        Array.isArray(input) ||
        typeof input.id !== 'string' ||
        !['lookupBook', 'lookupHall', 'formatTitle'].includes(input.method)
      )
        throw new Error()
      requests.push(input)
      const result = await rpc.receive(input)
      res
        .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        .end(JSON.stringify(result))
    } catch {
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    url: origin + '/rpc',
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
