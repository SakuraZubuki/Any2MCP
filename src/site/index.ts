import { createHash } from 'node:crypto'
import type { Page } from 'playwright-core'
import { identifier, localOrigin, pathName } from '../primitives.js'
import { cardKeys, identityHeading, privateFields } from '../table/keys.js'
import { inspectCards, type CardGroup } from '../table/cards.js'
import { inspectTable } from '../table/dom.js'
import { inferredTable, type TableContract } from '../table/index.js'
import { inventory, SiteFailure, withDocument } from './page.js'

type Tool = { name: string; origin: string; path: string; contract: TableContract }
type Descriptor = NonNullable<ReturnType<typeof inventory>['descriptors']>[number]
type TableReport =
  | {
      index: number
      status: 'skipped'
      reason: string
      choices?: Array<{ header: string; argv: string[] }>
    }
  | {
      index: number
      status: 'ready'
      tool: string
      caption: string | null
      rows: number
      key: string
      reason: string
      columns: TableContract['columns']
    }
type PageReport = {
  path: string
  status: 'inspected' | 'rejected'
  reason?: string
  tables: TableReport[]
  cards?: TableReport[]
  opportunities: { kind: string; count: number; argv: string[] }[]
}

function targets(urls: string[], prefix: string) {
  if (!identifier.safeParse(prefix).success || prefix.length > 24) throw new Error('SITE_PREFIX')
  if (!Array.isArray(urls) || !urls.length || urls.length > 8) throw new Error('SITE_URLS')
  const seen = new Set<string>()
  let first: string | undefined
  return urls.map((url) => {
    let target: URL
    try {
      target = new URL(url)
    } catch {
      throw new Error('SITE_TARGET')
    }
    const { origin, pathname: path } = target
    if (
      !localOrigin.safeParse(origin).success ||
      !pathName.safeParse(path).success ||
      (url !== origin && url !== origin + path)
    )
      throw new Error('SITE_TARGET')
    first ??= origin
    if (origin !== first) throw new Error('SITE_ORIGIN')
    if (seen.has(path)) throw new Error('SITE_DUPLICATE')
    seen.add(path)
    return { origin, path }
  })
}

function toolName(
  prefix: string,
  origin: string,
  path: string,
  caption: string | null,
  cards = false,
) {
  const slug = (caption || path)
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 25)
  const suffix = createHash('sha256')
    .update(JSON.stringify([origin, path, caption, ...(cards ? ['cards'] : [])]))
    .digest('hex')
    .slice(0, 10)
  return prefix + '_' + (slug || (cards ? 'cards' : 'table')) + '_' + suffix
}

async function inspect(
  page: Page,
  origin: string,
  path: string,
  prefix: string,
  table: Descriptor,
  tools: Tool[],
): Promise<TableReport> {
  const index = table.index + 1
  const skip = (reason: string): TableReport => ({ index, status: 'skipped', reason })
  if (table.error) return skip(table.error)
  const { caption, headings, rows } = table
  if (rows < 2) return skip('SITE_TOO_FEW_ROWS')
  if (!headings.length || headings.some((h) => !h || h.length > 120)) return skip('TABLE_HEADER')
  if (privateFields(caption, headings)) return skip('SITE_PRIVATE_FIELDS')
  const recognized = headings.filter(identityHeading)
  const keys: string[] = []
  // A duplicate ID does not justify silently switching to a coincidentally
  // unique price or description. Use a fallback only if no identity header exists.
  for (const key of recognized.length ? recognized : headings) {
    const checked = await page.evaluate(inspectTable, { caption, key })
    if ('error' in checked) {
      if (checked.error === 'TABLE_DUPLICATE_KEY' || checked.error === 'TABLE_KEY') continue
      return skip(checked.error ?? 'TABLE_STRUCTURE')
    }
    if (
      checked.caption !== caption ||
      JSON.stringify(checked.headings) !== JSON.stringify(headings)
    )
      return skip('TABLE_DRIFT')
    keys.push(key)
  }
  if (!keys.length) return skip('SITE_NO_UNIQUE_KEY')
  const name = toolName(prefix, origin, path, caption)
  const candidates = keys.map((header) => inferredTable(headings, caption, header))
  if (candidates.some((c) => !c.success)) return skip('TABLE_STRUCTURE')
  if (keys.length > 1)
    return {
      index,
      status: 'skipped',
      reason: 'SITE_AMBIGUOUS_KEY',
      choices: keys.map((header) => ({
        header,
        argv: [
          'node',
          'dist/cli.js',
          'learn-table',
          origin + path,
          '--name',
          name,
          '--key',
          header,
          ...(caption === null ? [] : ['--caption', caption]),
          '--tools',
          '<directory>',
        ],
      })),
    }
  const selected = candidates[0]!
  if (!selected.success) return skip('TABLE_STRUCTURE')
  const contract = selected.data
  tools.push({ origin, path, name, contract })
  return {
    index,
    status: 'ready',
    tool: name,
    caption,
    rows,
    key: contract.key,
    columns: contract.columns,
    reason: recognized.length ? 'IDENTIFIER_HEADER' : 'SOLE_UNIQUE_COLUMN',
  }
}

