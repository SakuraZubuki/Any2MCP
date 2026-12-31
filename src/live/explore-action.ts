import { z } from 'zod'
import { isDeepStrictEqual as equal } from 'node:util'
import { digest, requireWeb, WebFailure, type Board } from './web-page.js'
import { actOnSurface, inspectSurface, type Control, type Surface } from './surface.js'

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const label = z.string().min(1).max(160)
const kind = z.enum(['press', 'text', 'number', 'range', 'select', 'check', 'radio'])
const descriptor = z.strictObject({
  key: hash,
  row: z.literal(true).optional(),
  label,
  kind,
  options: z.array(label).max(80).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  minLength: z.int().nonnegative().optional(),
  maxLength: z.int().nonnegative().optional(),
  multiline: z.boolean().optional(),
  submit: z.boolean().optional(),
  hint: z.string().max(240).optional(),
})
export type Descriptor = z.infer<typeof descriptor>
export const MAX_PATH = 8
export const MAX_PROBES = 36
const example = z.union([z.number(), z.string().max(512), z.boolean()])
const step = z.strictObject({ key: hash, value: example.optional() })
export type Step = z.infer<typeof step>
const observation = z.strictObject({
  path: z.array(step).min(1).max(MAX_PATH),
  before: hash,
  after: hash,
  textChanged: z.boolean(),
  rowEffect: z.enum(['changed', 'unavailable']).optional(),
  otherRows: z.int().nonnegative().max(79).optional(),
  example: z.strictObject({ before: z.string().max(128), after: z.string().max(192) }).optional(),
  revealed: z.array(label).max(80),
})
export const evidence = observation
  .extend({
    control: descriptor,
    secondRow: observation.optional(),
  })
  .refine(({ control, rowEffect, otherRows, secondRow, path }) => {
    if (!control.row) return !secondRow && rowEffect === undefined && otherRows === undefined
    if (!rowEffect || otherRows === undefined) return false
    return (
      !secondRow ||
      ((secondRow.otherRows ?? 0) > 0 &&
        secondRow.rowEffect === rowEffect &&
        secondRow.path.at(-1)?.key !== path.at(-1)?.key)
    )
  })
export type Evidence = z.infer<typeof evidence>
export const profile = z.strictObject({
  resourceDigest: hash,
  initial: hash,
  actions: z.array(evidence).max(MAX_PROBES),
  attempted: z.int().min(0).max(MAX_PROBES),
  views: z.int().positive(),
  limited: z.boolean(),
  skipped: z
    .array(
      z.strictObject({
        label,
        reason: z.enum(['no_effect', 'unstable', 'unavailable', 'blocked']),
      }),
    )
    .max(MAX_PROBES),
})
export type Profile = z.infer<typeof profile>

