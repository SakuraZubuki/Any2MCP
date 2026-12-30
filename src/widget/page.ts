import { request } from 'node:http'
import type { Browser, Page } from 'playwright-core'

export class WidgetFailure extends Error {}

// Exactly one bounded, anonymous document GET, outside the browser. Never follow
// redirects or import cookies, links, refresh headers or a proxy configuration.
export function fetchDocument(url: string) {
  return new Promise<string>((resolve, reject) => {
    const fail = () => reject(new WidgetFailure('WIDGET_DOCUMENT'))
    const req = request(url, { agent: false, signal: AbortSignal.timeout(4500) }, (res) => {
      const abort = () => {
        res.destroy()
        fail()
      }
      if (
        res.statusCode !== 200 ||
        !/^text\/html(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(
          res.headers['content-type'] ?? '',
        ) ||
        ['refresh', 'location', 'set-cookie', 'content-encoding', 'content-disposition'].some(
          (name) => res.headers[name] !== undefined,
        )
      )
        return abort()
      let size = 0
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > 512 * 1024) return abort()
        chunks.push(chunk)
      })
      res.on('error', fail)
      res.on('end', () => {
        if (!size || !res.complete) return fail()
        try {
          resolve(
            new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
              Buffer.concat(chunks),
            ),
          )
        } catch {
          fail()
        }
      })
    })
    req.on('error', fail)
    req.end()
  })
}

// This fixed guard records attempted side effects even when a calculator catches
// its own exceptions. The context is separately offline and CSP-sandboxed.
function guard() {
  let denied = false
  function block(): never {
    denied = true
    throw new Error('Widget operation disabled')
  }
  Object.defineProperty(window, '__any2mcpDenied', { get: () => denied })
  for (const name of [
    'fetch',
    'XMLHttpRequest',
    'EventSource',
    'WebSocket',
    'WebTransport',
    'RTCPeerConnection',
    'webkitRTCPeerConnection',
    'Worker',
    'SharedWorker',
    'open',
    'print',
    'alert',
    'confirm',
    'prompt',
  ])
    Object.defineProperty(window, name, { value: block })
  for (const name of ['sendBeacon', 'share'])
    Object.defineProperty(navigator, name, { value: block })
  for (const name of ['clipboard', 'serviceWorker'])
    Object.defineProperty(navigator, name, { get: block })
  Object.defineProperty(Document.prototype, 'execCommand', { value: block })
  for (const name of ['pushState', 'replaceState', 'back', 'forward', 'go'])
    Object.defineProperty(history, name, { value: block })
  for (const name of ['submit', 'requestSubmit'])
    Object.defineProperty(HTMLFormElement.prototype, name, { value: block })
  for (const name of ['copy', 'cut', 'paste', 'submit', 'securitypolicyviolation'])
    addEventListener(
      name,
      (event) => {
        denied = true
        event.preventDefault()
      },
      true,
    )
  addEventListener(
    'click',
    (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('a[href],area[href],[download]')
      ) {
        denied = true
        event.preventDefault()
      }
    },
    true,
  )
}

export type DocumentSnapshot = { url: string; html: string }
export async function withPage<T>(
  browser: Browser,
  doc: DocumentSnapshot,
  work: (page: Page) => Promise<T>,
  timeoutMs = 6000,
) {
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    acceptDownloads: false,
    permissions: [],
  })
  let denied = false
  let served = false
  const watchdog = setTimeout(
    () => {
      denied = true
      void context.close().catch(() => {})
    },
    Math.min(timeoutMs, 180000),
  )
  try {
    context.setDefaultTimeout(2000)
    await context.addInitScript(guard)
    const page = await context.newPage()
    const block = () => {
      denied = true
    }
    context.on('page', (popup) => {
      block()
      void popup.close().catch(() => {})
    })
    page.on('download', (download) => {
      block()
      void download.cancel().catch(() => {})
    })
    page.on('dialog', (dialog) => {
      block()
      void dialog.dismiss().catch(() => {})
    })
    page.on('pageerror', block)
    page.on('frameattached', block)
    page.on('websocket', block)
    page.on('worker', block)
    let navigations = 0
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame() || frame.url() !== doc.url || ++navigations !== 1) block()
    })
    await context.routeWebSocket('**/*', (socket) => {
      block()
      void socket.close().catch(() => {})
    })
    await context.route('**/*', async (route) => {
      const r = route.request()
      try {
        if (
          served ||
          r.url() !== doc.url ||
          !r.isNavigationRequest() ||
          r.method() !== 'GET' ||
          r.frame() !== page.mainFrame()
        )
          throw new Error()
        served = true
        await route.fulfill({
          status: 200,
          body: doc.html,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy':
              "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
            'Permissions-Policy':
              'clipboard-read=(), clipboard-write=(), camera=(), microphone=(), geolocation=()',
            'X-DNS-Prefetch-Control': 'off',
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store',
          },
        })
      } catch {
        block()
        await route.abort().catch(() => {})
      }
    })
    const check = async () => {
      if (
        denied ||
        !served ||
        navigations !== 1 ||
        page.url() !== doc.url ||
        !(await page.evaluate(() => Reflect.get(window, '__any2mcpDenied') === false))
      )
        throw new WidgetFailure('WIDGET_DENIED')
    }
    await page.goto(doc.url, { waitUntil: 'load', timeout: 4000 })
    await check()
    const result = await work(page)
    await check()
    return result
  } catch (error) {
    if (denied) throw new WidgetFailure('WIDGET_DENIED')
    if (error instanceof WidgetFailure) throw error
    throw new WidgetFailure('WIDGET_PAGE')
  } finally {
    clearTimeout(watchdog)
    await context.close().catch(() => {})
  }
}
