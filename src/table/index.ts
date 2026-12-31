import { z } from 'zod'
import { field, identifier, label, localOrigin, pathName } from '../primitives.js'
import { inspectTable } from './dom.js'
import { cardLayout, inspectCards, type CardLayout } from './cards.js'
import { cardKeys, privateFields } from './keys.js'
import { withDocument } from '../site/page.js'
import {
  inferProjection,
  parseTableExamples,
  projection,
  readProjection,
  validProjection,
} from './examples.js'

const normalize = (value: string) => value.normalize('NFC').replace(/\s+/gu, ' ').trim()
const header = label.refine((s) => normalize(s) === s && !/[\p{Cc}\p{Cf}]/u.test(s))
const column = z.strictObject({ header, alias: identifier })

export function columnsFor(headings: string[], reserved: string[] = []) {
  const used = new Set<string>(reserved)
  return headings.map((header, i) => {
    const stem = header
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .slice(0, 55)
      .replace(/^_+|_+$/g, '')
    const base = identifier.safeParse(stem).success ? stem : 'column_' + (i + 1)
    let alias = base
    for (let suffix = 2; used.has(alias); suffix++) alias = base + '_' + suffix
    used.add(alias)
    return { header, alias }
  })
}
function shapes(columns: z.infer<typeof column>[], key: string, projected = false) {
  const input = { name: key, min: 1, max: 256 }
  return {
    inputs: [input],
    outputs: (projected ? columns.slice(1) : columns).map((c) =>
      c.alias === key ? input : { name: c.alias, min: 0, max: 4096 },
    ),
  }
}
export const tableContract = z
  .strictObject({
    provider: z.literal('table'),
    cards: cardLayout.optional(),
    projection: projection.optional(),
    caption: header.nullable(),
    key: identifier,
    columns: z.array(column).min(1).max(16),
    headings: z.array(header).min(1).max(16).optional(),
    inputs: z.array(field).length(1),
    outputs: z.array(field).min(1).max(16),
  })
  .refine((c) => {
    const headers = c.columns.map((i) => i.header)
    const expected = shapes(c.columns, c.key, !!c.projection)
    return (
      c.columns.some((i) => i.alias === c.key) &&
      (!c.cards || (!c.headings && headers.length >= 2 && !privateFields(c.caption, headers))) &&
      (!c.headings ||
        (c.headings.length === headers.length &&
          new Set(c.headings.map((v) => v.normalize('NFKC').toLowerCase())).size ===
            headers.length)) &&
      new Set(headers.map((v) => v.normalize('NFKC').toLowerCase())).size === headers.length &&
      (c.projection
        ? !c.cards &&
          !c.headings &&
          c.key === c.columns[0]?.alias &&
          validProjection(c.caption, c.columns, c.projection)
        : JSON.stringify(c.columns) === JSON.stringify(columnsFor(headers))) &&
      JSON.stringify(c.inputs) === JSON.stringify(expected.inputs) &&
      JSON.stringify(c.outputs) === JSON.stringify(expected.outputs)
    )
  }, 'Invalid table mapping')
export type TableContract = z.infer<typeof tableContract>

export function inferredTable(
  headings: string[],
  caption: string | null,
  keyHeader: string,
  cards?: CardLayout,
) {
  const columns = columnsFor(headings)
  const key = columns.find((column) => column.header === keyHeader)?.alias ?? ''
  return tableContract.safeParse({
    provider: 'table',
    caption,
    key,
    columns,
    ...shapes(columns, key),
    ...(cards ? { cards } : {}),
  })
}

// Static, local HTML only. Stylesheets affect visibility and must load successfully.
// The narrow network policy intentionally does not use the general form runner.
async function read(origin: string, path: string, filter: Parameters<typeof inspectTable>[0]) {
  const { launch, ExecutionFailure } = await import('../browser.js')
  if (!localOrigin.safeParse(origin).success || !pathName.safeParse(path).success)
    throw new ExecutionFailure('TABLE_TARGET')
  const target = origin + path
  const browser = await launch().catch(() => {
    throw new ExecutionFailure('TABLE_BROWSER')
  })
  try {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      serviceWorkers: 'block',
      acceptDownloads: false,
    })
    let documentRequested = false,
      failed = false
    await context.routeWebSocket('**/*', (socket) => socket.close())
    await context.route('**/*', async (route) => {
      const request = route.request()
      const isCSS = request.resourceType() === 'stylesheet'
      const isPage = request.resourceType() === 'document'
      if (!isCSS && !isPage) return route.abort()
      const url = new URL(request.url())
      if (
        (isPage && (documentRequested || url.href !== target)) ||
        url.origin !== origin ||
        url.username ||
        url.password ||
        request.method() !== 'GET'
      ) {
        failed = true
        return route.abort()
      }
      if (isPage) documentRequested = true
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: 4500 })
        const kind = (response.headers()['content-type'] ?? '').split(';')[0]?.trim().toLowerCase()
        if (!response.ok() || kind !== (isCSS ? 'text/css' : 'text/html')) {
          failed = true
          return route.abort()
        }
        await route.fulfill({ response })
      } catch {
        failed = true
        await route.abort().catch(() => {})
      }
    })
    const page = await context.newPage()
    const r = await page.goto(target, { waitUntil: 'load', timeout: 8000 })
    if (!r?.ok() || failed || page.url() !== target) throw new ExecutionFailure('TABLE_PAGE')
    const result = await page.evaluate(inspectTable, filter)
    if (failed || page.url() !== target) throw new ExecutionFailure('TABLE_PAGE')
    if ('error' in result) throw new ExecutionFailure(result.error)
    return result
  } catch (e) {
    if (e instanceof ExecutionFailure) throw e
    throw new ExecutionFailure('TABLE_PAGE')
  } finally {
    await browser.close().catch(() => {})
  }
}

