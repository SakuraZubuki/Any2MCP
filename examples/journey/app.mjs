import { once } from 'node:events'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const escape = (text) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('"', '&quot;')
    .replaceAll('>', '&gt;')
function page(heading, content) {
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>Workshop desk</title><main><h1>' +
    heading +
    '</h1>' +
    content +
    '</main></html>'
  )
}
const fields = { title: 'Workshop', room: 'Room' }
function form(values) {
  const rows = Object.entries(fields)
    .map(
      ([key, caption]) =>
        '<p><label for="' +
        key +
        '">' +
        caption +
        '</label> <input id="' +
        key +
        '" name="' +
        key +
        '" maxlength="80" ' +
        (values ? 'readonly value="' + escape(values[key]) + '"' : 'required') +
        '></p>',
    )
    .join('')
  const method = values ? 'post' : 'get'
  const path = values ? '/book' : '/review'
  return page(
    values ? 'Review reservation' : 'Book a room',
    '<form method="' +
      method +
      '" action="' +
      path +
      '">' +
      rows +
      '<button type="submit">' +
      (values ? 'Confirm booking' : 'Review details') +
      '</button></form>',
  )
}

function parse(params) {
  const row = Object.fromEntries(params)
  if (
    params.size !== 2 ||
    !Object.keys(fields).every((name) => row[name]?.trim() && row[name].length <= 80)
  )
    throw new Error()
  return row
}

export async function workshop() {
  const state = {
    records: [],
    posts: 0,
    previews: 0,
    transform: (_stage, html) => html,
    interrupt: () => false,
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    const show = (stage, html) => {
      if (!state.interrupt(stage, res)) res.end(state.transform(stage, html))
    }
    try {
      const url = new URL(req.url, origin)
      if (req.method === 'GET' && req.url === '/new') return show('start', form())
      if (req.method === 'GET' && url.pathname === '/review') {
        state.previews++
        return show('review', form(parse(url.searchParams)))
      }
      if (
        req.method === 'POST' &&
        req.url === '/book' &&
        req.headers.origin === origin &&
        req.headers['content-type'] === 'application/x-www-form-urlencoded'
      ) {
        state.posts++
        let body = ''
        for await (const chunk of req) {
          body += chunk
          if (body.length > 4096) throw new Error()
        }
        const row = parse(new URLSearchParams(body))
        state.records.push(row)
        res.statusCode = 201
        return show(
          'receipt',
          page(
            'Reservation saved',
            '<output aria-label="Booked workshop">' + escape(row.title) + '</output>',
          ),
        )
      }
      res.writeHead(404).end()
    } catch {
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    url: origin + '/new',
    state,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url, origin } = await workshop()
  console.log('Static booking form at ' + url)
  console.log(
    'node dist/cli.js teach-journey ' +
      url +
      ' --name book_room --examples examples/journey/examples.json --confirm-write --tools .any2mcp/workshop',
  )
  console.log(
    'node dist/cli.js list --tools .any2mcp/workshop --allow-origin ' +
      origin +
      ' --allow-write book_room',
  )
}
