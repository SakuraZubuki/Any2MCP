import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { VERSION } from '../version.js'
import { ensureDesktop as check, type DesktopView } from './desktop-host.js'
import { locate, type Candidate } from './desktop.js'
import { suitableForTrial } from './desktop-task-suggest.js'
import { proposeStepper, prepareStepper, type StepperProposal } from './desktop-stepper.js'
import { serveAdjustments, type Adjustment } from './desktop-adjustment.js'
import type { TaskBinding } from './desktop-task.js'
import { hash } from './local.js'

export type ChoiceProposal = {
  approval: string
  title: string
  tool: string
  initial: string
  options: Pick<Candidate, 'name' | 'title'>[]
  stepper?: StepperProposal
}
const stamp = (x: unknown) => hash(JSON.stringify(x))
const suffix = (name: string) =>
  /^[a-zA-Z0-9]+(?:[./-][a-zA-Z0-9]+)? ([a-zA-Z][a-zA-Z0-9]{1,23})$/.exec(name)?.[1]
// Do not interpret a plausible exclusive row as independent switches,
// even if a missing selection or a disabled sibling bars the trial.
export function choiceRow(view: DesktopView, control: DesktopView['controls'][number]) {
  if (control.role !== 'TOGGLE_BUTTON') return false
  const group = suffix(control.label)
  return (
    !!group &&
    view.controls.some(
      (other) =>
        other !== control &&
        other.role === control.role &&
        same(other.path.slice(0, -1), control.path.slice(0, -1)) &&
        suffix(other.label) === group,
    )
  )
}

const safe = (name: string) =>
  name.length <= 64 &&
  name === name.trim() &&
  suitableForTrial(name) &&
  !/\b(play|tap|pause|start|stop|record|increase|decrease|connect|disconnect|enable|disable|launch|apply|sync|restart|confirm|yes|no|ok|cancel)\b/i.test(
    name,
  )

export function choiceApproval(
  window: string,
  plan: Omit<ChoiceProposal, 'approval'>,
  engine = VERSION,
) {
  return stamp([engine, 'choice', window, plan])
}

// A single selected toggle is only a hypothesis. A user can authorize
// experiments on one complete group, never a subset left after filtering.
export function proposeChoice(
  view: DesktopView,
  window: string,
  candidates: Candidate[],
): ChoiceProposal | null {
  if (view.menus !== undefined || view.controls.some((c) => c.kind === 'menu')) return null
  const groups = new Map<string, DesktopView['controls']>()
  for (const c of view.controls) {
    if (c.kind !== 'radio' && c.role !== 'TOGGLE_BUTTON') continue
    const key = JSON.stringify([c.role, c.path.slice(0, -1)])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(c)
  }
  const sets = [...groups.values()].filter((g) => g.length >= 2)
  if (sets.length !== 1) return null
  const controls = sets[0]!
  const active = controls.filter((c) => c.value === true)
  if (
    controls.length > 6 ||
    active.length !== 1 ||
    new Set(controls.map((c) => c.path.at(-1))).size !== controls.length ||
    new Set(controls.map((c) => c.label.normalize('NFKC').toLowerCase())).size !== controls.length
  )
    return null
  const options: ChoiceProposal['options'] = []
  for (const c of controls) {
    if (
      c.disabled ||
      c.groups ||
      !c.path.length ||
      typeof c.value !== 'boolean' ||
      !safe(c.label) ||
      (c.role === 'TOGGLE_BUTTON'
        ? c.kind !== 'press'
        : c.kind !== 'radio' || !['RADIO_BUTTON', 'AXRadioButton'].includes(c.role))
    )
      return null
    const item = candidates.find((i) => i.title === c.label && locate(view, i.control) === c)
    if (!item || !item.name.startsWith('desktop_press_')) return null
    options.push({ name: item.name, title: item.title })
  }
  const common = suffix(options[0]!.title)
  const shared = common && options.every((o) => suffix(o.title) === common)
  if (controls[0]!.role === 'TOGGLE_BUTTON' && !shared) return null
  const title = shared ? common : 'Option'
  const tool = 'desktop_select_' + title.toLowerCase()
  const stepper = proposeStepper(view, window, candidates)
  const plan = { title, tool, initial: active[0]!.label, options, ...(stepper ? { stepper } : {}) }
  return { approval: choiceApproval(window, plan), ...plan }
}

