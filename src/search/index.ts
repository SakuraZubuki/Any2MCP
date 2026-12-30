import { z } from 'zod'
import type { Browser } from 'playwright-core'
import { field, identifier, label, localOrigin, pathName } from '../primitives.js'
import { columnsFor } from '../table/index.js'
import { observeSearch } from './dom.js'
import { SearchFailure, withSearchPage } from './page.js'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const title = label.refine(
  (v) => !/[\p{Cc}\p{Cf}]/u.test(v) && v === v.normalize('NFC').replace(/\s+/gu, ' '),
)
const formShape = z
  .strictObject({
    form: title.nullable(),
    action: pathName,
    button: title,
    inputs: z.array(field).min(1).max(4),
    labels: z.array(title).min(1).max(4),
    types: z
      .array(z.enum(['text', 'search']))
      .min(1)
      .max(4),
    required: z.array(z.boolean()).min(1).max(4),
  })
  .refine(
    (c) =>
      c.inputs.length === c.labels.length &&
      c.inputs.length === c.types.length &&
      c.inputs.length === c.required.length &&
      new Set(c.inputs.map((i) => i.name)).size === c.inputs.length &&
      new Set(c.labels).size === c.labels.length &&
      c.inputs.every((i) => i.min >= 1 && i.max <= 256),
  )
const column = z.strictObject({ header: title, alias: identifier })
const aliases = (headers: string[]) => columnsFor(headers, ['count', 'rows'])
function outputs(columns: z.infer<typeof column>[]) {
  return [
    { name: 'count', min: 1, max: 2 },
    { name: 'rows', min: 2, max: 4096 },
    ...columns.map((c) => ({ name: c.alias, min: 0, max: 1024 })),
  ]
}
export const searchContract = formShape
  .safeExtend({
    provider: z.literal('search'),
    caption: title,
    columns: z.array(column).min(1).max(14),
    headings: z.array(title).min(1).max(14).optional(),
    outputs: z.array(field).min(3).max(16),
  })
  .refine((c) => {
    const headers = c.columns.map((v) => v.header)
    return (
      (!c.headings ||
        (c.headings.length === headers.length &&
          new Set(c.headings.map((v) => v.normalize('NFKC').toLowerCase())).size ===
            headers.length)) &&
      new Set(headers.map((v) => v.normalize('NFKC').toLowerCase())).size === headers.length &&
      same(c.columns, aliases(headers)) &&
      same(c.outputs, outputs(c.columns))
    )
  })
export type SearchContract = z.infer<typeof searchContract>
type Input = Record<string, string>
type Options = { examples: Input[]; form?: string }

function validate(input: Input, fields: SearchContract['inputs']) {
  const schema = z.strictObject(
    Object.fromEntries(
      fields.map((f) => [
        f.name,
        z
          .string()
          .min(f.min)
          .max(f.max)
          .refine((s) => s === s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s)),
      ]),
    ),
  )
  if (!schema.safeParse(input).success) throw new SearchFailure('SEARCH_INPUT')
}
function data(rows: string[][], columns: SearchContract['columns']): Input {
  const records = rows.map((cells) =>
    Object.fromEntries(columns.map((c, i) => [c.alias, cells[i]!])),
  )
  const json = JSON.stringify(records)
  if (json.length > 4096) throw new SearchFailure('SEARCH_LIMIT')
  return {
    count: String(records.length),
    rows: json,
    ...Object.fromEntries(
      columns.map((c) => [c.alias, records.length === 1 ? records[0]![c.alias]! : '']),
    ),
  }
}

