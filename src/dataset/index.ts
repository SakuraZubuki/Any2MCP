import { z } from 'zod'
import { identifier } from '../primitives.js'
import { binding, matchExamples, parseExamples, projection, validNames } from './examples.js'
import {
  DatasetError,
  decode,
  formats,
  inspectKey,
  keyValue,
  maxColumns,
  maxRows,
  normalized,
  snapshot,
  type DatasetSource,
  type Table,
} from './reader.js'

export { loadDatasets, type DatasetSource } from './reader.js'

const column = z.int().min(1).max(maxColumns)
const input = z.strictObject({ name: z.literal('key'), min: z.literal(1), max: z.literal(256) })
const output = z.strictObject({ name: identifier, min: z.literal(0), max: z.literal(4096) })
const alias = (n: number, i: number) => (n === 1 ? 'value' : 'value_' + (i + 1))

// Source columns are recorded by position only. Example-based lookups also
// publish the reviewed aliases, never row values, source headings or paths.
export const datasetContract = z
  .strictObject({
    provider: z.literal('dataset'),
    operation: identifier,
    format: z.enum(formats),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    rows: z.int().min(2).max(maxRows),
    columns: z.int().min(2).max(maxColumns),
    keyColumn: column,
    automatic: z.boolean(),
    selected: z.array(column).min(1).max(16),
    inputs: z.tuple([input]),
    outputs: z.array(output).min(1).max(16),
    projection: projection.optional(),
  })
  .refine(
    (c) =>
      c.keyColumn <= c.columns &&
      c.selected.every((n) => n <= c.columns && n !== c.keyColumn) &&
      new Set(c.selected).size === c.selected.length &&
      c.selected.length === c.outputs.length &&
      (c.projection
        ? !c.automatic &&
          c.rows >= c.projection.training + 1 &&
          validNames(c.outputs.map((o) => o.name)) &&
          c.projection.binding === binding(c, c.projection.training)
        : c.outputs.every((field, i) => field.name === alias(c.selected.length, i))),
  )
export type DatasetContract = z.infer<typeof datasetContract>
export function isDatasetIdentity(name: string, c: DatasetContract) {
  return datasetContract.safeParse(c).success && name === c.operation
}

export function describeDataset(c: DatasetContract) {
  const output = c.selected.map((n, i) => 'column ' + n + ' as ' + c.outputs[i]!.name)
  return (
    'Look up one exact key in column ' +
    c.keyColumn +
    ' of the approved ' +
    c.format.toUpperCase() +
    ' snapshot. Returns ' +
    output.join(', ') +
    '.'
  )
}

function explicit(table: Table, n: number) {
  const result = inspectKey(table.rows, n)
  if (result.error) throw new DatasetError(result.error)
  return { keyColumn: n, index: result.index }
}

function infer(table: Table) {
  const candidates = table.headers.map((_, i) => i + 1)
  const preferred = candidates.filter((n) =>
    ['id', '编号', '編號', '标识符', '識別碼'].includes(table.headers[n - 1]!),
  )
  if (preferred.length > 1) throw new DatasetError('AMBIGUOUS_KEY')
  // Never silently substitute another column for a broken ID.
  if (preferred.length === 1) return explicit(table, preferred[0]!)
  let answer: ReturnType<typeof explicit> | undefined
  for (const n of candidates) {
    const result = inspectKey(table.rows, n)
    if (result.error) continue
    if (answer) throw new DatasetError('AMBIGUOUS_KEY')
    answer = { keyColumn: n, index: result.index }
  }
  if (!answer) throw new DatasetError('NO_UNIQUE_KEY')
  return answer
}

