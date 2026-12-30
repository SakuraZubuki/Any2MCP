import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { identifier, strings } from '../capability.js'
import type { SearchContract } from '../search/index.js'
import type { TableContract } from '../table/index.js'

export type Web = TableContract | SearchContract
export type Values = Record<string, string>
type Example = { input: Values; output: Values }
const values = z.record(identifier, z.string().max(4096))
const job = z.strictObject({
  name: identifier,
  url: z.string().min(1).max(512),
  examples: z
    .array(z.strictObject({ input: values, output: values }))
    .min(3)
    .max(6),
})
export const requestSchema = z.strictObject({
  tools: z
    .array(job)
    .min(1)
    .max(8)
    .refine((items) => new Set(items.map((i) => i.name)).size === items.length),
})
export class RepairFailure extends Error {
  constructor(code: string) {
    super('REPAIR_' + code)
  }
}

// All examples must describe the original public result, including the JSON rows
// and single-row shortcuts of a search. Validate them before visiting any page.
function records(c: Web, { input, output }: Example): Values[] {
  if (
    !strings(c.inputs).safeParse(input).success ||
    !strings(c.outputs).safeParse(output).success ||
    Object.values(input).some((s) => s.trim() !== s || /[\p{Cc}\p{Cf}]/u.test(s))
  )
    throw new RepairFailure('INCOMPLETE_EVIDENCE')
  if (c.provider === 'table') {
    const key = input[c.key]!
    if (key.normalize('NFC').replace(/\s+/gu, ' ') !== key || output[c.key] !== key)
      throw new RepairFailure('INCOMPLETE_EVIDENCE')
    return [output]
  }
  let raw: unknown
  try {
    raw = JSON.parse(output.rows!)
  } catch {
    throw new RepairFailure('INCOMPLETE_EVIDENCE')
  }
  const rows = z
    .array(strings(c.outputs.slice(2)))
    .max(50)
    .safeParse(raw)
  if (
    !rows.success ||
    output.count !== String(rows.data.length) ||
    output.rows !== JSON.stringify(rows.data) ||
    c.columns.some(
      ({ alias }) => output[alias] !== (rows.data.length === 1 ? rows.data[0]![alias]! : ''),
    )
  )
    throw new RepairFailure('INCOMPLETE_EVIDENCE')
  return rows.data
}

export function validateExamples(c: Web, examples: Example[]) {
  const keys = examples.map((e) => JSON.stringify(c.inputs.map((f) => e.input[f.name])))
  const expected = examples.map((e) => records(c, e))
  const training = expected.slice(0, -1)
  if (
    new Set(keys).size !== examples.length ||
    new Set(training.map((rows) => JSON.stringify(rows))).size < 2 ||
    training.filter((rows) => rows.length > 0).length < 2
  )
    throw new RepairFailure('INCOMPLETE_EVIDENCE')
  return training.flat()
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase()

// A new label can only stand for one old field. Each changed field needs at
// least two distinct values and a unique vector across the training records.
// The final example never participates in deciding whether this is unique.
function changes(before: string[], after: string[], vectors: string[][]) {
  if (before.length !== after.length) throw new RepairFailure('STRUCTURE_CHANGED')
  const old = before.map(normalize),
    current = after.map(normalize)
  if (new Set(current).size !== current.length) throw new RepairFailure('AMBIGUOUS')
  let count = 0
  for (const [i, name] of after.entries()) {
    if (name === before[i]) continue
    const vector = vectors[i]!
    if (old.some((title, j) => title === current[i] && j !== i))
      throw new RepairFailure('FIELD_MOVED')
    if (vectors.some((other, j) => i !== j && isDeepStrictEqual(vector, other)))
      throw new RepairFailure('AMBIGUOUS')
    if (new Set(vector.filter(Boolean)).size < 2) throw new RepairFailure('INCOMPLETE_EVIDENCE')
    count++
  }
  return count
}

export function proveLayout(before: Web, after: Web, examples: Example[], rows: Values[]) {
  const original = before.columns.map((c) => c.header)
  const current = after.headings ?? original
  const headings = changes(
    before.headings ?? original,
    current,
    before.columns.map((c) => rows.map((row) => row[c.alias]!)),
  )
  // Also guard against reusing a different field's original title after
  // several successive repairs.
  if (
    current.some((name, i) => original.some((h, j) => i !== j && normalize(name) === normalize(h)))
  )
    throw new RepairFailure('FIELD_MOVED')
  const delta = { caption: before.caption !== after.caption, headings }
  if (before.provider === 'search' && after.provider === 'search') {
    const training = examples.slice(0, -1)
    const labels = changes(
      before.labels,
      after.labels,
      before.inputs.map((f) => training.map((row) => row.input[f.name]!)),
    )
    return {
      ...delta,
      labels,
      button: before.button !== after.button,
      form: before.form !== after.form,
    }
  }
  return delta
}
