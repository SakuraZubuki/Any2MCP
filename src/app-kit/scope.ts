import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { check, digest, pinSchema } from './contract.js'
import type { Recipe } from './recording.js'

// The whole list of queries is fixed at review time. No call may interpolate
// an arbitrary record field, a path or an agent-chosen option into a query.
const maximum = 6
export const selector = z
  .strictObject({
    scope: identifier,
    prefix: z
      .string()
      .max(64)
      .regex(/^(?:--[A-Za-z][A-Za-z0-9_-]*=|[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)*:)$/)
      .optional(),
    column: identifier.optional(),
  })
  .describe(
    'One approved list per action.allowed[scope] value (2-6). Use e.g. {scope:"mix"} for named playlists. On JSON, column defaults to the scope field and must identify the list in each row.',
  )

export function readScope(r: Recipe) {
  const selectors = r.read.filter((t) => typeof t !== 'string')
  if (!selectors.length) return
  const token = selectors[0]!
  const { scope: field, prefix = '', column } = token
  const values = r.action.allowed?.[field]
  check(
    selectors.length === 1 &&
      typeof r.read[0] === 'string' &&
      values &&
      values.length >= 2 &&
      values.length <= maximum &&
      ['text', 'id'].includes(r.action.fields[field]!) &&
      new Set(values.map((v) => v.normalize('NFC').toLowerCase())).size === values.length &&
      values.every((v) => r.examples.some((e) => e.args[field] === v)) &&
      (r.format !== 'lines'
        ? (column ?? field) !== r.idField
        : column === undefined && Object.keys(r.action.fields).length === 2) &&
      r.edit?.field !== field,
    'SCOPE',
  )
  const reads = values.map((value) => ({
    value,
    argv: r.read.map((t) => (typeof t === 'string' ? t : prefix + value)),
  }))
  check(
    reads.every((q) => !r.examples.some((e) => same(e.argv, q.argv))),
    'COMMAND',
  )
  return { field, column: r.format === 'lines' ? 'scope' : (column ?? field), reads }
}
export type Scope = NonNullable<ReturnType<typeof readScope>>
export const partitions = z
  .array(z.strictObject({ before: pinSchema, after: pinSchema }))
  .min(2)
  .max(maximum)
type Evidence = { before: string; after: string; partitions?: z.infer<typeof partitions> }

// Re-derive the full before and after fingerprints. Changed membership must
// belong to exactly the requested list, even if two lists share a record.
export function verifyPartitions(
  scope: Scope | undefined,
  evidence: Evidence,
  target: string | undefined,
) {
  const rows = evidence.partitions
  if (!scope) return check(!rows, 'EVIDENCE')
  check(
    rows &&
      rows.length === scope.reads.length &&
      scope.reads.some((q) => q.value === target) &&
      rows.every(
        ({ before, after }, i) => (before !== after) === (scope.reads[i]!.value === target),
      ) &&
      digest(rows.map((row) => row.before)) === evidence.before &&
      digest(rows.map((row) => row.after)) === evidence.after,
    'SCOPE_EVIDENCE',
  )
}
