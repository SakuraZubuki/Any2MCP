import { isDeepStrictEqual as same } from 'node:util'
import { isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import {
  actionSchema,
  catalogSchema,
  check,
  digest,
  pinSchema,
  row,
  shape,
  type Catalog,
} from './contract.js'
import { infer, inferArguments } from './infer.js'

export type Fields = Catalog['actions'][number]['fields']
export type Sample = {
  args: Record<string, string>
  argv: string[]
  added: Record<string, unknown>
}
export type Mapping = {
  argv: (string | { field: string; prefix: string })[]
  columns: Record<string, string>
}

const word = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u)
const file = word.refine((s) => isAbsolute(s) && resolve(s) === s)
const argv = z.array(word).min(1).max(32)
const example = z.strictObject({ args: row, argv })
export const recipeSchema = z.strictObject({
  app: catalogSchema.shape.app,
  revision: catalogSchema.shape.revision,
  executable: file,
  read: argv.describe(
    'Supply only the fixed arguments of the command listing existing records. Omit the executable and all sample output.',
  ),
  format: z.enum(['lines', 'json']),
  idField: identifier.optional(),
  action: actionSchema.omit({ demos: true }).extend({
    allowed: z.record(identifier, z.array(word).min(1).max(64)).optional(),
  }),
  examples: z.array(example).min(3).max(12),
})
export const draftSchema = recipeSchema.omit({ executable: true })
export type Recipe = z.infer<typeof recipeSchema>
export const binarySchema = z.strictObject({ path: file, sha256: pinSchema })
export type Binary = z.infer<typeof binarySchema>
export const idColumn = (r: Recipe) => r.idField ?? 'recordId'
export const maxRows = 2048

// No runtime parameter selects a command, an option, a URL or a path.
// Even an explicitly enumerated value must obey its original field type.
export function argumentSchema(r: Recipe) {
  const types = shape(r.action.fields)
  return z.strictObject(
    Object.fromEntries(
      Object.entries(types).map(([key, type]) => {
        const choices = r.action.allowed?.[key]
        const field =
          r.action.fields[key] === 'text'
            ? type.regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()-]*$/u)
            : type
        return [key, choices ? field.and(z.enum(choices)) : field]
      }),
    ),
  )
}
export function validateRecipe(raw: unknown) {
  const r = recipeSchema.parse(raw)
  check((r.format === 'json') === (r.idField !== undefined), 'FORMAT')
  const allowed = r.action.allowed ?? {}
  const schema = argumentSchema(r)
  for (const [name, values] of Object.entries(allowed)) {
    const field = schema.shape[name]
    check(
      Object.hasOwn(r.action.fields, name) &&
        field &&
        new Set(values).size === values.length &&
        values.every((v) => field.safeParse(v).success),
      'CHOICES',
    )
  }
  for (const e of r.examples)
    check(schema.safeParse(e.args).success && !same(e.argv, r.read), 'INPUT')
  // Detect a common draft error before trial runs: a sample column copied as the query.
  for (const key of Object.keys(r.action.fields))
    check(
      !same(
        r.read,
        r.examples.map((e) => e.args[key]),
      ),
      'QUERY',
    )
  // A dynamic program or subcommand is never proposed to the owner.
  const tokens = inferArguments(r.action.fields, r.examples)
  check(typeof tokens[0] === 'string', 'COMMAND')
  return r
}

// Persist only values that matched a supplied sample. Fingerprints cover
// every row of the independently read collections, including other records.
export const witnessSchema = z.strictObject({
  before: pinSchema,
  after: pinSchema,
  count: z.int().nonnegative().lt(maxRows),
  id: pinSchema,
  added: z.record(word, word),
})
export type Witness = z.infer<typeof witnessSchema>
export const recordingSchema = z.strictObject({
  version: z.literal(1),
  recipe: recipeSchema,
  binary: binarySchema,
  trials: z.array(witnessSchema).min(3).max(12),
})
export type Recording = z.infer<typeof recordingSchema>

export function derive(raw: unknown) {
  const record = recordingSchema.parse(raw)
  const r = validateRecipe(record.recipe)
  const { trials } = record
  check(
    trials.length === r.examples.length && new Set(trials.map((w) => w.id)).size === trials.length,
    'EVIDENCE',
  )
  const samples = r.examples.map((e, i) => {
    const t = trials[i]!,
      prior = trials[i - 1]
    check(
      t.before !== t.after &&
        (!prior || (prior.after === t.before && prior.count + 1 === t.count)) &&
        Object.values(t.added).every((value) => Object.values(e.args).includes(value)),
      'EVIDENCE',
    )
    return { ...e, added: t.added }
  })
  const { id, description, fields } = r.action
  const mapping = infer(fields, samples, idColumn(r))
  const demos = samples.map(({ args, added }) => ({
    args,
    observed: Object.fromEntries(
      Object.entries(mapping.columns).map(([name, key]) => [name, added[key]]),
    ),
  }))
  const catalog = catalogSchema.parse({
    app: r.app,
    revision: r.revision,
    actions: [{ id, description, fields, demos }],
  })
  const lesson = { tools: [{ name: id, action: id, inputs: demos.map((d) => d.args) }] }
  const evidence = {
    type: 'collection' as const,
    format: r.format,
    executable: r.executable,
    binary: record.binary,
    read: r.read,
    idField: idColumn(r),
    mapping,
    ...(r.action.allowed && { allowed: r.action.allowed }),
    training: trials.length - 1,
    holdout: 1,
    trace: digest(trials),
  }
  return { record, mapping, catalog, lesson, evidence }
}
export type Learned = ReturnType<typeof derive>
