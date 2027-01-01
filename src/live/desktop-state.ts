import { z } from 'zod'
import { ensureDesktop as check } from './desktop-host.js'
import { desktopLabel, hash, statePlan, taskString } from './local.js'

export type StatePlan = z.infer<typeof statePlan>
const title = z.string().max(240)
const integer = /^-?(?:0|[1-9][0-9]*)(?:\.0+)?$/
const control = z
  .strictObject({
    kind: z.enum(['choice', 'range', 'check']),
    label: desktopLabel,
    tool: z.string().regex(/^desktop_(?:select|set)_[a-z0-9_]{1,48}$/),
    value: z.union([desktopLabel, z.boolean()]),
  })
  .refine((c) => {
    if (c.kind === 'choice')
      return typeof c.value === 'string' && c.tool.startsWith('desktop_select_')
    if (!c.tool.startsWith('desktop_set_')) return false
    if (c.kind === 'check') return typeof c.value === 'boolean'
    return (
      typeof c.value === 'string' &&
      integer.test(c.value) &&
      Number.isSafeInteger(Number(c.value)) &&
      !Object.is(Number(c.value), -0)
    )
  })
export const stateView = z
  .strictObject({
    title,
    text: z.union([z.literal(''), taskString]),
    controls: z.array(control).min(1).max(8),
  })
  .refine(
    ({ controls, text }) =>
      new Set(controls.map((c) => c.tool)).size === controls.length &&
      (text === ''
        ? controls.every((c) => c.kind !== 'choice')
        : controls.map((c) => c.value).join('\n') === text),
  )
export type StateView = z.infer<typeof stateView>
export const documentView = z.strictObject({
  title,
  text: z.literal(''),
  controls: z.tuple([
    z.strictObject({
      kind: z.literal('multiline'),
      label: desktopLabel,
      value: z.union([z.literal(''), taskString]),
      tool: z.string().regex(/^desktop_set_[a-z0-9_]{1,51}$/),
    }),
  ]),
})
export type DocumentView = z.infer<typeof documentView>

// Parse views into the same field order on both sides of the MCP boundary.
export const stateStamp = (view: unknown) => hash(JSON.stringify(view))
function field(view: StateView, tool: string) {
  const c = view.controls.find((c) => c.tool === tool)
  check(c, 'CHAIN_FIELDS')
  return c
}
export function stateValue(view: StateView, tool: string) {
  const c = field(view, tool)
  return c.kind === 'range' ? Number(c.value) : c.value
}

// A range input is an integer even when the native field shows e.g. 34.0.
// Only the addressed value and its exact text projection may change.
export function changeState(view: StateView, tool: string, value: unknown): StateView {
  const c = field(view, tool)
  const typed =
    c.kind === 'range'
      ? Number.isSafeInteger(value) && !Object.is(value, -0)
      : c.kind === 'choice'
        ? typeof value === 'string'
        : typeof value === 'boolean'
  check(typed, 'CHAIN_INPUT')
  const rendered =
    c.kind === 'range' ? String(value) + (String(c.value).match(/\.0+$/)?.[0] ?? '') : value
  const controls = view.controls.map((item) => (item === c ? { ...item, value: rendered } : item))
  const next = stateView.safeParse({
    ...view,
    controls,
    text: view.text ? controls.map((item) => item.value).join('\n') : '',
  })
  check(next.success, 'CHAIN_INPUT')
  return next.data
}
export function projectState(view: StateView, read?: string, labels = false) {
  if (labels) {
    check(
      !read &&
        view.text === '' &&
        view.controls.every((c) => !/[=\u2028\u2029]/u.test(c.label)) &&
        new Set(view.controls.map((c) => c.label.normalize('NFC'))).size === view.controls.length,
      'CHAIN_HANDOFF',
    )
    const text = view.controls.map((c) => c.label + '=' + String(c.value)).join('\n')
    check(taskString.safeParse(text).success, 'CHAIN_HANDOFF')
    return text
  }
  check(read ? view.text === '' : view.text !== '', 'CHAIN_HANDOFF')
  return read ? String(field(view, read).value) : view.text
}
