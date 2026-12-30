import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Page } from 'playwright-core'
import { localOrigin, pathName } from '../primitives.js'
import { inspect, selectors } from '../widget/dom.js'
import { fetchDocument, withPage, WidgetFailure } from '../widget/page.js'
import { runWidget, widgetContract } from '../widget/index.js'
import { record } from './record.js'

const rows = z
  .array(
    z.strictObject({
      values: z
        .array(z.string().regex(/^-?(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?$/))
        .min(1)
        .max(3),
      expected: z
        .string()
        .min(1)
        .max(32)
        .regex(
          /^-?\d{1,7}(?:\.\d{1,2})?(?: ?(?:units?|items?|kg|g|cm|m|pcs|%|件|个|盒|箱|千克|米))?$/i,
        ),
      button: z.int().min(0).max(3),
      output: z.int().min(0).max(3),
    }),
  )
  .length(3)
type Drive = (page: Page) => Promise<void>
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
function target(url: string) {
  try {
    const parsed = new URL(url)
    const origin = localOrigin.parse(parsed.origin)
    const path = pathName.parse(parsed.pathname)
    if (url === origin || url === origin + path) return { origin, path }
  } catch {}
  throw new Error('SHOW_TARGET')
}

async function collect(url: string, drive?: Drive) {
  const html = await fetchDocument(url)
  const { launch } = await import('../browser.js')
  const browser = await launch(!!drive)
  try {
    return await withPage(
      browser,
      { url, html },
      async (page) => {
        const preflight = await page.evaluate(record, { sel: selectors, probe: true })
        if (!('ready' in preflight)) throw new WidgetFailure('SHOW_SURFACE')
        const layout = await page.evaluate(inspect, selectors)
        const [result] = await Promise.all([
          page.evaluate(record, { sel: selectors, probe: false }),
          drive ? drive(page) : Promise.resolve(),
        ])
        if ('error' in result) throw new WidgetFailure(result.error)
        const checked = rows.safeParse('samples' in result ? result.samples : null)
        if (!checked.success) throw new WidgetFailure('SHOW_INCOMPLETE')
        return { layout, documentDigest: hash(html), samples: checked.data }
      },
      drive ? 15000 : 180000,
    )
  } finally {
    await browser.close().catch(() => {})
  }
}

async function capture(url: string, drive?: Drive) {
  const { origin, path } = target(url)
  const { layout, documentDigest, samples } = await collect(origin + path, drive).catch((e) => {
    if (e instanceof WidgetFailure && /^(SHOW|WIDGET)_[A-Z_]+$/.test(e.message))
      throw new Error(e.message)
    throw new Error('SHOW_CAPTURE')
  })
  const inputs = layout.fields.map((_, i) => ({ name: 'field' + (i + 1), min: 1, max: 256 }))
  const first = samples[0]!
  const route = { fields: inputs.map((_, i) => i), button: first.button, output: first.output }
  const contract = widgetContract.parse({
    provider: 'widget',
    documentDigest,
    layoutDigest: hash(JSON.stringify(layout)),
    route,
    training: 2,
    heldOut: 1,
    buttons: layout.labels.length,
    displays: layout.displays.length,
    candidates:
      (inputs.length === 3 ? 6 : inputs.length) * layout.labels.length * layout.displays.length,
    inputs,
    outputs: [{ name: 'result', min: 1, max: 4096 }],
  })
  // Replay only the demonstrated route on a fresh, fingerprint-checked page per row.
  // Never search other buttons or use the third sample to choose a route.
  for (const [i, sample] of samples.entries()) {
    if (
      sample.button !== route.button ||
      sample.output !== route.output ||
      sample.values.length !== inputs.length
    )
      throw new Error('SHOW_ROUTE')
    const input = Object.fromEntries(inputs.map(({ name }, index) => [name, sample.values[index]!]))
    const observed = await runWidget(origin, path, contract, input)
    if (observed.result !== sample.expected)
      throw new Error(i === 2 ? 'SHOW_HOLDOUT_FAILED' : 'SHOW_REPLAY')
  }
  return { origin, path, contract }
}

export function showWidget(url: string) {
  return capture(url)
}
// Only the in-process demo and tests provide a trusted Playwright driver.
// The CLI has no driver, selector, executable or recording-file option.
export function showHeadless(url: string, drive: Drive) {
  if (typeof drive !== 'function') throw new Error('SHOW_DRIVER')
  return capture(url, drive)
}
