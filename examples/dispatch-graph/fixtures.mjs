import { createServer } from 'node:http'
import { once } from 'node:events'

// Both sources describe a single type of reusable tote. Each order may be
// compared with any bin. No reservation, shipment or inventory mutation occurs.
export const name = 'dispatch_plan'
export const operation = 'open_orders'
export const arithmetic = 'box_delta'

// A fixed 43-byte module, identical to the following WebAssembly text.
// (module (func (export "delta") (param i32 i32) (result i32)
//   local.get 0 local.get 1 i32.sub))
export const wasm = Buffer.from(
  '0061736d0100000001070160027f7f017f030201000709010564656c746100000a09010700200020016b0b',
  'hex',
)
export const arithmeticExamples = {
  training: [
    { input: { ready: '26', requested: '12' }, expected: '14' },
    { input: { ready: '15', requested: '24' }, expected: '-9' },
  ],
  heldOut: [{ input: { ready: '38', requested: '32' }, expected: '6' }],
}

// Expected answers are written independently of the two sites and the CSV.
// None of the package quantities or lane codes are supplied as handoffs.
const pair = (order, bin, balance, dock) => ({ input: { order, bin }, output: { balance, dock } })
const examples = [
  pair('SO-71', 'BIN-D', '11', '月台甲'),
  pair('SO-42', 'BIN-B', '-38', '月台乙'),
  pair('SO-96', 'BIN-F', '8', '月台丙'),
  pair('SO-83', 'BIN-A', '-4', '月台丁'),
  pair('SO-34', 'BIN-E', '71', '月台戊'),
]
export const checks = [
  pair('SO-65', 'BIN-C', '-8', '月台己'),
  pair('SO-19', 'BIN-G', '0', '月台庚'),
  pair('SO-65', 'BIN-E', '39', '月台己'),
  pair('SO-42', 'BIN-A', '10', '月台乙'),
  pair('SO-19', 'BIN-C', '13', '月台庚'),
]

const items = {
  type: 'object',
  required: ['order', 'units', 'lane'],
  properties: {
    order: { type: 'string', minLength: 5, maxLength: 5 },
    units: { type: 'integer', minimum: 1, maximum: 1000 },
    lane: { type: 'string', minLength: 4, maxLength: 4 },
  },
}
const document = {
  openapi: '3.1.0',
  info: { title: 'Tote dispatch', version: '1' },
  paths: {
    '/orders': {
      get: {
        operationId: operation,
        responses: {
          200: {
            description: 'Open orders',
            content: {
              'application/json': { schema: { type: 'array', maxItems: 20, items } },
            },
          },
        },
      },
    },
  },
}
const orders = [
  { order: 'SO-19', units: 27, lane: 'XR-P' },
  { order: 'SO-42', units: 57, lane: 'XR-E' },
  { order: 'SO-34', units: 16, lane: 'XR-L' },
  { order: 'SO-71', units: 30, lane: 'XR-Z' },
  { order: 'SO-65', units: 48, lane: 'XR-H' },
  { order: 'SO-83', units: 71, lane: 'XR-W' },
  { order: 'SO-96', units: 44, lane: 'XR-S' },
]
const bins = [
  ['BIN-A', 67],
  ['BIN-B', 19],
  ['BIN-C', 40],
  ['BIN-D', 41],
  ['BIN-E', 87],
  ['BIN-F', 52],
  ['BIN-G', 27],
]
function inventory(drift) {
  const rows = bins
    .map(([code, count]) => '<tr><td>' + code + '</td><td>' + count + '</td></tr>')
    .join('')
  const label = drift ? '入库总箱数' : '可调箱数'
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>库存</title>' +
    '<body><table><caption>标准周转箱</caption><thead><tr><th>库位</th><th>' +
    label +
    '</th></tr></thead><tbody>' +
    rows +
    '</tbody></table></body></html>'
  )
}

export async function openSites(stockPort = 0, orderPort = 0) {
  const counts = { bins: 0, orders: 0, unexpected: 0 }
  const state = { missing: false, drift: false }
  const servers = []
  async function listen(port, path, format, body) {
    const server = createServer((req, res) => {
      if (
        req.method !== 'GET' ||
        req.url !== path ||
        req.headers.cookie ||
        req.headers.authorization
      ) {
        counts.unexpected++
        return res.writeHead(404).end()
      }
      res
        .writeHead(200, { 'content-type': format + '; charset=utf-8', 'cache-control': 'no-store' })
        .end(body())
    })
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    servers.push(server)
    return 'http://127.0.0.1:' + server.address().port
  }
  let closing
  const close = () =>
    (closing ??= Promise.all(
      servers.map(
        (server) =>
          new Promise((done) => {
            server.close(done)
            server.closeAllConnections()
          }),
      ),
    ))
  try {
    const stock = await listen(stockPort, '/bins', 'text/html', () => {
      counts.bins++
      return inventory(state.drift)
    })
    const sales = await listen(orderPort, '/orders', 'application/json', () => {
      counts.orders++
      return JSON.stringify(orders.filter((row) => !state.missing || row.order !== 'SO-65'))
    })
    const request = {
      version: 1,
      topology: 'graph',
      name,
      maxSteps: 4,
      maxCalls: 256,
      sources: [
        { kind: 'catalog', name: arithmetic },
        { kind: 'dataset' },
        { kind: 'spec', origin: sales, candidates: [operation], document },
        { kind: 'table', url: stock + '/bins' },
      ],
      examples,
    }
    return { stock, sales, request, state, counts, close }
  } catch (error) {
    await close()
    throw error
  }
}
