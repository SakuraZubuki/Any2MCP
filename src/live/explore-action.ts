import { z } from 'zod'
import { isDeepStrictEqual as equal } from 'node:util'
import { digest, requireWeb, WebFailure, type Board } from './web-page.js'
import { actOnSurface, inspectSurface, type Control, type Surface } from './surface.js'

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const label = z.string().min(1).max(160)
const sitePath = z
  .string()
  .max(257)
  .regex(/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.html$/)
const kind = z.enum(['link', 'press', 'text', 'number', 'range', 'select', 'check', 'radio'])
const descriptor = z.strictObject({
  key: hash,
  destination: sitePath.optional(),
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
  sourcePage: sitePath.optional(),
  arrivedAt: sitePath.optional(),
  rowEffect: z.enum(['changed', 'unavailable', 'opened']).optional(),
  dialogEffect: z.enum(['opened', 'closed', 'updated', 'unchanged']).optional(),
  dialogKey: hash.optional(),
  dialogOpener: hash.optional(),
  dialogTitle: z.string().max(160).optional(),
  otherRows: z.int().nonnegative().max(79).optional(),
  example: z.strictObject({ before: z.string().max(128), after: z.string().max(192) }).optional(),
  revealed: z.array(label).max(80),
})
export const evidence = observation
  .extend({
    control: descriptor,
    secondRow: observation.optional(),
    secondDialog: observation.optional(),
  })
  .refine(
    ({
      control,
      rowEffect,
      sourcePage,
      arrivedAt,
      otherRows,
      secondRow,
      secondDialog,
      path,
      dialogKey,
      dialogTitle,
      dialogOpener,
      dialogEffect,
    }) => {
      if (control.kind === 'link') {
        if (
          !sourcePage ||
          !arrivedAt ||
          control.destination !== arrivedAt ||
          sourcePage === arrivedAt ||
          control.row ||
          dialogKey ||
          path.at(-1)?.value !== undefined
        )
          return false
      } else if (control.destination || arrivedAt) return false
      if ((dialogKey === undefined) !== (dialogTitle === undefined)) return false
      if (dialogEffect && (!dialogKey || control.kind !== 'press')) return false
      if ((dialogEffect === 'updated' || dialogEffect === 'unchanged') !== !!dialogOpener)
        return false
      if (control.row && (rowEffect === 'opened') !== (dialogEffect === 'opened')) return false
      if (
        secondDialog &&
        (control.row ||
          (dialogEffect !== 'updated' && dialogEffect !== 'unchanged') ||
          secondDialog.dialogEffect !== dialogEffect ||
          secondDialog.sourcePage !== sourcePage ||
          secondDialog.dialogKey !== dialogKey ||
          secondDialog.dialogOpener !== dialogOpener ||
          secondDialog.path.at(-1)?.key !== path.at(-1)?.key ||
          equal(secondDialog.path, path))
      )
        return false
      if (!control.row) return !secondRow && rowEffect === undefined && otherRows === undefined
      if (!rowEffect || otherRows === undefined) return false
      return (
        !secondRow ||
        ((secondRow.otherRows ?? 0) > 0 &&
          secondRow.sourcePage === sourcePage &&
          secondRow.rowEffect === rowEffect &&
          secondRow.dialogKey === dialogKey &&
          secondRow.dialogEffect === dialogEffect &&
          secondRow.path.at(-1)?.key !== path.at(-1)?.key)
      )
    },
  )
