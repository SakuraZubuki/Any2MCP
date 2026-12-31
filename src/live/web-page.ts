import { createHash } from 'node:crypto'
import { request } from 'node:http'
import type { WebData } from './web-data.js'
import type { Browser, BrowserContext, ElementHandle, Page } from 'playwright-core'
import { localOrigin } from '../primitives.js'
import { fetchDocument } from '../widget/page.js'

export class WebFailure extends Error {}
export function requireWeb(ok: unknown, code = 'LAYOUT'): asserts ok {
  if (!ok) throw new WebFailure('LIVE_WEB_' + code)
}
export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function address(input: string) {
  try {
    const url = new URL(input)
    if (
      input.length <= 320 &&
      localOrigin.safeParse(url.origin).success &&
      (input === url.origin || input === url.origin + url.pathname) &&
      /^\/(?:[A-Za-z0-9_-]+\/)*(?:[A-Za-z0-9_-]+(?:\.html?)?)?$/.test(url.pathname)
    )
      return url.href
  } catch {}
  throw new WebFailure('LIVE_WEB_TARGET')
}

type Asset = { type: 'script' | 'stylesheet'; body: Buffer }
type CapturedDocument = {
  url: string
  html: string
  assets: Map<string, Asset>
  resourceDigest: string
  inline: string[]
}

type Snapshot = {
  url: string
  documents: Map<string, CapturedDocument>
  resourceDigest: string
}

// GETs are issued only from Node, once per approved, static reference. Neither
// the browser's network stack nor a caller can supply request parameters.
function asset(url: string, type: Asset['type']) {
  return new Promise<Buffer>((resolve, reject) => {
    const fail = () => reject(new WebFailure('LIVE_WEB_RESOURCE'))
    const req = request(url, { agent: false, signal: AbortSignal.timeout(4500) }, (res) => {
      const abort = () => {
        res.destroy()
        fail()
      }
      const mime = type === 'script' ? /^(?:text|application)\/javascript$/i : /^text\/css$/i
      const [media, charset, ...extra] = (res.headers['content-type'] ?? '').split(';')
      if (
        res.statusCode !== 200 ||
        !mime.test(media!.trim()) ||
        extra.length ||
        (charset !== undefined && !/^charset\s*=\s*"?utf-8"?$/i.test(charset.trim())) ||
        ['set-cookie', 'location', 'refresh', 'content-encoding', 'content-disposition'].some(
          (k) => res.headers[k] !== undefined,
        )
      )
        return abort()
      const chunks: Buffer[] = []
      let size = 0
      res.on('error', fail)
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > (type === 'script' ? 2 * 1024 * 1024 : 512 * 1024)) return abort()
        chunks.push(chunk)
      })
      res.on('end', () => {
        if (!size || !res.complete) return fail()
        const bytes = Buffer.concat(chunks)
        if (!Buffer.from(bytes.toString('utf8')).equals(bytes)) return fail()
        resolve(bytes)
      })
    })
    req.on('error', fail)
    req.end()
  })
}

function isolate(browser: Browser, javaScriptEnabled: boolean) {
  return browser.newContext({
    javaScriptEnabled,
    offline: true,
    serviceWorkers: 'block',
    acceptDownloads: false,
    permissions: [],
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
  })
}

// Parse in a script-free context. Validate every reference before loading any
// asset. No CSS imports, lazy scripts, remote fonts or dynamic URLs are fetched.
async function readDocument(
  browser: Browser,
  url: string,
  shared: Map<string, Asset>,
  site: boolean,
): Promise<CapturedDocument> {
  const html = await fetchDocument(url).catch(() => {
    throw new WebFailure('LIVE_WEB_DOCUMENT')
  })
  const context = await isolate(browser, false)
  try {
    await context.route('**/*', (route) => route.abort())
    const page = await context.newPage()
    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 3000 })
    const documentInfo = await page.evaluate(() => {
      if (
        document.querySelector(
          'base,meta[http-equiv],iframe,frame,object,embed,audio,video,source,link:not([rel="stylesheet"]),input[type="password"],input[type="file"]',
        )
      )
        return null
      const refs = Array.from(document.querySelectorAll('script[src], link[rel="stylesheet"]')).map(
        (el) => ({
          type: el instanceof HTMLScriptElement ? ('script' as const) : ('stylesheet' as const),
          path: el.getAttribute(el instanceof HTMLScriptElement ? 'src' : 'href') ?? '',
        }),
      )
      const scripts = Array.from(document.scripts)
        .filter((el) => !el.hasAttribute('src'))
        .map((el) => el.text)
      return { refs, scripts }
    })
    requireWeb(
      documentInfo && documentInfo.refs.length <= 12 && documentInfo.scripts.length <= 16,
      'RESOURCE',
    )
    const { refs, scripts } = documentInfo
    const inline = scripts.map(
      (code) => "'sha256-" + createHash('sha256').update(code).digest('base64') + "'",
    )
    const paths = new Map<string, Asset['type']>()
    for (const { type, path } of refs) {
      const local = site ? path.replace(/^(?:\.\.\/)+/, '') : path
      const ext = type === 'script' ? /\.m?js$/ : /\.css$/
      requireWeb(
        path.length <= 240 &&
          /^(?:\/|\.\/)?(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(local) &&
          ext.test(path),
        'RESOURCE',
      )
      const href = new URL(path, url).href
      requireWeb(new URL(href).origin === new URL(url).origin && !paths.has(href), 'RESOURCE')
      paths.set(href, type)
    }
    const assets = new Map<string, Asset>()
    const hashes: string[] = []
    let size = Buffer.byteLength(html)
    for (const [href, type] of paths) {
      const known = shared.get(href)
      requireWeb(!known || known.type === type, 'RESOURCE')
      const body = known?.body ?? (await asset(href, type))
      shared.set(href, { type, body })
      size += body.length
      requireWeb(size <= 4 * 1024 * 1024, 'RESOURCE')
      assets.set(href, { type, body })
      hashes.push(
        digest([new URL(href).pathname, type, createHash('sha256').update(body).digest('hex')]),
      )
    }
    return {
      url,
      html,
      assets,
      inline,
      resourceDigest: digest([new URL(url).pathname, html, hashes]),
    }
  } finally {
    await context.close().catch(() => {})
  }
}

