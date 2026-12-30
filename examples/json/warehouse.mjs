import { createApp } from 'json-server/lib/app.js'
import { createServer } from 'node:http'
import { once } from 'node:events'

// Real JSON Server routing, filtering and pagination. Restrict this test fixture
// to one collection and GET requests. All data belongs to this process.
export async function warehouse() {
  const products = []
  const expected = new Map()
  function group(aisle, items) {
    expected.set(
      aisle,
      items.map(([label, stock]) => ({ label, stock })),
    )
    for (const [name, units] of items) {
      products.push({
        id: 'item_' + (products.length + 1),
        bin: aisle,
        product: { details: { name } },
        inventory: { units },
        audit: { internal: 'excluded' },
      })
    }
  }
  group('East', [
    ['Pencil', 12],
    ['Pen', 7],
    ['Ruler', 0],
  ])
  group('West', [
    ['Envelope', 4],
    ['Paper', 19],
  ])
  group('South', [['Scissors', 3]])
  group('北 & 南', [
    ['小刀', 0],
    ['彩笔', 2],
    ['尺子', 1],
    ['纸胶带', 16],
    ['铅笔', 3],
  ])
  group('Drawer', [['Paper clip', 21]])
  for (let i = 0; i < 20; i++) group('Bin ' + (i + 1), [['Model ' + i, 106 + i * 17]])
  const app = createApp({
    data: { products },
    write: async () => {
      throw new Error('Read-only dataset')
    },
  })
  const seen = []
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url?.split('?')[0] !== '/products') {
      res.writeHead(404).end()
      return
    }
    seen.push(req.url)
    app.attach(req, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    url: origin + '/products',
    expected,
    seen,
    products,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
