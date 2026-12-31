import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { document as schema } from '../labels/store.mjs'

const data = (name) => readFile(new URL(name, import.meta.url), 'utf8')
export const size = 9
export const hints = JSON.parse(await data('find.json'))
export const stock = new URL('tickets.csv', import.meta.url)
export const answers = [
  ['T50', '星空厅'],
  ['T61', '雪松厅'],
  ['T72', '山谷厅'],
  ['T83', '飞鸟厅'],
  ['T94', '云海厅'],
]
export const allowed = ['current_halls', 'previous_halls']
export const tools = ['icu_lower', 'icu_upper']
export const spec = structuredClone(schema)
spec.info.title = 'Book fair'
spec.paths['/current'].get.operationId = 'current_halls'
spec.paths['/prior'].get.operationId = 'previous_halls'
export async function venue(port = 0) {
  const rows = JSON.parse(await data('halls.json'))
  const areas = (await data('sections.tsv'))
    .trim()
    .split('\n')
    .slice(1)
    .map((s) => s.split('\t'))
  const counts = { page: 0, current: 0, previous: 0, unknown: 0 }
  const state = { missing: false, drift: false, swap: false, rotate: false }
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/sections') {
      counts.page++
      const head = state.drift ? '新馆号' : '馆号'
      const body = areas
        .filter(([, code]) => !state.missing || code !== 'H64')
        .map(([zone, code]) => '<tr><td>' + code + '</td><td>' + zone.toUpperCase() + '</td></tr>')
        .join('')
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          '<!doctype html><html lang="zh"><meta charset="utf-8"><title>书展</title><body><table><caption>展馆分区</caption><thead><tr><th>' +
            head +
            '</th><th>区域</th></tr></thead><tbody>' +
            body +
            '</tbody></table></body></html>',
        )
      return
    }
    if (req.method === 'GET' && ['/current', '/prior'].includes(req.url)) {
      const prior = req.url === '/prior'
      counts[prior ? 'previous' : 'current']++
      const stale =
        prior !== (state.swap || (state.rotate && counts[prior ? 'previous' : 'current'] > 1))
      const items = rows.map(({ hall, place }, i) => ({
        serial: 200 + i,
        tag: stale && place !== 'H42' ? '旧' + hall : hall,
        code: place,
      }))
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(items))
      return
    }
    counts.unknown++
    res.writeHead(404).end()
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const sources = [
    { kind: 'spec', origin, document: spec, candidates: allowed },
    { kind: 'catalog', name: 'icu_lower' },
    { kind: 'table', url: origin + '/sections' },
    { kind: 'catalog', name: 'icu_upper' },
    { kind: 'dataset' },
  ]
  return {
    state,
    counts,
    origin,
    request: { ...hints, sources },
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
