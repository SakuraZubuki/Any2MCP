import { isDeepStrictEqual as same } from 'node:util'
import type { Page } from 'playwright-core'
import { launch } from '../browser.js'
import { observeSearch } from '../search/dom.js'
import { searchContract, type SearchContract } from '../search/index.js'
import { withSearchPage } from '../search/page.js'
import { inspectTable } from '../table/dom.js'
import { tableContract, type TableContract } from '../table/index.js'
import { RepairFailure, type Web, type Values } from './evidence.js'

// Keep the stable public columns even when the visible titles change. An
// installation that reverts to its original UI no longer needs an override.
function titles(c: Web, headings: string[]) {
  if (headings.length !== c.columns.length) throw new RepairFailure('STRUCTURE_CHANGED')
  if (new Set(headings.map((s) => s.normalize('NFKC').toLowerCase())).size !== headings.length)
    throw new RepairFailure('AMBIGUOUS')
  const { headings: _, ...original } = c
  if (
    same(
      headings,
      c.columns.map((col) => col.header),
    )
  )
    return original
  return { ...original, headings }
}

async function table(page: Page, c: TableContract, input: Values) {
  // A renamed caption alone must never choose among multiple visible tables.
  // Revalidate the entire visible table with the standard reader before use.
  const names = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('table')).filter(
      (e) =>
        !e.closest('[hidden],[inert],[aria-hidden="true" i]') &&
        e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
    )
    if (nodes.length !== 1) return null
    const header = nodes[0]!.rows[0]
    return header && header.cells.length <= 16
      ? Array.from(header.cells, (cell) =>
          cell.innerText.normalize('NFC').replace(/\s+/gu, ' ').trim(),
        )
      : []
  })
  if (!names) throw new RepairFailure('AMBIGUOUS')
  const old = titles(c, names)
  const key = names[c.columns.findIndex((col) => col.alias === c.key)]!
  const result = await page.evaluate(inspectTable, { key, value: input[c.key] })
  if ('error' in result) {
    if (result.error === 'TABLE_DUPLICATE_KEY') throw new RepairFailure('AMBIGUOUS')
    throw new RepairFailure('TABLE_UNVERIFIED')
  }
  if (!same(result.headings, names) || !result.match) throw new RepairFailure('TABLE_UNVERIFIED')
  return tableContract.parse({ ...old, caption: result.caption })
}

type Submit = (url: string, click: () => Promise<void>) => Promise<void>
async function search(
  page: Page,
  submit: Submit,
  origin: string,
  c: SearchContract,
  input: Values,
) {
  const first = await page.evaluate(observeSearch, { phase: 'form' as const })
  if (first.kind !== 'form') {
    if (first.kind === 'error' && first.code === 'SEARCH_ACTION')
      throw new RepairFailure('TARGET_CHANGED')
    if (first.kind === 'error' && first.code === 'SEARCH_FORM') throw new RepairFailure('AMBIGUOUS')
    throw new RepairFailure('FORM_UNVERIFIED')
  }
  const { action, inputs, types, required, button, labels, form } = first.shape
  if (action !== c.action) throw new RepairFailure('TARGET_CHANGED')
  if (!same(inputs, c.inputs) || !same(types, c.types) || !same(required, c.required))
    throw new RepairFailure('STRUCTURE_CHANGED')
  // Only the original names and original GET target are used, even if the page
  // advertises something else. The page guard checks the complete request URL.
  const node = page.locator('form').nth(first.index)
  const query = new URLSearchParams()
  for (const { name } of c.inputs) {
    await node.locator('input[name="' + name + '"]').fill(input[name]!)
    query.append(name, input[name]!)
  }
  const filled = await page.evaluate(observeSearch, { phase: 'form' as const, filled: input })
  if (!same(first, filled)) throw new RepairFailure('FORM_UNVERIFIED')
  await submit(origin + c.action + '?' + query.toString(), () =>
    node.locator('button,input[type=submit i]').click(),
  )
  const results = await page.evaluate(observeSearch, { phase: 'results' as const })
  if (results.kind !== 'results') throw new RepairFailure('RESULTS_UNVERIFIED')
  return searchContract.parse({
    ...titles(c, results.headings),
    form,
    button,
    labels,
    caption: results.caption,
  })
}

export async function observe(origin: string, path: string, c: Web, input: Values) {
  const browser = await launch()
  try {
    return await withSearchPage(browser, origin, path, async (page, submit) =>
      c.provider === 'table' ? table(page, c, input) : search(page, submit, origin, c, input),
    )
  } finally {
    await browser.close().catch(() => {})
  }
}