function cardReport(
  group: CardGroup,
  index: number,
  origin: string,
  path: string,
  prefix: string,
  tools: Tool[],
): TableReport {
  const skip = (reason: string): TableReport => ({ index, status: 'skipped', reason })
  if ('error' in group) return skip(group.error)
  const { caption, headings, rows, cards } = group
  if (privateFields(caption, headings)) return skip('SITE_PRIVATE_FIELDS')
  const keys = cardKeys(headings, group.unique)
  if (!keys.length) return skip('SITE_NO_UNIQUE_KEY')
  if (keys.length > 1) return skip('SITE_AMBIGUOUS_KEY')
  const candidate = inferredTable(headings, caption, keys[0]!, cards)
  if (!candidate.success) return skip('CARD_STRUCTURE')
  const name = toolName(prefix, origin, path, caption, true)
  const contract = candidate.data
  tools.push({ name, origin, path, contract })
  return {
    index,
    status: 'ready',
    tool: name,
    rows,
    caption,
    key: contract.key,
    columns: contract.columns,
    reason: headings.some(identityHeading) ? 'IDENTIFIER_HEADER' : 'SOLE_UNIQUE_COLUMN',
  }
}

export async function discoverSite(urls: string[], prefix: string) {
  const pages: PageReport[] = []
  const tools: Tool[] = []
  const list = targets(urls, prefix)
  const { launch } = await import('../browser.js')
  const browser = await launch().catch(() => {
    throw new Error('SITE_BROWSER')
  })
  try {
    for (const { origin, path } of list) {
      const url = origin + path
      const pending: Tool[] = []
      try {
        const report = await withDocument(browser, url, async (page): Promise<PageReport> => {
          const layout = await page.evaluate(inventory)
          if (layout.error) throw new SiteFailure(layout.error)
          const tables: TableReport[] = []
          for (const table of layout.descriptors)
            tables.push(await inspect(page, origin, path, prefix, table, pending))
          const groups = await page.evaluate(inspectCards, null)
          if (groups.some((group) => 'error' in group && group.error === 'CARD_GROUP_LIMIT'))
            throw new SiteFailure('CARD_GROUP_LIMIT')
          const cards = groups.map((group, i) =>
            cardReport(group, i + 1, origin, path, prefix, pending),
          )
          const opportunities: PageReport['opportunities'] = []
          const suggest = (kind: string, count: number, command: string) => {
            if (count)
              opportunities.push({
                kind,
                count,
                argv: [
                  'node',
                  'dist/cli.js',
                  command,
                  url,
                  '--name',
                  prefix + '_' + kind,
                  '--examples',
                  '<examples.json>',
                  '--tools',
                  '<directory>',
                ],
              })
          }
          suggest('search', layout.getForms, 'learn-search')
          suggest('widget', layout.buttons, 'learn-widget')
          return {
            path,
            status: 'inspected',
            tables,
            ...(cards.length ? { cards } : {}),
            opportunities,
          }
        })
        tools.push(...pending)
        pages.push(report)
      } catch (error) {
        pages.push({
          path,
          status: 'rejected',
          reason: error instanceof SiteFailure ? error.message : 'SITE_PAGE',
          tables: [],
          opportunities: [],
        })
      }
    }
  } finally {
    await browser.close().catch(() => {})
  }
  if (new Set(tools.map((t) => t.name)).size !== tools.length)
    throw new Error('SITE_NAME_COLLISION')
  const tables = pages.reduce((n, p) => n + p.tables.length, 0)
  const cards = pages.reduce((n, p) => n + (p.cards?.length ?? 0), 0)
  const rejected = pages.filter((p) => p.status === 'rejected').length
  const summary = {
    requested: pages.length,
    inspected: pages.length - rejected,
    rejected,
    tables,
    ...(cards ? { cards } : {}),
    generated: tools.length,
    skipped: tables + cards - tools.length,
  }
  return { tools, report: { origin: list[0]!.origin, summary, pages } }
}
