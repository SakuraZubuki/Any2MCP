import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { ensureDesktop as check, type DesktopView } from './desktop-host.js'
import type { TaskBinding } from './desktop-task.js'
import type { LiveApp, LiveTool } from './types.js'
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

export function renderRange(value: unknown, current: unknown) {
  return String(value) + (String(current).match(/\.0+$/)?.[0] ?? '')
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
  const rendered = c.kind === 'range' ? renderRange(value, c.value) : value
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

const readers = {
  choice: 'Read the current selection and any observed numeric setting.',
  stepper: 'Read the observed numeric setting.',
  settings: 'Read the verified settings in the current desktop window.',
}
type Mode = keyof typeof readers
type Value = string | number | boolean
type Control = StateView['controls'][number]
type Descriptor<T extends Value = Value> = Omit<Control, 'value'> & {
  description: string
  schema: z.ZodType<T>
}
export type Adjustment<T extends Value = string | number> = Descriptor<T> & {
  value: (view: DesktopView) => Value
  set: (before: DesktopView, value: T) => Promise<DesktopView>
}

// Runtime publication and offline upgrade checks must expose identical contracts.
export function adjustmentContracts(mode: Mode, settings: Descriptor[]): Omit<LiveTool, 'run'>[] {
  return [
    { name: 'desktop_read', description: readers[mode], inputSchema: {}, mutates: false },
    ...settings.map(({ tool, description, schema }) => ({
      name: tool,
      description,
      inputSchema: { value: schema },
      mutates: true,
    })),
  ]
}

// All setters share one verified full window. Each setter checks its own transition
// and independent readback before returning the next observation to this session.
export function serveAdjustments<T extends Value>(
  b: TaskBinding,
  identity: LiveApp['identity'],
  mode: Mode,
  settings: Adjustment<T>[],
): LiveApp {
  let last = b.start,
    busy = false,
    closed = false
  const changed = mode.toUpperCase() + '_CHANGED'
  async function close() {
    if (!closed) {
      closed = true
      await b.close()
    }
  }
  async function run(setting?: Adjustment<T>, value?: T) {
    check(!busy && !closed, 'SESSION')
    busy = true
    try {
      const before = await b.read()
      check(same(before, last), changed)
      const current = setting?.value(before)
      const target =
        typeof value === 'number' && typeof current === 'string'
          ? renderRange(value, current)
          : value
      const applied = !!setting && value !== undefined && current !== target
      if (applied) {
        last = await setting.set(before, value)
        check(setting.value(last) === target, changed)
      }
      const controls = settings.map(({ kind, label, tool, value }) => {
        const raw = value(last)
        return { kind, label, tool, value: typeof raw === 'number' ? String(raw) : raw }
      })
      return {
        title: last.title,
        text: mode === 'settings' ? '' : controls.map((c) => c.value).join('\n'),
        controls,
        ...(setting ? { applied, ...(!applied ? { reason: 'Already set.' } : {}) } : {}),
      }
    } catch (error) {
      await close()
      throw error
    } finally {
      busy = false
    }
  }
  return {
    identity,
    close,
    tools: adjustmentContracts(mode, settings).map((tool, index) => ({
      ...tool,
      run: async (input) => {
        const parsed = z.strictObject(tool.inputSchema).safeParse(input)
        check(parsed.success, 'INPUT')
        return index ? run(settings[index - 1], parsed.data.value as T) : run()
      },
    })),
  }
}
