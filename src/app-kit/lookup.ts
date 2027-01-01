import { z } from 'zod'
import { check, digest, observation } from './contract.js'
import { normalized, inWindow } from './time.js'
import { argumentSchema, maxRows, type Learned, type Recipe } from './recording.js'

const pageSize = 50
type Row = Record<string, unknown>
type Fields = Record<string, string>
type Result = { recordId: string; fields: Fields; revision: string }

function policy(r: Recipe) {
  check(r.lookup, 'LOOKUP')
  const visible = r.lookup.fields
  const declared = argumentSchema(r).shape
  const where = z.strictObject(
    Object.fromEntries(visible.map((name) => [name, declared[name]!.optional()])),
  )
  const input = z.strictObject({
    where: where.optional(),
    offset: z.int().nonnegative().optional(),
    limit: z.int().min(1).max(pageSize).optional(),
  })

  // A restriction on a hidden field still limits which records may be read.
  const required = new Set([...visible, ...Object.keys(r.action.allowed ?? {})])
  function project(mapping: Learned['mapping'], id: string, raw: Row) {
    const { columns } = mapping
    const row = normalized(mapping, raw)
    if (!inWindow(r, mapping, row)) return
    check(observation.shape.id.safeParse(id).success, 'IDENTITY')
    const fields: Fields = {}
    let valid = true
    for (const name of required) {
      const column = columns[name]
      check(column && Object.hasOwn(columns, name) && Object.hasOwn(row, column), 'COLUMN')
      const value = row[column]
      check(typeof value === 'string', 'COLUMN')
      if (!declared[name]!.safeParse(value).success) valid = false
      if (visible.includes(name)) fields[name] = value
    }
    if (valid) return fields
  }
  return { input, project }
}

export function lookupInput(r: Recipe) {
  return policy(r).input
}

// Applications may serialize the same JSON object in a different key order.
// Preserve array order and include metadata that is never shown to the caller.
export function canonical(value: unknown, depth = 0): unknown {
  check(depth <= 64, 'LIMIT')
  if (Array.isArray(value)) return value.map((v) => canonical(v, depth + 1))
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, v]) => [key, canonical(v, depth + 1)]),
    )
  check(typeof value !== 'number' || Number.isFinite(value), 'COLUMN')
  return value
}

export function revision(learned: Learned, id: string, item: Row): string {
  return digest([learned.evidence.trace, id, canonical(item)])
}

export function projectRecord(learned: Learned, id: string, item: Row): Result | undefined {
  const { project } = policy(learned.record.recipe)
  const fields = project(learned.mapping, id, item)
  if (fields) return { recordId: id, fields, revision: revision(learned, id, item) }
}

export function lookup(learned: Learned, rows: Map<string, Row>, raw: unknown) {
  const recipe = learned.record.recipe
  const { input, project } = policy(recipe)
  const { where, offset = 0, limit = pageSize } = input.parse(raw)
  const filters = Object.entries(where ?? {})
  check(rows.size <= maxRows, 'LIMIT')
  // JSON collections are unordered. Lines retain their application order.
  const ids = [...rows.keys()]
  if (recipe.format !== 'lines') ids.sort()
  const items: Result[] = []
  let total = 0
  for (const recordId of ids) {
    const row = rows.get(recordId)!
    const fields = project(learned.mapping, recordId, row)
    if (!fields || !filters.every(([name, v]) => fields[name] === v)) continue
    total++
    if (total <= offset || items.length === limit) continue
    items.push({ recordId, fields, revision: revision(learned, recordId, row) })
  }
  return { items, total }
}
