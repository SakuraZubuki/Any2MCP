import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Page } from 'playwright-core'
import { inspect, selectors, type Layout } from '../widget/dom.js'
import { WidgetFailure } from '../widget/page.js'
import { record, type Menu } from './record.js'

export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const unique = (limit: number) =>
  z
    .array(digest)
    .min(1)
    .max(limit)
    .refine((v) => new Set(v).size === v.length)
export const recording = z.strictObject({
  version: z.literal(1),
  target: digest,
  fields: unique(3),
  buttons: unique(4),
  displays: unique(4),
  binding: digest,
})
type Recording = z.infer<typeof recording>
type Identities = Pick<Recording, 'fields' | 'buttons' | 'displays'>
type Pinned = {
  documentDigest: string
  layoutDigest: string
  route: { fields: number[]; button: number; output: number }
}

// Bind each ordered identity list to the exact page, initial layout and
// demonstrated route. A later relocation must re-bind all three together.
export function pin(url: string, base: Pinned, ids: Identities): Recording {
  const target = hash(url)
  return { version: 1, target, ...ids, binding: binding(target, base, ids) }
}
function binding(target: string, base: Pinned, ids: Identities) {
  return hash(
    JSON.stringify([
      'show-v1',
      target,
      base.documentDigest,
      base.layoutDigest,
      base.route.fields,
      base.route.button,
      base.route.output,
      ids.fields,
      ids.buttons,
      ids.displays,
    ]),
  )
}
export function validRecording(
  c: Pinned & {
    recorded?: Recording
    training: number
    heldOut: number
    inputs: { name: string }[]
    buttons: number
    displays: number
  },
) {
  const r = c.recorded
  return (
    !r ||
    (c.training === 2 &&
      c.heldOut === 1 &&
      c.inputs.every((f, i) => f.name === 'field' + (i + 1)) &&
      r.fields.length === c.inputs.length &&
      r.buttons.length === c.buttons &&
      r.displays.length === c.displays &&
      r.binding === binding(r.target, c, r))
  )
}

// Called only on the initial blank screen, before the recording banner or
// example values exist. Use displayed labels, never ID selectors or positions.
function identities({ sel, menus }: { sel: typeof selectors; menus?: (Menu | null)[] }) {
  const clean = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim()
  const fields = Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(sel.inputs),
  )
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(sel.buttons))
  const displays = Array.from(document.querySelectorAll<HTMLElement>(sel.outputs))
  const attrs = (el: HTMLElement, names: string[]) => names.map((name) => el.getAttribute(name))
  function group(elements: HTMLElement[], titles: string[], extra: string[]) {
    const visible = new Set<string>(),
      accessible = new Set<string>()
    const result = []
    const key = (s: string) => s.normalize('NFKC').toLowerCase()
    for (const [index, el] of elements.entries()) {
      const label = clean(titles[index]!)
      const aria = el.getAttribute('aria-label')
      const alias = aria === null ? label : clean(aria)
      if ([label, alias].some((s) => !s || s.length > 120 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(s)))
        return null
      if (visible.has(key(label)) || accessible.has(key(alias))) return null
      visible.add(key(label))
      accessible.add(key(alias))
      result.push([el.tagName, label, ...attrs(el, ['aria-label', 'role', 'title', ...extra])])
    }
    return result
  }
  const labels = fields.map(
    (el, i) => menus?.[i]?.title ?? (el.labels?.length === 1 ? el.labels[0]!.innerText : ''),
  )
  const inputs = group(fields, labels, [
    'type',
    'min',
    'max',
    'step',
    'required',
    'minlength',
    'maxlength',
    'inputmode',
    'placeholder',
    'autocomplete',
    'aria-required',
    'aria-valuemin',
    'aria-valuemax',
  ])
  const actions = group(
    buttons,
    buttons.map((el) => el.innerText),
    ['type', 'aria-pressed', 'aria-disabled'],
  )
  const outputs = group(
    displays,
    displays.map((el) => el.innerText),
    ['aria-live', 'aria-atomic'],
  )
  if (!inputs || !actions || !outputs) return null
  menus?.forEach((menu, i) => {
    if (menu && inputs[i]) inputs[i].push(JSON.stringify(menu.options))
  })
  return { inputs, actions, outputs }
}

// Append public menu metadata only for recorded mixed calculators. Preserve the
// exact layout fingerprint used by older numeric and generic widget contracts.
export type RecordedLayout = Layout & { menus?: (Menu | null)[] }
export async function readLayout(page: Page, filled = false): Promise<RecordedLayout> {
  const preflight = await page.evaluate(record, {
    sel: selectors,
    probe: filled ? ('filled' as const) : true,
  })
  if (!('ready' in preflight)) throw new WidgetFailure(filled ? 'WIDGET_CHANGED' : 'SHOW_SURFACE')
  const layout = await page.evaluate(inspect, selectors)
  const { menus } = preflight
  if (menus) {
    if (
      menus.length !== layout.fields.length ||
      layout.fields.some((field, i) =>
        field.kind === 'select'
          ? !isDeepStrictEqual(
              field.choices,
              menus[i]?.options.slice(1).map(([code]) => code),
            )
          : menus[i] !== null,
      )
    )
      throw new WidgetFailure('WIDGET_CHANGED')
    return { ...layout, menus }
  }
  return layout
}
export async function observe(page: Page) {
  const layout = await readLayout(page)
  const surface = await page.evaluate(identities, { sel: selectors, menus: layout.menus })
  if (!surface && layout.menus) throw new WidgetFailure('SHOW_IDENTITY_MISSING')
  if (!surface) return { layout, ids: null }
  if (
    surface.inputs.length !== layout.fields.length ||
    surface.actions.length !== layout.labels.length ||
    surface.outputs.length !== layout.displays.length
  )
    throw new WidgetFailure('SHOW_SURFACE')
  const encode = (role: string, rows: (string | null)[][]) =>
    rows.map((row) => hash(JSON.stringify([role, ...row])))
  return {
    layout,
    ids: {
      fields: encode('field', surface.inputs),
      buttons: encode('button', surface.actions),
      displays: encode('display', surface.outputs),
    },
  }
}