function position(table: Table, name: string) {
  const n = table.headers.indexOf(normalized(name)) + 1
  if (!n) throw new DatasetError('UNKNOWN_COLUMN')
  return n
}
const label = z.string().min(1).max(120)
const settings = z.strictObject({
  key: label.optional(),
  columns: z.array(label).max(16).default([]),
})
export async function learnDataset(
  file: string,
  name: string,
  options: z.input<typeof settings> = {},
) {
  const parsed = settings.safeParse(options)
  if (!identifier.safeParse(name).success || !parsed.success) throw new DatasetError('OPTIONS')
  const { source, bytes } = await snapshot(file)
  const data = await decode(bytes, source.format)
  const { key, columns } = parsed.data
  const automatic = key === undefined || key === 'auto'
  const { keyColumn } = automatic ? infer(data) : explicit(data, position(data, key))
  const selected = columns.length
    ? columns.map((label) => position(data, label))
    : data.headers.map((_, i) => i + 1).filter((i) => i !== keyColumn)
  if (
    selected.includes(keyColumn) ||
    new Set(selected).size !== selected.length ||
    selected.length > 16
  )
    throw new DatasetError('PROJECTION')
  const contract = datasetContract.parse({
    provider: 'dataset',
    operation: name,
    format: source.format,
    sourceDigest: source.sourceDigest,
    rows: data.rows.length,
    columns: data.headers.length,
    keyColumn,
    automatic,
    selected,
    inputs: [{ name: 'key', min: 1, max: 256 }],
    outputs: selected.map((_, i) => ({ name: alias(selected.length, i), min: 0, max: 4096 })),
  })
  return { name, contract }
}

export async function learnDatasetExamples(file: string, name: string, examples: unknown) {
  if (!identifier.safeParse(name).success) throw new DatasetError('OPTIONS')
  const { aliases, training, heldOut } = parseExamples(examples)
  const { source, bytes } = await snapshot(file)
  const data = await decode(bytes, source.format)
  const { keyColumn, selected } = matchExamples(data, aliases, training)
  if (data.rows.length <= training.length) throw new DatasetError('HOLDOUT_FAILED')
  const layout = {
    provider: 'dataset',
    operation: name,
    format: source.format,
    sourceDigest: source.sourceDigest,
    rows: data.rows.length,
    columns: data.headers.length,
    keyColumn,
    automatic: false,
    selected,
    inputs: [{ name: 'key', min: 1, max: 256 }],
    outputs: aliases.map((name) => ({ name, min: 0, max: 4096 })),
  }
  const checked = datasetContract.safeParse({
    ...layout,
    projection: {
      training: training.length,
      heldOut: 1,
      binding: binding(layout, training.length),
    },
  })
  if (!checked.success) throw new DatasetError('CONTRACT')
  const contract = checked.data
  // Reopen through the real read-only path only after fixing the unique
  // mapping. A failed final lookup never triggers a different selection.
  const observed = await runDataset(
    contract,
    heldOut.input,
    new Map([[source.sourceDigest, source]]),
  ).catch(() => {
    throw new DatasetError('HOLDOUT_FAILED')
  })
  if (aliases.some((a) => observed[a] !== heldOut.output[a]))
    throw new DatasetError('HOLDOUT_FAILED')
  return { name, contract }
}

export async function runDataset(
  contract: DatasetContract,
  args: Record<string, string>,
  sources: ReadonlyMap<string, DatasetSource>,
): Promise<Record<string, string>> {
  const { ExecutionFailure } = await import('../browser.js')
  const spec = datasetContract.safeParse(contract)
  if (!spec.success) throw new ExecutionFailure('DATASET_CONTRACT')
  const c = spec.data
  const grant = sources.get(c.sourceDigest)
  if (!grant || grant.sourceDigest !== c.sourceDigest || grant.format !== c.format)
    throw new ExecutionFailure('DATASET_NOT_APPROVED')
  const parsed = z.strictObject({ key: z.string() }).safeParse(args)
  const key = parsed.success ? keyValue(parsed.data.key) : undefined
  if (key === undefined) throw new ExecutionFailure('DATASET_INPUT')
  const current = await snapshot(grant.file).catch(() => null)
  if (
    !current ||
    current.source.sourceDigest !== c.sourceDigest ||
    current.source.format !== c.format
  )
    throw new ExecutionFailure('DATASET_CHANGED')
  try {
    const table = await decode(current.bytes, c.format)
    if (table.rows.length !== c.rows || table.headers.length !== c.columns)
      throw new DatasetError('CONTRACT')
    const { keyColumn, index } = c.automatic ? infer(table) : explicit(table, c.keyColumn)
    if (keyColumn !== c.keyColumn) throw new DatasetError('CONTRACT')
    const row = index.get(key)
    if (!row) throw new DatasetError('NOT_FOUND')
    return Object.fromEntries(c.selected.map((n, i) => [c.outputs[i]!.name, row[n - 1]!]))
  } catch (e) {
    throw new ExecutionFailure(e instanceof DatasetError ? e.message : 'DATASET_FAILED')
  }
}
