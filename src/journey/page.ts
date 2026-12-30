import { request } from 'node:http'
import type { Browser, Page } from 'playwright-core'

type Navigation = { url: string; body?: string }

// A fresh connection per native navigation. No cookies, redirects, reusable
// sockets, proxy redirects or transport retries. In particular never replay a POST.
async function document(nav: Navigation) {
  const url = new URL(nav.url)
  const body = nav.body
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      url,
      {
        agent: false,
        method: body === undefined ? 'GET' : 'POST',
        headers:
          body === undefined
            ? {}
            : {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(body),
                Origin: url.origin,
              },
        signal: AbortSignal.timeout(4500),
      },
      (res) => {
        const fail = () => {
          res.destroy()
          reject(new Error('Invalid journey response'))
        }
        const type = res.headers['content-type'] ?? ''
        if (
          (res.statusCode !== 200 && !(body !== undefined && res.statusCode === 201)) ||
          !/^text\/html(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(type) ||
          ['refresh', 'location', 'set-cookie', 'content-encoding', 'content-disposition'].some(
            (key) => res.headers[key] !== undefined,
          )
        )
          return fail()
        const chunks: Buffer[] = []
        let length = 0
        res.on('data', (chunk: Buffer) => {
          length += chunk.length
          if (length > 512 * 1024) return fail()
          chunks.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () => {
          if (!res.complete) return fail()
          try {
            resolve({
              status: res.statusCode!,
              body: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
            })
          } catch {
            fail()
          }
        })
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

export async function withJourney<T>(
  browser: Browser,
  start: string,
  onPost: () => void,
  work: (page: Page, submit: (next: Navigation) => Promise<void>) => Promise<T>,
) {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    serviceWorkers: 'block',
    acceptDownloads: false,
  })
  try {
    context.setDefaultTimeout(6500)
    const page = await context.newPage()
    const origin = new URL(start).origin
    let current = start
    let armed: Navigation | undefined = { url: start }
    let failed = false
    let posted = false
    await context.routeWebSocket('**/*', (socket) => socket.close())
    await context.route('**/*', async (route) => {
      const nav = armed
      const req = route.request()
      try {
        if (
          failed ||
          !nav ||
          !req.isNavigationRequest() ||
          req.frame() !== page.mainFrame() ||
          req.url() !== nav.url ||
          new URL(nav.url).origin !== origin ||
          (nav.body === undefined
            ? req.method() !== 'GET'
            : posted ||
              req.method() !== 'POST' ||
              req.postData() !== nav.body ||
              req.headers()['origin'] !== origin ||
              req.headers()['content-type'] !== 'application/x-www-form-urlencoded')
        )
          throw new Error()
        armed = undefined
        if (nav.body !== undefined) {
          posted = true
          onPost()
        }
        const { status, body } = await document(nav)
        await route.fulfill({
          status,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'none'; form-action 'self'; base-uri 'none'",
            'Referrer-Policy': 'origin',
            'Cache-Control': 'no-store',
          },
          body,
        })
      } catch {
        failed = true
        await route.abort().catch(() => {})
      }
    })
    const check = () => {
      if (failed || armed || page.url() !== current) throw new Error('Journey navigation failed')
    }
    await page.goto(start, { waitUntil: 'load' })
    check()
    const result = await work(page, async (next) => {
      check()
      if (posted) throw new Error()
      const button = page.locator('button')
      await button.click({ trial: true })
      current = next.url
      armed = next
      await Promise.all([
        page.waitForURL((url) => url.href === current, { waitUntil: 'load' }),
        button.click(),
      ])
      check()
    })
    check()
    return result
  } finally {
    await context.close().catch(() => {})
  }
}
