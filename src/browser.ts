import { chromium, type Browser, type Page } from 'playwright-core'
import {
  ensureVacant,
  layout,
  form,
  identifier,
  learned,
  localOrigin,
  pathName,
  type Capability,
} from './capability.js'

export function launch(headless = true) {
  return chromium.launch({
    channel: process.env.ANY2MCP_BROWSER === 'chromium' ? undefined : 'chrome',
    headless,
  })
}

export async function withPage<T>(
  browser: Browser,
  origin: string,
  path: string,
  execute: (page: Page) => Promise<T>,
  options: { allowHash?: boolean; allowPost?: (url: URL) => boolean } = {},
) {
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false })
  try {
    context.setDefaultTimeout(3500)
    await context.routeWebSocket('**/*', (socket) => socket.close())
    await context.route('**/*', async (route) => {
      const r = route.request()
      if (r.method() === 'POST' && options.allowPost && !options.allowPost(new URL(r.url())))
        return route.abort()
      if (new URL(r.url()).origin !== origin || !['GET', 'POST', 'HEAD'].includes(r.method()))
        return route.abort()
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: 5000 })
        if (response.status() >= 300 && response.status() < 400) return route.abort()
        await route.fulfill({ response })
      } catch {
        await route.abort().catch(() => {})
      }
    })
    const page = await context.newPage()
    const response = await page.goto(origin + path, {
      waitUntil: 'domcontentloaded',
      timeout: 8000,
    })
    if (
      !response?.ok() ||
      (options.allowHash ? page.url().split('#')[0] : page.url()) !== origin + path
    )
      throw new Error('Page unavailable or redirected')
    return await execute(page)
  } finally {
    await context.close().catch(() => {})
  }
}

async function observe(page: Page, filled = false) {
  await page.locator('form[aria-label]').waitFor({ state: 'visible' })
  await page.locator('output[aria-label]').waitFor({ state: 'attached' })
  const shape = await page.evaluate((filled) => {
    const forms = document.querySelectorAll('form')
    const results = document.querySelectorAll('output')
    const el = forms[0],
      result = results[0]
    if (!el || forms.length !== 1 || results.length !== 1 || !result || result.textContent?.trim())
      throw new Error('Expected a single form and an empty confirmation')
    const controls = Array.from(el.elements)
    const buttons = controls.filter(
      (c): c is HTMLButtonElement => c instanceof HTMLButtonElement && c.type === 'submit',
    )
    const button = buttons[0]
    const action = new URL(el.action)
    if (
      !button ||
      buttons.length !== 1 ||
      button.formNoValidate ||
      el.noValidate ||
      button.hasAttribute('formaction') ||
      button.hasAttribute('formmethod') ||
      action.origin !== location.origin ||
      action.href !== action.origin + action.pathname
    )
      throw new Error('Expected one submit button with native validation')
    const inputs = controls
      .filter((c) => c !== button && c !== result)
      .map((c) => {
        if (
          !(c instanceof HTMLInputElement) ||
          c.type !== 'text' ||
          c.disabled ||
          c.readOnly ||
          c.pattern ||
          (!filled && c.value) ||
          !c.labels?.length
        )
          throw new Error(
            'Only labelled, initially empty text fields without patterns are supported',
          )
        return {
          name: c.name,
          label: c.labels[0]!.textContent?.trim(),
          min: Math.max(1, c.minLength),
          max: c.maxLength < 0 ? 4096 : Math.min(4096, c.maxLength),
          required: c.required,
        }
      })
    if (inputs.some((i) => !i.required)) throw new Error('Expected required text fields')
    inputs.sort((a, b) => (a.name < b.name ? -1 : 1))
    return {
      action: action.pathname,
      method: el.method,
      labels: inputs.map((i) => i.label),
      form: el.getAttribute('aria-label'),
      button: button.innerText.trim(),
      output: result.getAttribute('aria-label'),
      inputs: inputs.map(({ name, min, max }) => ({ name, min, max })),
    }
  }, filled)
  const c = layout.parse({ ...shape, provider: 'form' })
  if (
    !(await page
      .getByRole('form', { name: c.form, exact: true })
      .getByRole('button', { name: c.button, exact: true })
      .isVisible())
  )
    throw new Error('Submit button must be unambiguous and visible')
  return c
}

async function confirmed(page: Page, output: string, expected: string, timeout: number) {
  if (!expected.trim()) throw new Error('Empty confirmation')
  await page.waitForFunction(
    ({ output, expected }) => {
      const results = document.querySelectorAll('output')
      const el = results[0]
      return (
        results.length === 1 &&
        el?.getAttribute('aria-label') === output &&
        el.textContent === expected
      )
    },
    { output, expected },
    { timeout },
  )
  if (!(await page.locator('output').isVisible())) throw new Error('Confirmation not visible')
}

