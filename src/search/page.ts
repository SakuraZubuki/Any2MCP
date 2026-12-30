import type { Browser, Page } from 'playwright-core'

export class SearchFailure extends Error {}

// One entry page followed by one exact native GET. The next document is not
// eligible until the caller has checked the visible form and its filled state.
export async function withSearchPage<T>(
  browser: Browser,
  origin: string,
  path: string,
  work: (
    page: Page,
    submit: (expected: string, click: () => Promise<void>) => Promise<void>,
  ) => Promise<T>,
) {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    serviceWorkers: 'block',
    acceptDownloads: false,
  })
  try {
    context.setDefaultTimeout(3500)
    const page = await context.newPage()
    let pending: string | null = origin + path
    let failed = false
    await context.routeWebSocket('**/*', (socket) => socket.close())
    await context.route('**/*', async (route) => {
      const req = route.request()
      const css = req.resourceType() === 'stylesheet'
      if (!css && req.resourceType() !== 'document') return route.abort()
      const url = new URL(req.url())
      if (
        req.method() !== 'GET' ||
        url.origin !== origin ||
        url.username ||
        url.password ||
        (!css &&
          (req.url() !== pending || req.frame() !== page.mainFrame() || !req.isNavigationRequest()))
      ) {
        failed = true
        return route.abort()
      }
      if (!css) pending = null
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: 4500 })
        const mime = response.headers()['content-type']?.split(';')[0]?.trim().toLowerCase()
        if (
          !response.ok() ||
          mime !== (css ? 'text/css' : 'text/html') ||
          response.headers()['refresh'] !== undefined
        ) {
          failed = true
          return route.abort()
        }
        await route.fulfill({ response })
      } catch {
        failed = true
        await route.abort().catch(() => {})
      }
    })
    let current = origin + path
    const check = () => {
      if (failed || pending !== null || page.url() !== current)
        throw new SearchFailure('SEARCH_PAGE')
    }
    await page.goto(current, { waitUntil: 'load', timeout: 8000 })
    check()
    const result = await work(page, async (expected, click) => {
      check()
      current = expected
      pending = expected
      await Promise.all([
        page.waitForURL((u) => u.href === expected, { waitUntil: 'load', timeout: 8000 }),
        click(),
      ])
      check()
    })
    check()
    return result
  } finally {
    await context.close().catch(() => {})
  }
}
