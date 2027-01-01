import { isDeepStrictEqual as same } from 'node:util'
import { effectSamples } from './desktop-effect-samples.js'
import { ensureDesktop as check, type DesktopView } from './desktop-host.js'
import type { TaskBinding } from './desktop-task.js'
import { suitableForTrial } from './desktop-task-suggest.js'
import { inspect, locate } from './desktop.js'
import { hash } from './local.js'

type Field = { name: string; title: string }
export type FieldTrial = {
  tool: string
  input: string
  before: string
  after: string
  changed: string[]
  echoes: string[]
}
export type FieldEvidence = { trials: FieldTrial[]; repeats: 2 }
export type PassiveGroup = { title: string; count: number }

const stamp = (view: DesktopView) => hash(JSON.stringify(view))
const title = (c: DesktopView['controls'][number]) => [...(c.groups ?? []), c.label].join(' › ')

// Match inspect's display identity, but require every member of a collision
// to have the same literal caption and ancestry. Never promote it to a tool.
export function passiveGroups(view: DesktopView): PassiveGroup[] {
  const visible = new Set(inspect(view).map((c) => c.title.normalize('NFC')))
  const groups = new Map<string, DesktopView['controls']>()
  for (const c of view.controls) {
    const key = title(c).normalize('NFC')
    if (visible.has(key)) continue
    const members = groups.get(key) ?? []
    members.push(c)
    groups.set(key, members)
  }
  const result: PassiveGroup[] = []
  for (const members of groups.values()) {
    const first = members[0]!
    if (
      members.length >= 2 &&
      suitableForTrial(title(first), 'read') &&
      members.every(
        (c) =>
          c.kind === 'text' &&
          c.label === first.label &&
          same(c.groups, first.groups) &&
          c.selected === undefined &&
          typeof c.value === 'string' &&
          c.value.trim(),
      )
    )
      result.push({ title: title(first), count: members.length })
  }
  return result
}

// A number can be mirrored by a text field with extra decimal places.
function echo(value: number | string, requested: number | string) {
  if (value === requested) return true
  return (
    typeof requested === 'number' &&
    typeof value === 'string' &&
    /^-?(?:0|[1-9][0-9]*)(?:\.0+)?$/.test(value) &&
    Number(value) === requested
  )
}

