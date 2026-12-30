import { isDeepStrictEqual } from 'node:util'
import { capability, learned, type Capability } from '../capability.js'
import { fetchDocument, withPage, WidgetFailure } from '../widget/page.js'
import { hash, observe, pin } from './identity.js'

function permutation(before: string[], after: string[]) {
  const indexes = before.map((id) => after.indexOf(id))
  if (
    before.length !== after.length ||
    new Set(after).size !== after.length ||
    indexes.includes(-1)
  )
    throw new Error('SHOW_IDENTITY_CHANGED')
  return indexes
}

// A candidate only. No fill, click, route search, persistence or verification
// takes place here. The caller must independently replay before publication.
export async function relocateWidget(old: Capability): Promise<Capability> {
  const checked = capability.safeParse(old)
  if (!checked.success) throw new Error('SHOW_INVALID_REVISION')
  const { name, origin, path, contract } = checked.data
  const url = origin + path
  if (
    contract.provider !== 'widget' ||
    !contract.recorded ||
    contract.recorded.target !== hash(url)
  )
    throw new Error('SHOW_NOT_RECORDED')
  const previous = contract.recorded
  const html = await fetchDocument(url).catch(() => {
    throw new Error('SHOW_DOCUMENT')
  })
  const documentDigest = hash(html)
  if (contract.documentDigest === documentDigest) throw new Error('SHOW_UNCHANGED')
  const { launch } = await import('../browser.js')
  const browser = await launch().catch(() => {
    throw new Error('SHOW_BROWSER')
  })
  try {
    const { layout, ids } = await withPage(browser, { url, html }, async (page) => {
      const first = await observe(page)
      if (!first.ids) throw new WidgetFailure('SHOW_IDENTITY_MISSING')
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      )
      if (!isDeepStrictEqual(first, await observe(page))) throw new WidgetFailure('SHOW_UNSTABLE')
      return { layout: first.layout, ids: first.ids }
    })
    const fields = permutation(previous.fields, ids.fields)
    const buttons = permutation(previous.buttons, ids.buttons)
    const displays = permutation(previous.displays, ids.displays)
    const route = {
      fields: contract.route.fields.map((index) => fields[index]!),
      button: buttons[contract.route.button]!,
      output: displays[contract.route.output]!,
    }
    const base = { documentDigest, layoutDigest: hash(JSON.stringify(layout)), route }
    return learned({
      name,
      origin,
      path,
      contract: { ...contract, ...base, recorded: pin(url, base, ids) },
    })
  } catch (error) {
    if (error instanceof Error && /^SHOW_[A-Z_]+$/.test(error.message)) throw error
    throw new Error('SHOW_RELOCATION_FAILED')
  } finally {
    await browser.close().catch(() => {})
  }
}