export function choiceActions({ options, stepper }: ChoiceProposal) {
  return [
    ...(stepper ? [stepper.increase.name, stepper.decrease.name] : []),
    ...options.map((o) => o.name),
  ]
}

export async function learnChoice(
  b: TaskBinding,
  proposal: ChoiceProposal,
  expected?: Record<string, unknown>,
) {
  const { options, tool, title, initial, stepper } = proposal
  const offset = stepper ? 2 : 0
  const names = options.map((o) => o.title)
  const positions = options.map((o, i) => {
    const c = b.locate(b.start, offset + i)
    check(
      c && c.label === o.title && !c.disabled && c.value === (o.title === initial),
      'CHOICE_SCOPE',
    )
    return b.start.controls.indexOf(c)
  })
  check(
    same(b.actions, choiceActions(proposal)) &&
      positions.every((i) => i >= 0) &&
      new Set(positions).size === names.length &&
      names.includes(initial),
    'CHOICE_SCOPE',
  )
  const at = (name: string, base = b.start): DesktopView => {
    const controls = [...base.controls]
    positions.forEach((p, i) => {
      controls[p] = { ...controls[p]!, value: names[i] === name }
    })
    return { ...base, controls }
  }
  const setting: Adjustment = {
    kind: 'choice',
    label: title,
    tool,
    description:
      'Select one ' +
      JSON.stringify(title) +
      ' option by its exact label. Other settings stay unchanged. Repeating the current option makes no change.',
    schema: z.enum(names),
    value: (view) => names[positions.findIndex((p) => view.controls[p]!.value === true)]!,
    set: async (view, name) => {
      check(typeof name === 'string' && names.includes(name), 'CHOICE_SCOPE')
      const before = await b.read()
      check(same(before, view), 'CHOICE_CHANGED')
      const i = names.indexOf(name)
      const target = b.locate(before, offset + i)
      check(
        target &&
          target === before.controls[positions[i]!] &&
          target.label === name &&
          !target.disabled &&
          target.value === false &&
          (target.kind === 'radio' || target.role === 'TOGGLE_BUTTON'),
        'CHOICE_CHANGED',
      )
      const { after, applied } = await b.perform(before, target)
      check(
        applied && same(after, at(name, before)) && same(await b.read(), after),
        'CHOICE_READBACK',
      )
      return after
    },
  }
  const numeric = stepper
    ? await prepareStepper({ ...b, actions: b.actions.slice(0, 2) }, stepper, expected)
    : undefined
  const cycle = [...names.filter((n) => n !== initial), initial]
  const alternate = cycle[0]!
  const states = [stamp(b.start), ...cycle.map((n) => stamp(at(n)))]
  // Verify a mixed sequence as well as each axis on its own. In particular
  // switching back to the initial choice must not reset the numeric value.
  const increment = numeric && stepper ? stepper.initial + numeric.step : undefined
  const combined =
    numeric && increment !== undefined
      ? [
          states[0],
          states[1],
          stamp(numeric.at(increment, at(alternate))),
          stamp(numeric.at(increment)),
          states[0],
        ]
      : undefined
  const evidence = { repeats: 2, states, ...(combined ? { combined } : {}) }
  if (expected) {
    check(
      same(expected.choiceProposal, proposal) &&
        same(expected.choiceEvidence, evidence) &&
        (!!numeric ||
          (expected.stepperProposal === undefined && expected.stepperEvidence === undefined)),
      'CHOICE_PROOF',
    )
  } else {
    for (let pass = 0; pass < 2; pass++) {
      let view = pass || numeric ? await b.next() : await b.read()
      check(same(view, b.start), 'CHOICE_RESET')
      const observed = [stamp(view)]
      for (const n of cycle) {
        view = await setting.set(view, n)
        observed.push(stamp(view))
      }
      check(same(states, observed) && same(view, b.start), 'CHOICE_RESET')
      if (numeric && stepper && increment !== undefined) {
        const mixed = [stamp(view)]
        for (const [control, value] of [
          [setting, alternate],
          [numeric.setting, increment],
          [setting, initial],
          [numeric.setting, stepper.initial],
        ] as const) {
          view = await control.set(view, value)
          mixed.push(stamp(view))
        }
        check(same(mixed, combined) && same(view, b.start), 'CHOICE_RESET')
      }
    }
  }
  return serveAdjustments(
    b,
    { choiceProposal: proposal, choiceEvidence: evidence, ...numeric?.identity },
    numeric ? [setting, numeric.setting] : [setting],
  )
}