// Build a closed set of reviewed documents before executing application JS.
// No additional HTML requests are derived from the contents of an anchor.
export async function snapshot(
  browser: Browser,
  url: string,
  pages: string[] = [],
): Promise<Snapshot> {
  const targets = [url]
  if (pages.length) {
    requireWeb(
      pages.length <= 12 && /^\/[A-Za-z0-9_-]+\.html$/.test(new URL(url).pathname),
      'TARGET',
    )
    for (const name of pages) {
      requireWeb(
        name.length <= 256 && /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.html$/.test(name),
        'TARGET',
      )
      const target = address(new URL(name, url).href)
      requireWeb(!targets.includes(target), 'TARGET')
      targets.push(target)
    }
  }
  const documents = new Map<string, CapturedDocument>()
  const shared = new Map<string, Asset>()
  for (const target of targets)
    documents.set(target, await readDocument(browser, target, shared, pages.length > 0))
  const hashes = [...documents.values()].map((d) => d.resourceDigest)
  return { url, documents, resourceDigest: pages.length ? digest(hashes) : hashes[0]! }
}

// This is an additional tripwire for audited static apps, not a sandbox for
// hostile code. Each permitted document request is checked again in Node.
function restrict(targets: string[]) {
  let blocked = false
  function deny(): never {
    blocked = true
    throw new Error('Disabled')
  }
  Object.defineProperty(window, '__liveWebBlocked', { get: () => blocked })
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
    Object.defineProperty(window, name, { value: deny })
  // Local JS forms may update the interface in a submit handler. An actual
  // form navigation is never an admissible action, even on a loopback page.
  addEventListener('submit', (event) => {
    // A native dialog form closes its owner locally. Recheck the form
    // and submitter after application handlers, including any overrides.
    const form = event.target
    const dialog = form instanceof HTMLFormElement && form.closest('dialog:modal')
    if (
      dialog &&
      form instanceof HTMLFormElement &&
      form.method === 'dialog' &&
      !form.matches('[action],[target],[enctype],[novalidate]') &&
      form.closest('dialog') === dialog &&
      event.submitter &&
      form.contains(event.submitter) &&
      !event.submitter.matches(
        '[formaction],[formtarget],[formmethod],[formenctype],[formnovalidate]',
      )
    )
      return
    if (!event.defaultPrevented) {
      blocked = true
      event.preventDefault()
    }
  })
  for (const name of ['sendBeacon', 'share'])
    Object.defineProperty(navigator, name, { value: deny })
  for (const name of ['clipboard', 'serviceWorker'])
    Object.defineProperty(navigator, name, { get: deny })
  Object.defineProperty(Document.prototype, 'execCommand', { value: deny })
  for (const name of ['copy', 'cut', 'paste', 'securitypolicyviolation', 'auxclick'])
    addEventListener(
      name,
      (event) => {
        blocked = true
        event.preventDefault()
      },
      true,
    )
  addEventListener(
    'click',
    (event) => {
      const link =
        event.target instanceof Element && event.target.closest('a[href],area[href],[download]')
      if (
        link &&
        (link.hasAttribute('download') ||
          link.hasAttribute('target') ||
          (!/^#[A-Za-z0-9_/-]{0,64}$/.test(link.getAttribute('href') ?? '') &&
            !(
              event.isTrusted &&
              link instanceof HTMLAnchorElement &&
              !link.hasAttribute('ping') &&
              targets.includes(link.href)
            )))
      ) {
        blocked = true
        event.preventDefault()
      }
    },
    true,
  )
}