export type Evidence = z.infer<typeof evidence>
const documents = z.strictObject({
  key: hash,
  titleKey: hash,
  bodyKey: hash,
  createKey: hash,
  draft: label.optional(),
  search: z
    .strictObject({
      key: hash,
      trials: z
        .array(
          z.strictObject({
            query: label,
            matches: z.array(label).max(2),
            before: hash,
            filtered: hash,
            restored: hash,
          }),
        )
        .length(4),
    })
    .optional(),
  trials: z
    .array(
      z.strictObject({
        from: label,
        to: label,
        before: hash,
        after: hash,
        body: hash,
      }),
    )
    .length(2),
})
export type DocumentEvidence = z.infer<typeof documents>
export const profile = z.strictObject({
  documents: documents.optional(),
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
    view.path === e.sourcePage &&
    equal(describe(c), e.control) &&
    (!e.control.row ||
      e.secondRow !== undefined ||
      (c.key === e.path.at(-1)!.key && digest(view) === e.before))
  )
}
export function toolNames(actions: Evidence[]) {
  const result = new Map<string, string>()
  for (const { control: c } of actions) {
    const verb =
      c.kind === 'link'
        ? 'open'
        : c.kind === 'press'
          ? 'press'
          : c.kind === 'radio'
            ? 'choose'
            : 'set'
    const slug = c.label
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32)
    const stem = c.destination
      ?.split('/')
      .at(-1)
      ?.replace(/\.html$/, '')
      .replace(/-/g, '_')
      .toLowerCase()
      .slice(0, 32)
    const base = 'web_' + verb + '_' + (slug || stem || c.kind + '_' + c.key.slice(0, 7))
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
  if (c.kind === 'link' || c.kind === 'press' || c.kind === 'radio') return {}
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
  if (c.kind === 'link' || c.kind === 'press' || c.kind === 'radio')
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
function rows(v: Surface, c: Control) {
  const map = new Map<string, string[]>()
  for (const r of v.controls)
    if (r.row && r.collection === c.collection) {
      const entries = map.get(r.row) ?? []
      entries.push(digest(r))
      map.set(r.row, entries)
    }
  return map
}
function compareRows(before: Surface, after: Surface, c: Control) {
  if (!c.row || !c.collection) return
  const a = rows(before, c),
    b = rows(after, c)
  const first = a.get(c.row),
    last = b.get(c.row)
  a.delete(c.row)
  b.delete(c.row)
  if (!first || !equal(a, b)) return
  const effect = !last ? 'unavailable' : equal(first, last) ? 'unchanged' : 'changed'
  return { effect, otherRows: a.size } as const
}

// A dialog replaces the entire visible view. Keep the opener in memory
// until the dialog closes, without exposing any background controls.
type Origin = { before: Surface; control: Control }
export type Focus = { key: string; origin?: Origin }
export function initialFocus(view: Surface): Focus | undefined {
  return view.dialog && { key: view.dialog.key }
}
export function verifyFocus(view: Surface, focus?: Focus) {
  requireWeb(view.dialog?.key === focus?.key, 'DIALOG')
  if (!focus?.origin) return
  const { before, control } = focus.origin
  // A literal, separate line must identify exactly one of the rows.
  const lines = new Set(
    view.text.split(/\n+/).map((line) => line.trim().replace(/\s+/gu, ' ').normalize('NFC')),
  )
  const matches = [...rows(before, control).keys()].filter((row) => lines.has(row))
  requireWeb(matches.length === 1 && matches[0] === control.row, 'DIALOG_ROW')
}
type Effect = Pick<
  Evidence,
  'rowEffect' | 'otherRows' | 'dialogEffect' | 'dialogKey' | 'dialogTitle' | 'dialogOpener'
>
export async function perform(b: Board, before: Surface, step: Step, focus?: Focus) {
  verifyFocus(before, focus)
  const c = before.controls.find((x) => x.key === step.key)
  requireWeb(c && !c.disabled && valid(describe(c), step.value), 'CONTROL')
  await actOnSurface(b, c, step.value)
  const after = await settle(b, (view) => {
    if (c.kind === 'link')
      return view.path === c.destination && before.path !== view.path && !view.dialog
    requireWeb(view.path === before.path, 'DENIED')
    if (equal(before, view)) return false
    if (c.kind !== 'press') {
      const field = view.controls.find((v) => v.key === c.key)
      if (field?.value !== (c.kind === 'radio' ? true : step.value)) return false
    }
    if (c.row && !view.dialog) {
      const result = compareRows(before, view, c)
      return !!result && result.effect !== 'unchanged'
    }
    return true
  })
  const dialog = before.dialog ?? after.dialog
  const effect: Effect = dialog ? { dialogKey: dialog.key, dialogTitle: dialog.title } : {}
  let next = focus
  let returned: { row: string; otherRows: number } | undefined
  if (!before.dialog && after.dialog) {
    requireWeb(c.kind === 'press', 'DIALOG')
    next = { key: after.dialog.key }
    effect.dialogEffect = 'opened'
    if (c.row) {
      next.origin = { before, control: c }
      effect.rowEffect = 'opened'
      effect.otherRows = rows(before, c).size - 1
    }
  } else if (before.dialog && !after.dialog) {
    requireWeb(c.kind === 'press' && !c.row, 'DIALOG')
    effect.dialogEffect = 'closed'
    if (focus?.origin) {
      const origin = focus.origin
      const result = compareRows(origin.before, after, origin.control)
      requireWeb(result && result.effect !== 'unavailable', 'ROW_EFFECT')
      effect.dialogOpener = origin.control.family
      effect.dialogEffect = result.effect === 'changed' ? 'updated' : 'unchanged'
      returned = { row: origin.control.row!, otherRows: result.otherRows }
    }
    next = undefined
  } else if (c.row) {
    const result = compareRows(before, after, c)
    requireWeb(result && result.effect !== 'unchanged', 'ROW_EFFECT')
    effect.rowEffect = result.effect
    effect.otherRows = result.otherRows
  }
  verifyFocus(after, next)
  return { after, effect, focus: next, returned }
}
export function stateKey(view: Surface) {
  return digest([
    view.path,
    view.dialog?.key,
    view.controls.map((c) => [describe(c), c.key, c.disabled, c.kind === 'radio' ? c.value : null]),
  ])
}
