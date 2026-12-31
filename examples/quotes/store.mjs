import { createServer } from 'node:http'
import { once } from 'node:events'

// Synthetic reference sheet, in cents. All three representations are built
// from the same public fixture. They do not constitute independent price feeds.
export const ledger = [
  ['P01', 1340, '水彩纸'],
  ['P02', 590, '针管笔'],
  ['P03', 780, '描图纸'],
  ['P04', 2650, '墨水'],
  ['P05', 1190, '铅笔'],
  ['P06', 460, '橡皮'],
  ['P07', 875, '方格本'],
  ['P08', 2100, '钢尺'],
  ['P09', 875, '笔袋'],
  ['P10', 310, '长尾夹'],
  ['P11', 1525, '素描本'],
  ['P12', 4500, '画板'],
]
const item = {
  type: 'object',
  additionalProperties: false,
  required: ['sku', 'cents'],
  properties: {
    sku: { type: 'string', minLength: 3, maxLength: 3 },
    cents: { type: 'integer', minimum: 0, maximum: 100000 },
  },
}
export const document = {
  openapi: '3.1.0',
  info: { title: 'Studio supplies', version: '1.0' },
  paths: {
    '/list': {
      get: {
        operationId: 'api_price',
        responses: {
          200: {
            description: 'Unit prices in cents',
            content: {
              'application/json': { schema: { type: 'array', maxItems: 20, items: item } },
            },
          },
        },
      },
    },
  },
}
function html(rows) {
  const cells = rows
    .map(
      ([code, price, label]) =>
        '<tr><td>' + label + '</td><td>' + price + '</td><td>' + code + '</td></tr>',
    )
    .join('')
  return (
    '<!doctype html><html lang="zh"><meta charset="utf-8"><title>画材价目表</title><body><table><caption>画材价目表</caption><thead><tr><th>品名</th><th>单价（分）</th><th>货号</th></tr></thead><tbody>' +
    cells +
    '</tbody></table></body></html>'
  )
}

export async function store(port = 0) {
  const state = { offset: 0, missing: false, requests: { list: 0, table: 0, other: 0 } }
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/list') {
      state.requests.list++
      const items = ledger.map(([sku, cents]) => ({ sku, cents: cents + state.offset })).reverse()
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(items))
    } else if (req.method === 'GET' && req.url === '/table') {
      state.requests.table++
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(html(state.missing ? ledger.slice(0, -1) : ledger))
    } else {
      state.requests.other++
      res.writeHead(404).end()
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    state,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
