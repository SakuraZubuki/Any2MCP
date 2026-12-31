import { createHash } from 'node:crypto'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { DatasetError, inspectKey, keyValue, sensitive, type Table } from './reader.js'

export const projection = z.strictObject({
  training: z.int().min(2).max(11),
  heldOut: z.literal(1),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
})
type Layout = {
  operation: string
  format: string
  sourceDigest: string
  rows: number
  columns: number
  keyColumn: number
  selected: number[]
  outputs: { name: string }[]
}

// Bind the ordered aliases to source positions without hashing the examples.
// A changed snapshot, output order or public spelling needs new evidence.
export function binding(c: Layout, training: number) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'dataset-examples-v1',
        c.operation,
        c.format,
        c.sourceDigest,
        c.rows,
        c.columns,
        c.keyColumn,
        c.selected,
        c.outputs.map((o) => o.name),
        training,
        1,
      ]),
    )
    .digest('hex')
}
export function validNames(aliases: string[]) {
  const names = aliases.map((a) => a.toLowerCase())
  return new Set(['key', ...names]).size === names.length + 1 && !names.some(sensitive)
}

const sample = z.strictObject({
  input: z.strictObject({ key: z.string().min(1).max(256) }),
  output: z.preprocess(
    (v) =>
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      !Object.hasOwn(v, '__proto__') &&
      Object.keys(v).length <= 16
        ? v
        : null,
    z.record(
      identifier,
      z
        .string()
        .max(4096)
        .refine(
          (v) => Buffer.from(v).toString() === v && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v),
        ),
    ),
  ),
})
type Sample = z.infer<typeof sample>
export function parseExamples(raw: unknown) {
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > 12) throw new DatasetError('EXAMPLES')
  const parsed = z.array(sample).safeParse(raw)
  if (!parsed.success) throw new DatasetError('EXAMPLES')
  const aliases = Object.keys(parsed.data[0]!.output)
  const keys = parsed.data.map((s) => keyValue(s.input.key))
  if (
    !aliases.length ||
    aliases.length > 16 ||
    !validNames(aliases) ||
    keys.includes(undefined) ||
    new Set(keys).size !== keys.length ||
    parsed.data.some(
      ({ output }) =>
        Object.keys(output).length !== aliases.length ||
        aliases.some((a) => !Object.hasOwn(output, a)),
    )
  )
    throw new DatasetError('EXAMPLES')
  return { aliases, training: parsed.data.slice(0, -1), heldOut: parsed.data.at(-1)! }
}

// An output is identified by its vector of values on the training rows.
// Equal vectors compete for the same columns. Distinct vectors cannot overlap.
// Count these groups instead of enumerating permutations of up to 64 columns.
export function matchExamples(table: Table, aliases: string[], training: Sample[]) {
  const keys = training.map((s) => keyValue(s.input.key)!)
  const vectors = aliases.map((alias) => JSON.stringify(training.map((s) => s.output[alias])))
  const demand = new Map<string, number>()
  for (const v of vectors) demand.set(v, (demand.get(v) ?? 0) + 1)
  let match: { keyColumn: number; selected: number[] } | undefined
  for (let keyColumn = 1; keyColumn <= table.headers.length; keyColumn++) {
    const checked = inspectKey(table.rows, keyColumn)
    if (checked.error || !keys.every((k) => checked.index.has(k))) continue
    const rows = keys.map((k) => checked.index.get(k)!)
    const choices = new Map<string, number[]>()
    for (let n = 1; n <= table.headers.length; n++) {
      if (n === keyColumn) continue
      const vector = JSON.stringify(rows.map((row) => row[n - 1]))
      if (!demand.has(vector)) continue
      const candidates = choices.get(vector) ?? []
      candidates.push(n)
      choices.set(vector, candidates)
    }
    if ([...demand].some(([v, count]) => (choices.get(v)?.length ?? 0) < count)) continue
    if (match || [...choices.values()].some((ns) => ns.length > 1))
      throw new DatasetError('AMBIGUOUS')
    match = { keyColumn, selected: vectors.map((v) => choices.get(v)![0]!) }
  }
  if (!match) throw new DatasetError('NO_MATCH')
  return match
}
