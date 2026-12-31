import { createServer } from 'node:http'
import { once } from 'node:events'

// A deliberately small public test fixture. One underlying list supplies all
// three displays, so exact agreement cannot vouch for the list itself.
export const data = [
  ['A10', 'stockCount', 'STOCK_COUNT'],
  ['B20', 'boxWidthCm', 'BOX_WIDTH_CM'],
  ['C30', 'parcelWeight', 'PARCEL_WEIGHT'],
  ['D40', 'billingStatus', 'BILLING_STATUS'],
  ['E50', 'deliveryZone', 'DELIVERY_ZONE'],
  ['F60', 'warehouseCode', 'WAREHOUSE_CODE'],
  ['G70', 'unitsAvailable', 'UNITS_AVAILABLE'],
  ['H80', 'arrivalDate', 'ARRIVAL_DATE'],
  ['J90', 'productModel', 'PRODUCT_MODEL'],
]
function list(operationId) {
  return {
    get: {
      operationId,
      responses: {
        200: {
          description: 'Stock labels',
          content: {
            'application/json': {
              schema: {
                type: 'array',
                maxItems: 20,
                items: {
                  type: 'object',
                  required: ['serial', 'tag', 'code'],
                  properties: {
                    serial: { type: 'integer', minimum: 1, maximum: 2000 },
                    tag: { type: 'string', minLength: 1, maxLength: 64 },
                    code: { type: 'string', minLength: 3, maxLength: 3 },
                  },
                },
              },
            },
          },
        },
      },
    },
  }
}
export const candidates = ['prior_list', 'current_list']
export const document = {
  openapi: '3.1.0',
  info: { title: 'Sample warehouse', version: '1' },
  paths: {
    '/current': list('current_list'),
    '/prior': list('prior_list'),
    '/archive': list('unlisted_copy'),
  },
}
export async function startStore(port = 0) {
  const state = {
    changed: false,
    missing: false,
    counts: { current: 0, prior: 0, page: 0, unexpected: 0 },
  }
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/page') {
      state.counts.page++
      const rows = data
        .filter(([key]) => !state.missing || key !== 'E50')
        .map(([key, value]) => '<tr><td>' + value + '</td><td>' + key + '</td></tr>')
        .join('')
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          '<!doctype html><html lang="zh"><meta charset="utf-8"><title>字段列表</title><body><table><caption>商品字段</caption><thead><tr><th>变量名</th><th>货号</th></tr></thead><tbody>' +
            rows +
            '</tbody></table></body></html>',
        )
      return
    }
    if (req.method === 'GET' && ['/current', '/prior'].includes(req.url)) {
      const prior = req.url === '/prior'
      state.counts[prior ? 'prior' : 'current']++
      const items = data
        .map(([code, tag], i) => ({
          serial: 1000 + i,
          tag: (prior && i > 0) || (code === 'E50' && state.changed) ? 'old' + tag : tag,
          code,
        }))
        .reverse()
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(items))
      return
    }
    state.counts.unexpected++
    res.writeHead(404).end()
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    state,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
