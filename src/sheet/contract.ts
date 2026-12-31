import { z } from 'zod'
import { field, identifier } from '../primitives.js'
import { versionPattern } from '../office/engine.js'
import { digest } from './grid.js'
const hex = z.string().regex(/^[a-f0-9]{64}$/)
const cols = z.array(z.string().regex(/^[A-P]$/)).min(1)
export const distinct = (a: unknown[]) => new Set(a).size === a.length
const shape = {
  sourceDigest: hex,
  graphDigest: hex,
  inputs: z.array(field).min(1).max(4),
  outputs: z.array(field).min(1).max(3),
  inputColumns: cols.max(4),
  outputColumns: cols.max(3),
}
type Layout = { [K in keyof typeof shape]: z.infer<(typeof shape)[K]> }
export function projection(l: Layout) {
  return digest([
    l.sourceDigest,
    l.graphDigest,
    l.inputs.map((t) => t.name),
    l.inputColumns,
    l.outputs.map((t) => t.name),
    l.outputColumns,
  ])
}
export const sheetContract = z
  .strictObject({
    ...shape,
    provider: z.literal('sheet'),
    operation: identifier,
    version: z.string().max(60).regex(versionPattern),
    programDigest: hex,
    registryDigest: hex,
    isolationDigest: hex,
    engineDigest: hex,
    projectionDigest: hex,
    training: z.int().min(2).max(7),
    heldOut: z.literal(1),
    examplesDigest: hex,
    rows: z.int().min(1).max(32),
    candidates: z.int().min(1).max(17280),
  })
  .refine(
    (c) =>
      c.inputColumns.length === c.inputs.length &&
      c.outputColumns.length === c.outputs.length &&
      distinct([...c.inputColumns, ...c.outputColumns]) &&
      distinct(c.inputs.map((t) => t.name)) &&
      distinct(c.outputs.map((t) => t.name)) &&
      c.inputs.every((t) => t.min === 1 && t.max === 7) &&
      c.outputs.every((t) => t.min === 1 && t.max === 13) &&
      projection(c) === c.projectionDigest,
    'SHEET_PROJECTION',
  )
export type SheetContract = z.infer<typeof sheetContract>
export const pairs = (schema: z.ZodString) => z.record(identifier, schema)
