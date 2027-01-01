import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { hash } from '../live/local.js'

export const pinSchema = z.string().regex(/^[a-f0-9]{64}$/)
const key = identifier.refine((s) => s !== 'requestId')
const text = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u)
  .refine((s) => s.trim() === s)
const fields = {
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/),
  text,
  utc: z.iso.datetime({ precision: 0 }),
  minutes: z.string().regex(/^(?:[1-9][0-9]{0,2}|1[0-3][0-9]{2}|14[0-3][0-9]|1440)$/),
}
const kind = z.enum(['id', 'text', 'utc', 'minutes'])
export const row = z
  .record(key, text)
  .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 12)
export const actionSchema = z.strictObject({
  id: identifier,
  description: text,
  fields: z.record(key, kind),
  demos: z
    .array(z.strictObject({ args: row, observed: row }))
    .min(3)
    .max(12),
})
export const catalogSchema = z
  .strictObject({
    app: text,
    revision: text,
    actions: z.array(actionSchema).max(32),
  })
  .refine((c) => new Set(c.actions.map((a) => a.id)).size === c.actions.length)
export const toolName = identifier.refine((n) => !/^(?:a2m_|mcp_)/i.test(n))
const toolLesson = z.strictObject({
  name: toolName,
  action: identifier.optional(),
  scopeValue: text
    .describe(
      'For a recorded scoped action only. Pin this tool to one demonstrated collection and omit its selector at runtime. Still supply complete demo inputs. Does not restrict separate lookup or edit tools.',
    )
    .optional(),
  inputs: z.array(row).min(3).max(12),
})
export const lessonSchema = z
  .strictObject({
    tools: z.array(toolLesson).max(16),
    include: z
      .enum(['lookup', 'lookup_and_edit'])
      .describe(
        'Select optional recorded capabilities. For a read-only server use tools: [] and include: "lookup".',
      )
      .optional(),
  })
  .refine((l) => l.tools.length > 0 || !!l.include)
  .refine((l) => new Set(l.tools.map((t) => t.name.toLowerCase())).size === l.tools.length)
export type Catalog = z.infer<typeof catalogSchema>
type Row = Record<string, string>
type Lesson = z.infer<typeof toolLesson>
export type Call = { root: string; action: string; args: Row; requestId: string }
export interface Adapter {
  read(input: Call): Promise<{ id: string; fields: Row } | null>
  write(input: Call): Promise<void>
}
export const observation = z.strictObject({ id: fields.id, fields: row })
export const digest = (record: unknown) => hash(JSON.stringify(record))
export function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw Error('APP_KIT_' + code)
}
export function shape(types: z.infer<typeof actionSchema>['fields']) {
  return Object.fromEntries(Object.entries(types).map(([k, t]) => [k, fields[t]]))
}
const keys = (r: object) => Object.keys(r).sort()
export function bind(bindings: Row, input: Row) {
  return Object.fromEntries(Object.entries(bindings).map(([k, name]) => [k, input[name]!]))
}

// Fit on training rows only. A holdout must never resolve an ambiguous
// action or a pair of columns that move together in the training data.
function fit(action: Catalog['actions'][number], { inputs }: Lesson) {
  const columns = keys(inputs[0]!)
  if (
    action.demos.length !== inputs.length ||
    columns.length !== keys(action.fields).length ||
    !inputs.every((row) => same(keys(row), columns))
  )
    return
  const training = inputs.slice(0, -1)
  const bindings: Row = {}
  const params: typeof action.fields = {}
  for (const field of keys(action.fields)) {
    const matches = columns.filter((name) =>
      training.every((r, i) => r[name] === action.demos[i]!.args[field]),
    )
    const name = matches[0]
    if (
      !name ||
      matches.length !== 1 ||
      Object.hasOwn(params, name) ||
      new Set(training.map((r) => r[name])).size < 2
    )
      return
    bindings[field] = name
    params[name] = action.fields[field]!
  }
  return { action, bindings, params }
}
export function learn(
  catalog: Catalog,
  lesson: unknown,
  scope?: { field: string; reads: { value: string }[] },
) {
  const { tools } = lessonSchema.parse(lesson)
  return tools.map((t) => {
    const fits = catalog.actions
      .filter((a) => !t.action || t.action === a.id)
      .flatMap((a) => fit(a, t) ?? [])
    const match = fits[0]
    check(match && fits.length === 1, fits.length ? 'AMBIGUOUS_ACTION' : 'NO_UNIQUE_BINDING')
    const { action, bindings, params } = match
    const valid = z.strictObject(shape(action.fields))
    const seen = new Set<string>()
    for (const [i, demo] of action.demos.entries()) {
      const args = bind(bindings, t.inputs[i]!)
      check(valid.safeParse(args).success && same(args, demo.args), 'HOLDOUT')
      check(!seen.has(digest(args)), 'REPEATED_DEMO')
      seen.add(digest(args))
      check(same(args, demo.observed), 'DEMO_READBACK')
    }
    // Learn the complete operation first. A preset can only narrow an
    // independently witnessed operation, never fill an ambiguous mapping.
    let fixed: Row | undefined
    if (t.scopeValue !== undefined) {
      check(
        scope &&
          scope.reads.some((row) => row.value === t.scopeValue) &&
          action.demos.some((row) => row.args[scope.field] === t.scopeValue) &&
          Object.hasOwn(bindings, scope.field) &&
          Object.keys(params).length > 1,
        'SCOPE_VALUE',
      )
      fixed = { [scope.field]: t.scopeValue }
      delete params[bindings[scope.field]!]
      delete bindings[scope.field]
    }
    return {
      name: t.name,
      action: action.id,
      description: action.description,
      ...(fixed && { fixed }),
      bindings,
      params,
      evidence: { training: action.demos.length - 1, holdout: 1, digest: digest(action.demos) },
    }
  })
}
export type Plan = ReturnType<typeof learn>[number]
export const requestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,96}$/)
  .describe(
    'Unique 16-96 character request ID. Use ASCII letters, digits, underscores or hyphens. Reuse exactly this ID when resuming the same approved request.',
  )
export function inputSchema(plan: Plan) {
  return z.strictObject({
    ...shape(plan.params),
    requestId: requestIdSchema,
  })
}