export async function discoverTable(url: string, key: string, caption?: string) {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('TABLE_TARGET')
  }
  const { origin, pathname: path } = parsed
  if (url !== origin + path && url !== origin) throw new Error('TABLE_TARGET')
  const request = {
    key: normalize(key),
    caption: caption === undefined ? undefined : normalize(caption),
  }
  if (
    !header.safeParse(request.key).success ||
    !header.optional().safeParse(request.caption).success
  )
    throw new Error('TABLE_HEADER')
  const found = await read(origin, path, request)
  const spec = inferredTable(found.headings, found.caption, request.key)
  if (!spec.success) throw new Error('TABLE_STRUCTURE')
  return { origin, path, contract: spec.data }
}

export function describeTable(contract: TableContract) {
  if (contract.projection)
    return (
      'Look up one visible table row by exact ' +
      contract.key +
      '. Return only ' +
      contract.outputs.map((f) => f.name).join(', ') +
      '.'
    )
  return (
    (contract.cards
      ? 'Read one visible article card by exact '
      : 'Read one visible table row by exact ') +
    contract.key +
    '. Columns are ' +
    contract.columns.map((c) => c.alias).join(', ') +
    '.'
  )
}

export async function learnTableExamples(url: string, examples: unknown, expectedDigest?: string) {
  const { key, aliases, training, heldOut } = parseTableExamples(examples)
  const { origin, path, caption, columns, projection } = await inferProjection(
    url,
    {
      key,
      aliases,
      training,
    },
    expectedDigest,
  )
  const parsed = tableContract.safeParse({
    provider: 'table',
    caption,
    key,
    columns,
    projection,
    ...shapes(columns, key, true),
  })
  if (!parsed.success) throw new Error('TABLE_STRUCTURE')
  const contract = parsed.data
  // Freeze the sole explanation before a fresh, independent lookup. Never
  // search again if the final example or the underlying page disagrees.
  const observed = await runTable(origin, path, contract, heldOut.input, expectedDigest).catch(
    (error) => {
      if (
        expectedDigest !== undefined &&
        error instanceof Error &&
        error.message === 'TABLE_CHANGED'
      )
        throw error
      throw new Error('TABLE_HOLDOUT_FAILED')
    },
  )
  if (aliases.some((name) => observed[name] !== heldOut.output[name]))
    throw new Error('TABLE_HOLDOUT_FAILED')
  return { origin, path, contract }
}

async function readCard(
  origin: string,
  path: string,
  query: NonNullable<Parameters<typeof inspectCards>[0]>,
) {
  const { launch, ExecutionFailure } = await import('../browser.js')
  if (!localOrigin.safeParse(origin).success || !pathName.safeParse(path).success)
    throw new ExecutionFailure('CARD_TARGET')
  const browser = await launch().catch(() => {
    throw new ExecutionFailure('CARD_BROWSER')
  })
  try {
    const found = await withDocument(browser, origin + path, (page) =>
      page.evaluate(inspectCards, query),
    )
    const group = found[0]
    if (found.length !== 1 || !group) throw new ExecutionFailure('CARD_DRIFT')
    if ('error' in group) throw new ExecutionFailure(group.error)
    const keys = cardKeys(group.headings, group.unique)
    if (keys.length !== 1 || keys[0] !== query.key) throw new ExecutionFailure('CARD_DRIFT')
    if (!group.match) throw new ExecutionFailure('CARD_NOT_FOUND')
    return group.match
  } catch (error) {
    if (error instanceof ExecutionFailure) throw error
    throw new ExecutionFailure('CARD_PAGE')
  } finally {
    await browser.close().catch(() => {})
  }
}

export async function runTable(
  origin: string,
  path: string,
  contract: TableContract,
  input: Record<string, string>,
  expectedDigest?: string,
): Promise<Record<string, string>> {
  const { ExecutionFailure } = await import('../browser.js')
  const spec = tableContract.safeParse(contract)
  if (!spec.success) throw new ExecutionFailure('TABLE_STRUCTURE')
  const c = spec.data
  const parsed = z.strictObject({ [c.key]: z.string().min(1).max(256) }).safeParse(input)
  if (!parsed.success) throw new ExecutionFailure('TABLE_INPUT')
  const value = normalize(parsed.data[c.key]!)
  if (!value || /[\p{Cc}\p{Cf}]/u.test(value)) throw new ExecutionFailure('TABLE_INPUT')
  if (c.projection) return readProjection(origin, path, c, value, expectedDigest)
  const headings = c.headings ?? c.columns.map((i) => i.header)
  const key = headings[c.columns.findIndex((i) => i.alias === c.key)]!
  const filter = { key, caption: c.caption, headings, value }
  const match = c.cards
    ? await readCard(origin, path, { ...filter, cards: c.cards })
    : (await read(origin, path, filter)).match
  if (!match) throw new ExecutionFailure('TABLE_NOT_FOUND')
  return Object.fromEntries(c.columns.map(({ alias }, i) => [alias, match[i]!]))
}
