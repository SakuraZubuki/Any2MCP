import { once } from 'node:events'
import { createServer } from 'node:http'
import { learned, saveTool } from '../../dist/capability.js'
import { discoverTable } from '../../dist/table/index.js'
import { discoverSearch } from '../../dist/search/index.js'

const entries = [
  { code: 'R-17', title: 'Moonlit Bay', room: 'East Wing' },
  { code: 'R-25', title: 'Spring Letter', room: 'North Hall' },
  { code: 'R-53', title: 'Amber Lake', room: 'West Court' },
]

function table(rows, modern) {
  const headings = modern ? ['Catalogue number', 'Work', 'Location'] : ['Code', 'Title', 'Room']
  return (
    '<table><caption>' +
    (modern ? 'Works on display' : 'Collection') +
    '</caption>' +
    '<thead><tr>' +
    headings.map((s) => '<th>' + s + '</th>').join('') +
    '</tr></thead>' +
    '<tbody>' +
    rows
      .map(
        (row) =>
          '<tr>' +
          Object.values(row)
            .map((v) => '<td>' + v + '</td>')
            .join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table>'
  )
}

function form(modern) {
  return (
    '<form method="get" action="/results" aria-label="' +
    (modern ? 'Browse works' : 'Gallery') +
    '">' +
    '<label>' +
    (modern ? 'Catalogue number' : 'Code') +
    ' <input name="q" type="search" required maxlength="40"></label>' +
    '<button type="submit">' +
    (modern ? 'Show results' : 'Find') +
    '</button></form>'
  )
}

// A purely local fixture. The page redesign is selected by the parent process,
// never by a network endpoint.
export async function gallery() {
  const state = { modern: false, render: (body) => body }
  const requests = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    requests.push([req.method, req.url])
    let body
    if (req.url === '/collection') body = table(entries, state.modern)
    if (req.url === '/find') body = form(state.modern)
    if (url.pathname === '/results' && url.searchParams.has('q'))
      body = table(
        entries.filter((row) => row.code.includes(url.searchParams.get('q'))),
        state.modern,
      )
    if (req.method !== 'GET' || !body) return res.writeHead(404).end()
    res
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(
        '<!DOCTYPE html><title>Local gallery</title><style>td,th{padding:8px}body{font:16px system-ui}</style>' +
          state.render(body, url),
      )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    requests,
    state,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

export function cases(origin) {
  const tableExamples = entries.map((row) => ({ input: { code: row.code }, output: { ...row } }))
  const searchExamples = ['R-17', 'R-25', 'R-'].map((q) => {
    const rows = entries.filter((row) => row.code.includes(q))
    return {
      input: { q },
      output: {
        count: String(rows.length),
        rows: JSON.stringify(rows),
        ...(rows.length === 1 ? rows[0] : { code: '', title: '', room: '' }),
      },
    }
  })
  return {
    tools: [
      { name: 'lookup_work', url: origin + '/collection', examples: tableExamples },
      { name: 'find_works', url: origin + '/find', examples: searchExamples },
    ],
  }
}

export async function learnOriginal(origin, dir) {
  const info = await discoverTable(origin + '/collection', 'Code', 'Collection')
  await saveTool(dir, learned({ name: 'lookup_work', ...info }))
  const query = await discoverSearch(origin + '/find', {
    form: 'Gallery',
    examples: [{ q: 'R-17' }, { q: 'R-25' }],
  })
  await saveTool(dir, learned({ name: 'find_works', ...query }))
}