async function observe(
  browser: Browser,
  origin: string,
  path: string,
  input: Input,
  form?: string | null,
  expected?: SearchContract,
  examples?: Input[],
) {
  return withSearchPage(browser, origin, path, async (page, submit) => {
    const before = await page.evaluate(observeSearch, { phase: 'form' as const, label: form })
    if (before.kind !== 'form')
      throw new SearchFailure(before.kind === 'error' ? before.code : 'SEARCH_FORM')
    const parsed = formShape.safeParse(before.shape)
    if (!parsed.success) throw new SearchFailure('SEARCH_FORM')
    const shape = parsed.data
    if (expected) {
      const { provider, caption, columns, headings, outputs, ...initial } = expected
      if (!same(shape, initial)) throw new SearchFailure('SEARCH_FORM_DRIFT')
    }
    for (const item of examples ?? [input]) validate(item, shape.inputs)
    const formNode = page.locator('form').nth(before.index)
    const params = new URLSearchParams()
    for (const { name } of shape.inputs) {
      await formNode.locator('input[name="' + name + '"]').fill(input[name]!)
      params.append(name, input[name]!)
    }
    const filled = await page.evaluate(observeSearch, {
      phase: 'form' as const,
      label: form,
      filled: input,
    })
    if (!same(before, filled)) throw new SearchFailure('SEARCH_FORM_DRIFT')
    await submit(origin + shape.action + '?' + params.toString(), () =>
      formNode.locator('button,input[type=submit i]').click(),
    )
    const result = await page.evaluate(observeSearch, { phase: 'results' as const })
    if (result.kind !== 'results')
      throw new SearchFailure(result.kind === 'error' ? result.code : 'SEARCH_RESULTS')
    const columns = expected?.headings ? expected.columns : aliases(result.headings)
    const spec = searchContract.safeParse({
      provider: 'search',
      ...shape,
      caption: result.caption,
      ...(expected?.headings ? { headings: result.headings } : {}),
      columns,
      outputs: outputs(columns),
    })
    if (!spec.success) throw new SearchFailure('SEARCH_RESULTS')
    if (expected && !same(spec.data, expected)) throw new SearchFailure('SEARCH_RESULT_DRIFT')
    return { contract: spec.data, output: data(result.rows, columns) }
  })
}

async function isolated<T>(work: (browser: Browser) => Promise<T>): Promise<T> {
  const { launch, ExecutionFailure } = await import('../browser.js')
  const browser = await launch().catch(() => {
    throw new ExecutionFailure('SEARCH_BROWSER')
  })
  try {
    return await work(browser)
  } catch (e) {
    throw new ExecutionFailure(e instanceof SearchFailure ? e.message : 'SEARCH_PAGE')
  } finally {
    await browser.close().catch(() => {})
  }
}

export async function discoverSearch(url: string, options: Options) {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('SEARCH_TARGET')
  }
  const { origin, pathname: path } = parsed
  if (
    (url !== origin && url !== origin + path) ||
    !localOrigin.safeParse(origin).success ||
    !pathName.safeParse(path).success
  )
    throw new Error('SEARCH_TARGET')
  const opts = z
    .strictObject({
      examples: z.array(z.record(identifier, z.string().min(1).max(256))).length(2),
      form: title.optional(),
    })
    .safeParse(options)
  if (!opts.success) throw new Error('SEARCH_EXAMPLES')
  const { examples, form } = opts.data
  const first = examples[0]!,
    second = examples[1]!
  if (
    !Object.keys(first).length ||
    !same(Object.keys(first).sort(), Object.keys(second).sort()) ||
    !Object.keys(first).some((k) => first[k] !== second[k])
  )
    throw new Error('SEARCH_EXAMPLES')
  return isolated(async (browser) => {
    const a = await observe(browser, origin, path, first, form, undefined, examples)
    const b = await observe(browser, origin, path, second, form, a.contract)
    if (a.output.rows === b.output.rows) throw new SearchFailure('SEARCH_UNVERIFIED')
    return { origin, path, contract: a.contract }
  })
}

export function describeSearch(c: SearchContract) {
  return (
    'Search a local site using a native GET form. Returns count and rows (a JSON array string). ' +
    'Only a single match fills ' +
    c.columns.map((c) => c.alias).join(', ') +
    '.'
  )
}

export async function runSearch(
  origin: string,
  path: string,
  contract: SearchContract,
  input: Input,
): Promise<Input> {
  const { ExecutionFailure } = await import('../browser.js')
  if (!localOrigin.safeParse(origin).success || !pathName.safeParse(path).success)
    throw new ExecutionFailure('SEARCH_TARGET')
  const spec = searchContract.safeParse(contract)
  if (!spec.success || spec.data.action === path) throw new ExecutionFailure('SEARCH_CONTRACT')
  try {
    validate(input, spec.data.inputs)
  } catch {
    throw new ExecutionFailure('SEARCH_INPUT')
  }
  return isolated(
    async (browser) =>
      (await observe(browser, origin, path, input, spec.data.form, spec.data)).output,
  )
}
