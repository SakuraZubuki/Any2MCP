import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

export async function fixture(port = 0, collect = false) {
  const page = { html: await readFile(new URL('./shipping.html', import.meta.url), 'utf8') }
  const requests = []
  const server = createServer((req, res) => {
    if (collect && requests.length < 1024)
      requests.push({
        method: req.method,
        path: req.url === '/shipping' ? req.url : 'other',
        cookie: req.headers.cookie === undefined ? undefined : true,
      })
    if (req.url !== '/shipping' || req.method !== 'GET') return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page.html)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    url: origin + '/shipping',
    page,
    requests,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url, origin } = await fixture()
  console.log(
    'node dist/cli.js show-widget ' +
      url +
      ' --name shipping --confirm-widget --tools .any2mcp/shipping',
  )
  console.log(
    'node dist/cli.js call shipping \'{"field1":"1501","field2":"South"}\' --allow-origin ' +
      origin +
      ' --only shipping --tools .any2mcp/shipping',
  )
}

// Drive the same recorder as show-widget. Keyboard selection produces the
// browser's own input/change notifications on a focused native select.
export async function demonstrate(page) {
  for (const [i, [grams, zone]] of [
    ['500', 'East'],
    ['501', 'West'],
    ['1250', 'North'],
  ].entries()) {
    await page.locator('[data-any2mcp-show="' + (i + 1) + '"]').waitFor()
    await page.getByLabel('重量（克）').fill(grams)
    const menu = page.getByLabel('配送区域')
    await menu.press(zone[0].toLowerCase())
    if ((await menu.inputValue()) !== zone) throw new Error('DEMO_SELECTION')
    await page.getByRole('button', { name: '计算运费' }).click()
    await page.locator('output').click()
  }
}
