import { createHash } from 'node:crypto'
import type { Page } from 'playwright-core'
import { z } from 'zod'
import { identifier, localOrigin, pathName } from '../primitives.js'
import { inventory, withDocument } from '../site/page.js'
import { inspectTable } from './dom.js'
import { privateFields } from './keys.js'
import type { TableContract } from './index.js'

const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const digest = z.string().regex(/^[0-9a-f]{64}$/)
export const projection = z.strictObject({
  training: z.int().min(2).max(11),
  heldOut: z.literal(1),
  width: z.int().min(2).max(16),
  positions: z.array(z.int().min(0).max(15)).min(2).max(16),
  target: digest,
  schemaDigest: digest,
  binding: digest,
})
type Projection = z.infer<typeof projection>
type Column = { header: string; alias: string }
function binding(caption: string | null, columns: Column[], p: Omit<Projection, 'binding'>) {
  return hash([
    'table-examples-v1',
    ...(p.training === 2 ? [] : [p.training]),
    p.target,
    caption,
    p.schemaDigest,
    p.width,
    p.positions,
    columns.map((c) => [c.header, c.alias]),
  ])
}
export function sensitive(caption: string | null, fields: string[]) {
  return (
    privateFields(caption, fields) ||
    [caption ?? '', ...fields].some((s) =>
      /passcode|token|credential|e.?mail|phone|telephone|credit.?card|cookie|ssn|passport|user.?name|login|address|password|密码|口令|凭据|邮箱|账号|身份证|电话|手机|地址|银行卡|卡号|登录|验证码/i.test(
        s.normalize('NFKC'),
      ),
    )
  )
}
function validNames(names: string[]) {
  return new Set(names.map((s) => s.toLowerCase())).size === names.length && !sensitive(null, names)
}
export function validProjection(caption: string | null, columns: Column[], p: Projection) {
  return (
    p.positions.length === columns.length &&
    new Set(p.positions).size === columns.length &&
    p.positions.every((i) => i < p.width) &&
    validNames(columns.map((c) => c.alias)) &&
    !sensitive(
      caption,
      columns.map((c) => c.header),
    ) &&
    p.binding === binding(caption, columns, p)
  )
}

const text = (max: number) =>
  z
    .string()
    .max(max)
    .transform((s) => s.normalize('NFC').replace(/\s+/gu, ' ').trim())
    .refine((s) => !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s))
const row = (max: number) =>
  z.preprocess(
    (v) => (v && typeof v === 'object' && Object.hasOwn(v, '__proto__') ? null : v),
    z.record(identifier, text(max)),
  )
const samples = z
  .array(z.strictObject({ input: row(256), output: row(4096) }))
  .min(3)
  .max(12)
export function parseTableExamples(raw: unknown) {
  const parsed = samples.safeParse(raw)
  if (!parsed.success) throw new Error('TABLE_EXAMPLES')
  const data = parsed.data
  const [key] = Object.keys(data[0]!.input)
  const aliases = Object.keys(data[0]!.output)
  if (
    !key ||
    !aliases.length ||
    aliases.length > 15 ||
    !validNames([key, ...aliases]) ||
    data.some(
      ({ input, output }) =>
        Object.keys(input).length !== 1 ||
        !input[key] ||
        Object.keys(output).length !== aliases.length ||
        aliases.some((a) => !Object.hasOwn(output, a)),
    ) ||
    new Set(data.map((s) => s.input[key])).size !== data.length
  )
    throw new Error('TABLE_EXAMPLES')
  return {
    key,
    aliases,
    training: data
      .slice(0, -1)
      .map((s) => ({ key: s.input[key]!, output: aliases.map((a) => s.output[a]!) })),
    heldOut: data.at(-1)!,
  }
}

export class Failure extends Error {}
export async function render<T>(
  url: string,
  work: (page: Page) => Promise<T>,
  expectedDigest?: string,
) {
  const { launch, ExecutionFailure } = await import('../browser.js')
  const browser = await launch().catch(() => {
    throw new ExecutionFailure('TABLE_BROWSER')
  })
  try {
    return await withDocument(
      browser,
      url,
      work,
      expectedDigest === undefined
        ? undefined
        : (digest) => {
            if (digest !== expectedDigest) throw new Failure('TABLE_CHANGED')
          },
    )
  } catch (error) {
    throw new ExecutionFailure(error instanceof Failure ? error.message : 'TABLE_PAGE')
  } finally {
    await browser.close().catch(() => {})
  }
}
async function tables(page: Page) {
  const surface = await page.evaluate(inventory)
  if (!surface.descriptors) throw new Failure('TABLE_LIMIT')
  return surface.descriptors.filter((table) => !table.error)
}