export type Board = {
  page: Page
  check: () => Promise<void>
  close: () => Promise<void>
  paths: string[]
  follow: (el: ElementHandle<HTMLElement>, destination: string) => Promise<void>
}
const policy = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  'img-src data:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "worker-src 'none'",
].join('; ')

export async function board(
  browser: Browser,
  source: Snapshot,
  workspace?: WebData,
): Promise<Board> {
  const context: BrowserContext = await isolate(browser, true)
  const close = () => context.close().catch(() => {})
  try {
    context.setDefaultTimeout(1800)
    await workspace?.restore(context, source.url)
    let denied = false
    let active: CapturedDocument | undefined
    // There is one initial load. After that, only follow() can authorize
    // the next document. An unrelated press, reload or redirect cannot.
    let expected: string | undefined = source.url
    let pending = new Set<string>()
    const targets = source.documents.size > 1 ? [...source.documents.keys()] : []
    const paths = targets.map((target) => new URL(target).pathname)
    const block = () => {
      denied = true
    }
    await context.addInitScript(restrict, targets)
    const page = await context.newPage()
    context.on('page', (popup) => {
      block()
      void popup.close().catch(() => {})
    })
    page.on('download', (d) => {
      block()
      void d.cancel().catch(() => {})
    })
    page.on('dialog', (d) => {
      block()
      void d.dismiss().catch(() => {})
    })
    page.on('pageerror', block)
    page.on('frameattached', block)
    page.on('websocket', block)
    page.on('worker', block)
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame() || frame.url().split('#')[0] !== active?.url) block()
    })
    await context.routeWebSocket('**/*', (socket) => {
      block()
      void socket.close().catch(() => {})
    })
    await context.route('**/*', async (route) => {
      const r = route.request()
      try {
        requireWeb(r.method() === 'GET' && r.frame() === page.mainFrame(), 'DENIED')
        const headers = {
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-DNS-Prefetch-Control': 'off',
          'X-Content-Type-Options': 'nosniff',
          'Permissions-Policy':
            'clipboard-read=(), clipboard-write=(), camera=(), microphone=(), geolocation=()',
        }
        if (r.isNavigationRequest()) {
          const doc = source.documents.get(r.url())
          requireWeb(
            !denied && doc && r.url() === expected && !pending.size && !r.redirectedFrom(),
            'DENIED',
          )
          expected = undefined
          active = doc
          pending = new Set(doc.assets.keys())
          await route.fulfill({
            status: 200,
            body: doc.html,
            headers: {
              ...headers,
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Security-Policy': policy + "; script-src 'self' " + doc.inline.join(' '),
            },
          })
        } else {
          const asset = active?.assets.get(r.url())
          requireWeb(
            active &&
              asset &&
              !r.isNavigationRequest() &&
              asset.type === r.resourceType() &&
              pending.delete(r.url()),
            'DENIED',
          )
          await route.fulfill({
            status: 200,
            body: asset.body,
            headers: {
              ...headers,
              'Content-Type':
                asset.type === 'script'
                  ? 'application/javascript; charset=utf-8'
                  : 'text/css; charset=utf-8',
            },
          })
        }
      } catch {
        block()
        await route.abort().catch(() => {})
      }
    })
    const check = async () => {
      requireWeb(
        !denied &&
          active &&
          !pending.size &&
          !expected &&
          page.url().split('#')[0] === active.url &&
          (await page.evaluate(
            () =>
              Reflect.get(window, '__liveWebBlocked') === false &&
              !document.querySelector(
                'iframe,frame,object,embed,input[type=password],input[type=file]',
              ),
          )),
        'DENIED',
      )
    }
    await page.goto(source.url, { waitUntil: 'load', timeout: 4500 })
    requireWeb(!pending.size, 'RESOURCE')
    await check()
    const follow: Board['follow'] = async (el, destination) => {
      await check()
      requireWeb(paths.includes(destination) && !expected, 'TARGET')
      const next = new URL(destination, source.url).href
      requireWeb(
        next !== active?.url &&
          targets.includes(next) &&
          (await el.evaluate(
            (a, url) =>
              a instanceof HTMLAnchorElement &&
              a.href === url &&
              !a.matches('[target],[download],[ping],[rel~=external]'),
            next,
          )),
        'CONTROL',
      )
      expected = next
      try {
        await el.click()
        await page.waitForURL(next, { waitUntil: 'load', timeout: 3500 })
        await check()
        requireWeb(active?.url === next, 'DENIED')
      } catch {
        block()
        throw new WebFailure('LIVE_WEB_DENIED')
      } finally {
        expected = undefined
      }
    }
    const result = { page, check, close, paths, follow }
    await workspace?.observe(result)
    return result
  } catch (e) {
    await close()
    throw e
  }
}
