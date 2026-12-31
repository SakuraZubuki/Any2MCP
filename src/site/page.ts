import { createHash } from 'node:crypto'
import type { Browser, Page } from 'playwright-core'
import { fetchDocument } from '../widget/page.js'

export class SiteFailure extends Error {}

// Fetch precisely the approved HTML once, never linked assets. The page is a
// script-disabled offline rendering. A missing stylesheet could reveal hidden
// rows, so decline pages which require one rather than approximating visibility.
export async function withDocument<T>(
  browser: Browser,
  url: string,
  read: (page: Page) => Promise<T>,
  checkDocument?: (digest: string) => void | Promise<void>,
) {
  const html = await fetchDocument(url).catch(() => {
    throw new SiteFailure('SITE_DOCUMENT')
  })
  if (checkDocument) await checkDocument(createHash('sha256').update(html).digest('hex'))
  const context = await browser.newContext({
    javaScriptEnabled: false,
    offline: true,
    serviceWorkers: 'block',
    acceptDownloads: false,
  })
  try {
    const page = await context.newPage()
    let loaded = false
    let changed = false
    page.on('frameattached', () => {
      changed = true
    })
    context.on('page', () => {
      changed = true
    })
    await context.routeWebSocket('**/*', (socket) => socket.close())
    await context.route('**/*', async (route) => {
      const r = route.request()
      if (
        loaded ||
        r.url() !== url ||
        r.method() !== 'GET' ||
        !r.isNavigationRequest() ||
        r.frame() !== page.mainFrame()
      ) {
        if (r.resourceType() === 'document' || r.resourceType() === 'stylesheet') changed = true
        return route.abort()
      }
      loaded = true
      await route.fulfill({
        status: 200,
        body: html,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; sandbox",
          'X-DNS-Prefetch-Control': 'off',
          'Referrer-Policy': 'no-referrer',
        },
      })
    })
    const check = () => {
      if (!loaded || changed || page.url() !== url) throw new SiteFailure('SITE_NAVIGATION')
    }
    await page.goto(url, { waitUntil: 'load', timeout: 5000 })
    check()
    const problem = await page.evaluate(() => {
      if (document.querySelector('base,meta[http-equiv="refresh" i],iframe,frame,object,embed'))
        return 'SITE_NAVIGATION'
      if (
        document.querySelector('link[rel~="stylesheet" i]') ||
        Array.from(document.styleSheets).some((sheet) =>
          Array.from(sheet.cssRules).some((rule) => rule instanceof CSSImportRule),
        )
      )
        return 'SITE_STYLESHEET'
      return null
    })
    if (problem) throw new SiteFailure(problem)
    const result = await read(page)
    check()
    return result
  } finally {
    await context.close().catch(() => {})
  }
}

// Discovery takes only visible table coordinates and counts. Cell values
// remain in the page and are checked later by the same probe used at runtime.
export function inventory() {
  const text = (el: HTMLElement) => el.innerText.normalize('NFC').replace(/\s+/gu, ' ').trim()
  const visible = (el: HTMLElement) => {
    if (
      el.closest('[hidden],[inert],[aria-hidden="true" i],noscript') ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      !el.getClientRects().length
    )
      return false
    const css = getComputedStyle(el)
    if ([css.color, css.webkitTextFillColor].some((c) => /^rgba\(.*?, 0\)$/.test(c))) return false
    for (let p: HTMLElement | null = el; p; p = p.parentElement) {
      const style = getComputedStyle(p)
      const rect = p.getBoundingClientRect()
      if (
        style.clipPath !== 'none' ||
        style.clip !== 'auto' ||
        style.fontSize === '0px' ||
        (rect.width > 0 && rect.right <= 0) ||
        (rect.height > 0 && rect.bottom <= 0)
      )
        return false
    }
    return true
  }
  const tables = Array.from(document.querySelectorAll('table')).filter(
    (t) => !t.parentElement?.closest('table') && visible(t),
  )
  if (tables.length > 12) return { error: 'SITE_TABLE_LIMIT' as const }
  const descriptors = tables.map((table, index) => {
    const header = table.rows[0]
    if (
      !header ||
      !visible(header) ||
      header.cells.length > 16 ||
      [...header.cells].some((cell) => cell.tagName !== 'TH' || !visible(cell))
    )
      return { index, error: 'TABLE_HEADER' as const }
    if (table.rows.length > 1001) return { index, error: 'TABLE_LIMIT' as const }
    if (table.caption && !visible(table.caption)) return { index, error: 'TABLE_CAPTION' as const }
    const caption = table.caption ? text(table.caption) : null
    if (!caption && tables.length > 1) return { index, error: 'TABLE_SELECTION' as const }
    const headings = Array.from(header.cells, text)
    const rows = [...table.rows].slice(1).filter(visible).length
    return { index, caption, headings, rows }
  })

  // Hints refer only to the current page. No action URL, link, input name,
  // default value, button text, or DOM fragment is returned or followed.
  const controls = Array.from(document.querySelectorAll('input'))
  const privateFields = controls.some(
    (el) =>
      !['text', 'search', 'number', 'submit', 'button'].includes(el.type) ||
      !['', 'off', 'on'].includes(el.autocomplete) ||
      /passw|password|secret|auth|token|credential|login|session|e.?mail|user.?name|api.?key|phone|otp|密码|令牌|登录|账号|凭据|邮箱|验证码|密钥|电话/i.test(
        [
          el.name,
          el.id,
          el.title,
          el.placeholder,
          el.getAttribute('aria-label'),
          ...Array.from(el.labels ?? [], text),
        ]
          .join(' ')
          .normalize('NFKC'),
      ),
  )
  const getForms = privateFields
    ? 0
    : Array.from(document.forms).filter((form) => {
        if (
          !visible(form) ||
          form.method !== 'get' ||
          (form.getAttribute('method') ?? 'get').toLowerCase() !== 'get' ||
          form.target ||
          form.querySelector('[formaction],[formmethod],textarea,select')
        )
          return false
        if (typeof form.action !== 'string' || !URL.canParse(form.action)) return false
        const dest = new URL(form.action)
        return (
          dest.origin === location.origin &&
          dest.href === dest.origin + dest.pathname &&
          dest.pathname !== location.pathname &&
          form.querySelector('input[type="text" i],input[type="search" i],input:not([type])') !==
            null &&
          [...form.querySelectorAll('input')].every((el) => visible(el) && !el.disabled)
        )
      }).length
  const widgetResult = document.querySelector<HTMLElement>(
    'output,[role="status"],[data-result],[aria-live]',
  )
  const buttons =
    privateFields ||
    !widgetResult ||
    !visible(widgetResult) ||
    !controls.some((el) => !el.form && visible(el) && !el.disabled)
      ? 0
      : [...document.querySelectorAll('button')].filter((b) => !b.form && !b.disabled && visible(b))
          .length
  return { descriptors, getForms, buttons }
}
