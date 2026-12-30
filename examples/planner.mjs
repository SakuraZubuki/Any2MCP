import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

const session = z.strictObject({
  title: z.string().min(1).max(90),
  owner: z.string().min(1).max(40),
  track: z.enum(['design', 'systems', 'research']),
})

export async function planner() {
  const state = {
    html: await readFile(new URL('./planner.html', import.meta.url), 'utf8'),
    posts: 0,
  }
  const sessions = []
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'GET' && req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(state.html)
      return
    }
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET' && req.url === '/sessions') return res.end(JSON.stringify(sessions))
    if (
      req.method === 'POST' &&
      req.url === '/sessions' &&
      req.headers.origin === url &&
      req.headers['content-type'] === 'application/json'
    ) {
      state.posts++
      try {
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          body += chunk
          if (body.length > 8192) throw new Error()
        }
        const data = session.parse(JSON.parse(body))
        sessions.push(data)
        res.statusCode = 201
        return res.end('{}')
      } catch {
        res.statusCode = 400
        return res.end('{}')
      }
    }
    res.statusCode = 404
    res.end('{}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  return {
    url,
    state,
    read: async () => await (await fetch(url + '/sessions')).json(),
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

export async function schedule(page, row) {
  await page.getByLabel('Session title').fill(row.title)
  await page.getByLabel('Presenter').fill(row.owner)
  const track = page.getByLabel('Track')
  await track.press(row.track[0])
  if ((await track.inputValue()) !== row.track) throw new Error('Requested track unavailable')
  await page.getByRole('button', { name: 'Review session' }).click()
  await page.getByRole('button', { name: 'Confirm session' }).click()
  await page
    .getByText(row.title, { exact: true })
    .and(page.locator('strong'))
    .click({ modifiers: ['Shift'] })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await planner()
  const path = '.any2mcp/planner-' + url.split(':').at(-1)
  console.log(
    'Use different titles each time. Fill all three fields, review, confirm, then Shift-click the bold title.\n',
  )
  console.log(
    'node dist/cli.js teach-flow ' +
      url +
      ' --tools ' +
      path +
      ' --name schedule --examples 2 --reload --confirm-write',
  )
  console.log(
    'node dist/cli.js call schedule \'{"title":"Future systems","owner":"Lin","track":"systems"}\' --tools ' +
      path +
      ' --allow-origin ' +
      url +
      ' --allow-write schedule',
  )
  console.log('Read back all records at ' + url + '/sessions')
}
