import type { Page } from 'playwright-core'
import { z } from 'zod'
import { learned, type Capability } from '../capability.js'
import { digest, row } from '../generate/project.js'
import { identifier } from '../primitives.js'
import { inventory, SiteFailure, withDocument } from '../site/page.js'
import { parseTableExamples, projectionTarget, sensitive } from '../table/examples.js'
import { learnTableExamples } from '../table/index.js'
import { inspect, selectors } from '../widget/dom.js'
import { discoverWidget, parseExamples, sensitiveWidgetField } from '../widget/index.js'
import { readStage } from '../wizard/dom.js'
import { prepareWizard } from '../wizard/index.js'

type Provider = 'table' | 'widget' | 'wizard'
type Sample = { input: Record<string, string>; output: Record<string, string> }
class WebFailure extends Error {}
function target(url: string) {
  try {
    const { origin, path } = projectionTarget(url)
    return origin + path
  } catch {
    throw new WebFailure('ADAPT_WEB_TARGET')
  }
}

// The page's own JS is disabled. Only trusted, fixed inspection functions
// examine this inert DOM; neither examples nor answers enter classification.
async function classify(page: Page): Promise<Provider> {
  const shape = await page.evaluate((sel) => {
    const active = (s: string) =>
      Array.from(document.querySelectorAll(s)).filter((e) => !e.closest('[hidden]')).length
    return {
      blocked: !!document.querySelector(
        'script[src],link,iframe,object,embed,img,video,audio,noscript,textarea,[contenteditable]',
      ),
      tables: document.querySelectorAll('table').length,
      fields: active(sel.inputs),
      buttons: active(sel.buttons),
      displays: active(sel.outputs),
      controls: !!document.querySelector([sel.inputs, sel.buttons, sel.outputs, 'form'].join(',')),
      hidden: Array.from(
        document.querySelectorAll([sel.inputs, sel.buttons, sel.outputs].join(',')),
      ).some((el) => el.closest('[hidden]')),
      inline:
        Array.from(document.scripts).some(
          (s) =>
            /^(?:|module|(?:text|application)\/javascript)$/i.test(s.type.trim()) &&
            s.textContent?.trim(),
        ) || !!document.querySelector('[onclick],[oninput],[onchange]'),
    }
  }, selectors)
  if (shape.blocked) throw new WebFailure('ADAPT_WEB_UNSUPPORTED')
  if (shape.tables) {
    if (shape.controls) throw new WebFailure('ADAPT_WEB_AMBIGUOUS')
    const { descriptors } = await page.evaluate(inventory)
    if (
      descriptors?.some(
        (t) =>
          !t.error && t.headings.length >= 2 && t.rows > 0 && !sensitive(t.caption, t.headings),
      )
    )
      return 'table'
  } else if (shape.buttons && shape.inline) {
    if (shape.displays && shape.hidden) throw new WebFailure('ADAPT_WEB_AMBIGUOUS')
    if (shape.fields && shape.displays) {
      const layout = await page.evaluate(inspect, selectors)
      if (!layout.fields.some((f) => sensitiveWidgetField(f.text))) return 'widget'
    } else if (!shape.displays) {
      const initial = await readStage(page)
      if (initial.buttons) return 'wizard'
    }
  }
  throw new WebFailure('ADAPT_WEB_UNSUPPORTED')
}

export async function previewWeb(
  url: string,
): Promise<{ provider: Provider; sourceDigest: string }> {
  const address = target(url)
  const { launch } = await import('../browser.js')
  const browser = await launch().catch(() => {
    throw new WebFailure('ADAPT_WEB_BROWSER')
  })
  try {
    let sourceDigest = ''
    const provider = await withDocument(browser, address, classify, (value) => {
      sourceDigest = value
    })
    return Object.freeze({ provider, sourceDigest })
  } catch (error) {
    if (error instanceof WebFailure) throw error
    throw new WebFailure(
      error instanceof SiteFailure ? 'ADAPT_WEB_DOCUMENT' : 'ADAPT_WEB_UNSUPPORTED',
    )
  } finally {
    await browser.close().catch(() => {})
  }
}

const samples = z
  .array(z.strictObject({ input: row, output: row }))
  .min(3)
  .max(8)

export function prepareWeb(
  url: string,
  name: string,
  examples: Sample[],
  preview: Awaited<ReturnType<typeof previewWeb>>,
): () => Promise<Capability> {
  const address = target(url)
  const { provider, sourceDigest } = preview
  if (
    !digest.safeParse(sourceDigest).success ||
    !identifier.safeParse(name).success ||
    !['widget', 'wizard', 'table'].includes(provider)
  )
    throw new WebFailure('ADAPT_WEB_TARGET')
  const parsed = samples.safeParse(examples)
  if (!parsed.success) throw new WebFailure('ADAPT_EXAMPLES')
  const rows = parsed.data
  const input = Object.keys(rows[0]!.input),
    output = Object.keys(rows[0]!.output)
  if (
    sensitive(null, [...input, ...output]) ||
    rows.some(
      (r) =>
        Object.keys(r.input).length !== input.length ||
        Object.keys(r.output).length !== output.length ||
        input.some((k) => !Object.hasOwn(r.input, k)) ||
        output.some((k) => !Object.hasOwn(r.output, k)),
    )
  )
    throw new WebFailure('ADAPT_EXAMPLES')
  let execute: () => Promise<Capability>
  if (provider === 'table') {
    if (input.length !== 1) throw new WebFailure('ADAPT_WEB_SHAPE')
    const tableRows = rows.map((r) => ({ input: { key: r.input[input[0]!]! }, output: r.output }))
    parseTableExamples(tableRows)
    execute = async () =>
      learned({ name, ...(await learnTableExamples(address, tableRows, sourceDigest)) })
  } else {
    if (rows.length > 7) throw new WebFailure('ADAPT_EXAMPLES')
    if (output.length !== 1) throw new WebFailure('ADAPT_WEB_SHAPE')
    const pairs = rows.map((r) => ({ input: r.input, expected: r.output[output[0]!]! }))
    const cases = { training: pairs.slice(0, -1), heldOut: pairs.slice(-1) }
    if (provider === 'wizard') {
      const discover = prepareWizard(address, cases, sourceDigest)
      execute = async () => learned({ name, ...(await discover()) })
    } else {
      parseExamples(cases)
      execute = async () =>
        learned({
          name,
          ...(await discoverWidget(address, { examples: cases, expectedDigest: sourceDigest })),
        })
    }
  }
  return async () => {
    try {
      return await execute()
    } catch (error) {
      if (
        error instanceof Error &&
        ['TABLE_CHANGED', 'WIDGET_CHANGED', 'WIZARD_CHANGED'].includes(error.message)
      )
        throw new WebFailure('ADAPT_WEB_CHANGED')
      throw error
    }
  }
}

export async function learnWeb(...args: Parameters<typeof prepareWeb>) {
  return prepareWeb(...args)()
}