export async function probeFields(
  b: TaskBinding,
  inputs: (Field & { samples: string[] })[],
  outputs: Field[],
  passive?: PassiveGroup[],
): Promise<FieldEvidence> {
  const { start } = b
  if (passive !== undefined) check(same(passive, passiveGroups(start)), 'FIELD_SCOPE')
  const observedTitles = new Set(passive?.map((group) => group.title))
  check(
    inputs.length >= 1 &&
      inputs.length <= 8 &&
      outputs.length >= 1 &&
      outputs.length + (passive ?? []).reduce((n, group) => n + group.count, 0) <= 16 &&
      same(
        b.actions,
        inputs.map((f) => f.name),
      ) &&
      new Set(b.actions).size === inputs.length &&
      new Set(outputs.map((f) => f.name)).size === outputs.length,
    'FIELD_SCOPE',
  )
  // Resolve both halves of the approved identity before starting any trial.
  const candidates = inspect(start).map(({ name, title, control }) => ({
    name,
    title,
    field: locate(start, control),
  }))
  const fields = outputs.map(({ name, title }, index) => {
    const c = candidates.find((item) => item.name === name && item.title === title)?.field
    check(c && ['range', 'text', 'multiline'].includes(c.kind), 'FIELD_SCOPE')
    return { name, title, index, slot: start.controls.indexOf(c), numeric: c.kind === 'range' }
  })
  const setters = inputs.map(({ name, title, samples }, i) => {
    const field = fields.find((f) => f.name === name && f.title === title)
    const c = b.locate(start, i)
    check(
      field && c && c === start.controls[field.slot] && same(samples, effectSamples(c)),
      'FIELD_SCOPE',
    )
    return { ...field, samples: [...samples], i }
  })

  // Unapproved duplicate displays must still be exact integer mirrors.
  // Neither group contributes inputs, outputs or dependency observations.
  const shadows = start.controls.flatMap((c, i) =>
    c.kind === 'text' &&
    start.controls.some(
      (other) =>
        other !== c &&
        other.kind === 'text' &&
        other.label === c.label &&
        same(other.groups, c.groups),
    ) &&
    !candidates.some((item) => item.field === c)
      ? [i]
      : [],
  )
  const mirrors = shadows.filter((i) => !observedTitles.has(title(start.controls[i]!)))
  const allowed = new Set([...fields.map((f) => f.slot), ...shadows])
  const layout = (v: DesktopView) => ({
    ...v,
    lines: [],
    controls: v.controls.map((c, i) => (allowed.has(i) ? { ...c, value: '' } : c)),
  })
  const fixed = layout(start)
  function observe(v: DesktopView) {
    check(same(layout(v), fixed), 'FIELD_CHANGED')
    const readings = b.readings(v)
    return fields.map(({ slot, name, numeric }) => {
      const c = v.controls[slot]!
      const text = c.value
      check(typeof text === 'string' && readings[name] === text, 'FIELD_READBACK')
      if (!numeric) return text
      const n = Number(text)
      check(text.trim() && Number.isFinite(n) && n >= c.min! && n <= c.max!, 'FIELD_READBACK')
      return n
    })
  }
  const initial = stamp(start)
  observe(start)
  async function fresh() {
    const v = await b.next()
    check(stamp(v) === initial, 'FIELD_RESET')
    return v
  }

  const trials: FieldTrial[] = []
  for (let round = 0; round < 3; round++) {
    // An input can be inert until a second value is set. If reversing
    // the order revealed such a dependency, defer that input in the last
    // round. The approved samples, write budget and replay rules are fixed.
    const order = round === 1 ? [...setters].reverse() : [...setters]
    if (round === 2) {
      const delayed = new Set(
        setters.filter(
          ({ i }) =>
            trials[i]!.changed.length === 0 && trials[trials.length - 1 - i]!.changed.length > 0,
        ),
      )
      order.sort((a, b) => Number(delayed.has(a)) - Number(delayed.has(b)))
    }
    const offset = trials.length
    for (let pass = 0; pass < 2; pass++) {
      let view = await fresh()
      let values = observe(view)
      for (const [step, { i, slot, name, numeric, samples, index }] of order.entries()) {
        const c = b.locate(view, i)
        check(c && !c.disabled && c === view.controls[slot], 'FIELD_CHANGED')
        // Earlier steps may have changed this field through a coupled control.
        const startAt = (i + round) % samples.length
        const input = [...samples.slice(startAt), ...samples.slice(0, startAt)].find((s) =>
          numeric ? Number(c.value) !== Number(s) : c.value !== s,
        )
        check(input, 'FIELD_VALUE')
        const requested = numeric ? Number(input) : input
        const before = stamp(view)
        const previous = mirrors.map((j) => view.controls[j]!.value)
        const { after, applied } = await b.perform(view, c, requested)
        check(applied, 'FIELD_VALUE')
        const now = observe(after)
        check(now[index] === requested, 'FIELD_VALUE')
        for (const [k, j] of mirrors.entries()) {
          const text = after.controls[j]!.value
          if (text !== previous[k])
            check(
              numeric &&
                Number.isSafeInteger(values[index]) &&
                previous[k] === String(values[index]) &&
                text === input,
              'FIELD_CHANGED',
            )
        }
        const observed = stamp(after)
        check(observed === stamp(await b.read()), 'FIELD_READBACK')
        const changed: string[] = [],
          echoes: string[] = []
        for (const [j, field] of fields.entries()) {
          if (field.slot === slot || values[j] === now[j]) continue
          changed.push(field.name)
          if (echo(now[j]!, requested)) echoes.push(field.name)
        }
        const trial = { tool: name, input, before, after: observed, changed, echoes }
        if (pass) check(same(trial, trials[offset + step]), 'FIELD_REPEAT')
        else trials.push(trial)
        view = after
        values = now
      }
    }
  }
  await fresh()
  return { trials, repeats: 2 }
}