// Values and availability belong to the current state, not to the identity of
// a control. A new option set or changed bounds require new evidence.
export function describe(c: Control) {
  const { value, disabled, row, family, rowDigest, collection, ...rest } = c
  return descriptor.parse(
    JSON.parse(JSON.stringify(row ? { ...rest, key: family, row: true } : rest)),
  )
}
export function available(c: Control, e: Evidence, view: Surface) {
  // With a single example, a row action is bound to that exact record.
  // A second distinct, repeated observation permits a row parameter.
  return (
    !c.disabled &&
    equal(describe(c), e.control) &&
    (!e.control.row ||
      e.secondRow !== undefined ||
      (c.key === e.path.at(-1)!.key && digest(view) === e.before))
  )
}
export function toolNames(actions: Evidence[]) {
  const result = new Map<string, string>()
  for (const { control: c } of actions) {
    const verb = c.kind === 'press' ? 'press' : c.kind === 'radio' ? 'choose' : 'set'
    const slug = c.label
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32)
    const base = 'web_' + verb + '_' + (slug || c.kind + '_' + c.key.slice(0, 7))
    const name = [...result.values()].includes(base) ? base + '_' + c.key.slice(0, 7) : base
    requireWeb(!result.has(c.key) && ![...result.values()].includes(name), 'AMBIGUOUS')
    result.set(c.key, name)
  }
  return result
}
export function schemaFor(c: Descriptor): Record<string, z.ZodType> {
  const input = valueSchema(c)
  if (!c.row) return input
  return {
    row: z.string().min(1).max(120).describe('Exact row title returned for this tool by web_read.'),
    ...input,
  }
}
function valueSchema(c: Descriptor): Record<string, z.ZodType> {
  if (c.kind === 'press' || c.kind === 'radio') return {}
  if (c.kind === 'check') return { value: z.boolean() }
  if (c.kind === 'text')
    return {
      value: z
        .string()
        .max(Math.min(c.maxLength ?? 512, 512))
        .min(c.minLength ?? 0)
        .regex(
          c.multiline
            ? /^[^\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]*$/u
            : /^[^\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u,
        ),
    }
  if (c.kind === 'select') {
    requireWeb(c.options?.length, 'CONTROL')
    return { value: z.enum(c.options) }
  }
  let v = z.number()
  if (c.min !== undefined) v = v.min(c.min)
  if (c.max !== undefined) v = v.max(c.max)
  return { value: v }
}
export function valid(c: Descriptor, value: Step['value']) {
  if (!z.strictObject(valueSchema(c)).safeParse(value === undefined ? {} : { value }).success)
    return false
  if (typeof value === 'number' && c.step) {
    const n = (value - (c.min ?? 0)) / c.step
    if (!Number.isFinite(n) || Math.abs(n - Math.round(n)) > 1e-7) return false
  }
  return true
}
export function samples(c: Control): Step[] {
  if (c.disabled) return []
  if (c.kind === 'press' || c.kind === 'radio')
    return c.kind === 'radio' && c.value === true ? [] : [{ key: c.key }]
  let candidates: Step['value'][]
  if (c.kind === 'select') candidates = c.options ?? []
  else if (c.kind === 'check') candidates = [!c.value]
  else if (c.kind === 'text') {
    const n = Math.max(c.minLength ?? 0, Math.min(c.maxLength ?? 512, 6))
    if (n > 512) return []
    candidates = ['Sample', '123456'].map((s) => s.padEnd(n, '1').slice(0, n))
    if (c.multiline) candidates.unshift('    Sample  \n  Second')
  } else {
    const low = c.min ?? 0,
      delta = c.step ?? 1
    candidates = [low + delta, low + 2 * delta, low, low - delta, c.max ?? 1, 0, 1, 2].map((v) =>
      Number(v.toPrecision(12)),
    )
  }
  return [...new Set(candidates)]
    .filter((value) => value !== c.value && valid(describe(c), value))
    .slice(0, c.kind === 'select' ? 4 : 2)
    .map((value) => ({ key: c.key, value }))
}

export async function settle(b: Board, accept?: (view: Surface) => boolean, ms = 1250) {
  const deadline = Date.now() + ms
  let previous: Surface | undefined
  do {
    await b.check()
    const view = await inspectSurface(b)
    requireWeb(
      view.controls.length <= 80 &&
        new Set(view.controls.map((c) => c.key)).size === view.controls.length,
      'AMBIGUOUS',
    )
    if (
      (view.controls.length || Date.now() + ms - deadline >= 150) &&
      equal(view, previous) &&
      (!accept || accept(view))
    ) {
      await b.check()
      return view
    }
    previous = view
    await b.page.waitForTimeout(55)
  } while (Date.now() < deadline)
  throw new WebFailure('LIVE_WEB_UNVERIFIED')
}
// Verify what changed in the addressed record independently of selection
// order and global status messages. A different record must not be edited.
export function rowEffect(before: Surface, after: Surface, c: Control) {
  if (!c.row || !c.collection) return
  const rows = (v: Surface) => {
    const map = new Map<string, string[]>()
    for (const r of v.controls)
      if (r.row && r.collection === c.collection) {
        const entries = map.get(r.row) ?? []
        entries.push(digest(r))
        map.set(r.row, entries)
      }
    return map
  }
  const a = rows(before),
    b = rows(after)
  const first = a.get(c.row),
    last = b.get(c.row)
  a.delete(c.row)
  b.delete(c.row)
  if (!first || equal(first, last) || !equal(a, b)) return
  return { rowEffect: last ? ('changed' as const) : ('unavailable' as const), otherRows: a.size }
}
export function succeeded(before: Surface, after: Surface, step: Step, c: Control) {
  if (equal(before, after) || (c.row && !rowEffect(before, after, c))) return false
  if (c.kind === 'press') return true
  const field = after.controls.find((v) => v.key === c.key)
  return field?.value === (c.kind === 'radio' ? true : step.value)
}
export async function perform(b: Board, before: Surface, step: Step) {
  const c = before.controls.find((x) => x.key === step.key)
  requireWeb(c && !c.disabled && valid(describe(c), step.value), 'CONTROL')
  await actOnSurface(b, c, step.value)
  return settle(b, (view) => succeeded(before, view, step, c))
}
export function stateKey(view: Surface) {
  return digest(
    view.controls.map((c) => [describe(c), c.key, c.disabled, c.kind === 'radio' ? c.value : null]),
  )
}