// Each alias specifies one exact training vector. Its matching columns form
// either the same set as another alias's, or a disjoint set. Thus a group with
// fewer columns than aliases is impossible. Any viable non-singleton group is
// ambiguous. No permutations or held-out values are needed.
function resolve(choices: number[][]) {
  if (
    choices.some((group) => group.length < choices.filter((other) => other[0] === group[0]).length)
  )
    return null
  if (choices.some((group) => group.length > 1)) throw new Failure('TABLE_AMBIGUOUS')
  return choices.map((group) => group[0]!)
}

export function projectionSchema(caption: string | null, headings: string[]) {
  return hash([caption, headings])
}

export function projectionTarget(url: string) {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    throw new Error('TABLE_TARGET')
  }
  const { origin, pathname: path } = target
  if (
    !localOrigin.safeParse(origin).success ||
    !pathName.safeParse(path).success ||
    (url !== origin && url !== origin + path)
  )
    throw new Error('TABLE_TARGET')
  return { origin, path }
}

export async function inferProjection(
  url: string,
  { key, aliases, training }: Omit<ReturnType<typeof parseTableExamples>, 'heldOut'>,
  expectedDigest?: string,
) {
  const { origin, path } = projectionTarget(url)
  const selected = await render(
    origin + path,
    async (page) => {
      let winner: { caption: string | null; columns: Column[]; projection: Projection } | undefined
      for (const { caption, headings } of await tables(page)) {
        if (headings.length <= aliases.length || sensitive(caption, headings)) continue
        const result = await page.evaluate(inspectTable, { caption, headings, training })
        if ('error' in result) continue
        for (const candidate of result.candidates ?? []) {
          const outputs = resolve(candidate.choices)
          if (!outputs) continue
          if (winner) throw new Failure('TABLE_AMBIGUOUS')
          const positions = [candidate.key, ...outputs]
          const columns = [key, ...aliases].map((alias, i) => ({
            header: headings[positions[i]!]!,
            alias,
          }))
          const evidence = {
            training: training.length,
            heldOut: 1 as const,
            positions,
            width: headings.length,
            target: hash(origin + path),
            schemaDigest: projectionSchema(caption, headings),
          }
          winner = {
            caption,
            columns,
            projection: { ...evidence, binding: binding(caption, columns, evidence) },
          }
        }
      }
      if (!winner) throw new Failure('TABLE_NO_MATCH')
      return winner
    },
    expectedDigest,
  )
  return { origin, path, ...selected }
}

export async function readProjection(
  origin: string,
  path: string,
  c: TableContract,
  value: string,
  expectedDigest?: string,
) {
  const { ExecutionFailure } = await import('../browser.js')
  const p = c.projection!
  if (
    !localOrigin.safeParse(origin).success ||
    !pathName.safeParse(path).success ||
    p.target !== hash(origin + path)
  )
    throw new ExecutionFailure('TABLE_TARGET')
  return render(
    origin + path,
    async (page) => {
      const sources = (await tables(page)).filter((t) => t.caption === c.caption)
      const table = sources[0]
      if (sources.length !== 1 || !table) throw new Failure('TABLE_DRIFT')
      const { caption, headings } = table
      if (
        p.width !== headings.length ||
        sensitive(caption, headings) ||
        projectionSchema(caption, headings) !== p.schemaDigest ||
        c.columns.some((col, i) => headings[p.positions[i]!] !== col.header)
      )
        throw new Failure('TABLE_DRIFT')
      const result = await page.evaluate(inspectTable, {
        caption,
        headings,
        key: c.columns[0]!.header,
        value,
        project: p.positions.slice(1),
      })
      if ('error' in result) throw new Failure(result.error)
      if (!result.match) throw new Failure('TABLE_NOT_FOUND')
      return Object.fromEntries(c.outputs.map((f, i) => [f.name, result.match![i]!]))
    },
    expectedDigest,
  )
}