type Demo = { url: string; name?: string; match?: string; directory?: string }
// The demo runs against the target once. No trace, DOM, typed values or browser profile is saved.
export async function teach(
  browser: Browser,
  demo: Demo,
  demonstrate?: (page: Page) => Promise<void>,
) {
  const u = new URL(demo.url)
  const origin = localOrigin.parse(u.origin),
    path = pathName.parse(u.pathname)
  if (u.href !== origin + path || u.hostname !== '127.0.0.1')
    throw new Error('Use a plain loopback form URL')
  return withPage(browser, origin, path, async (page) => {
    const shape = await observe(page)
    const name =
      demo.name ??
      shape.form
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
    if (!identifier.safeParse(name).success)
      throw new Error('Provide an ASCII tool identifier with --name')
    if (demo.directory) await ensureVacant(demo.directory, name)
    if (demo.match !== undefined) form.parse({ ...shape, match: demo.match })
    const handle = await page.locator('form').evaluateHandle((el) => ({
      submission: new Promise<Record<string, string>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Demonstration timed out')), 120000)
        el.addEventListener(
          'submit',
          (event) => {
            clearTimeout(timer)
            if (
              !event.isTrusted ||
              !(event instanceof SubmitEvent) ||
              !(event.submitter instanceof HTMLButtonElement)
            )
              return reject(new Error('Expected a button submission'))
            const inputs = Array.from((el as HTMLFormElement).elements).filter(
              (c): c is HTMLInputElement => c instanceof HTMLInputElement && c.type === 'text',
            )
            resolve(Object.fromEntries(inputs.map((c) => [c.name, c.value])))
          },
          { once: true, capture: true },
        )
      }),
    }))
    if (demonstrate) await demonstrate(page)
    else
      console.error(
        'Ready. Fill out ' +
          shape.form +
          ' with distinct values and submit once. This performs a real action.',
      )
    // Infer the field-to-confirmation link in the browser. Only the name crosses the boundary.
    const match = await handle.evaluate(async (h, requested) => {
      const fields = await h.submission
      const start = performance.now()
      while (performance.now() - start < 5000) {
        const result = document.querySelector('output')
        if (
          result?.textContent?.trim() &&
          result.getClientRects().length &&
          getComputedStyle(result).visibility === 'visible'
        ) {
          const matches = Object.keys(fields).filter(
            (key) => (!requested || key === requested) && fields[key] === result.textContent,
          )
          if (matches.length > 1)
            throw new Error(
              'Ambiguous confirmation. Provide --match or demonstrate distinct values.',
            )
          if (matches.length === 1) return matches[0]!
        }
        await new Promise((done) => setTimeout(done, 50))
      }
      throw new Error(
        'No visible confirmation matched a field. Check the application before repeating the demonstration.',
      )
    }, demo.match)
    const contract = form.parse({ ...shape, match })
    if (
      (await page.locator('output').getAttribute('aria-label')) !== contract.output ||
      page.url() !== origin + path
    )
      throw new Error('The confirmation changed identities')
    return learned({ name, origin, path, contract })
  })
}

export class ExecutionFailure extends Error {}
export async function submit(
  browser: Browser,
  tool: Capability,
  args: Record<string, string>,
  timeout = 3500,
) {
  const spec = tool.contract
  if (spec.provider !== 'form') throw new Error('Wrong provider')
  let attempted = false
  try {
    return await withPage(browser, tool.origin, tool.path, async (page) => {
      const { match, ...expected } = spec
      if (JSON.stringify(await observe(page)) !== JSON.stringify(expected))
        throw new Error('Form changed')
      const target = page.getByRole('form', { name: spec.form, exact: true })
      for (const field of spec.inputs) {
        const input = target.locator('input[name="' + field.name + '"]')
        const value = args[field.name]!
        if (!value.trim() || /[\r\n]/.test(value)) throw new Error('Invalid value')
        await input.fill(value)
        if ((await input.inputValue()) !== value) throw new Error('Input transformed')
      }
      if (
        JSON.stringify(await observe(page, true)) !== JSON.stringify(expected) ||
        page.url() !== tool.origin + tool.path ||
        (await page.locator('output').textContent()) ||
        !(await target.evaluate((f) => (f as HTMLFormElement).checkValidity()))
      )
        throw new Error('Invalid state')
      for (const field of spec.inputs) {
        if (
          (await target.locator('input[name="' + field.name + '"]').inputValue()) !==
          args[field.name]
        )
          throw new Error('Form transformed')
      }
      const button = target.getByRole('button', { name: spec.button, exact: true })
      await button.click({ trial: true })
      attempted = true
      await button.click()
      await confirmed(page, spec.output, args[match]!, timeout)
      return { confirmed: args[match]! }
    })
  } catch {
    throw new ExecutionFailure(
      attempted
        ? 'OUTCOME_UNKNOWN: submission attempted. Check the target before any retry.'
        : 'PRECONDITION_FAILED: form, constraints or input changed. Submission stopped.',
    )
  }
}
