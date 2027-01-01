import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { VERSION } from '../version.js'
import { control, ensureDesktop as check } from './desktop-host.js'
import { effectName } from './desktop-effects.js'
import { keypadPlans } from './desktop-operations.js'
import { digitForLabel } from './desktop-keypad.js'
import { suitableForTrial } from './desktop-task-suggest.js'
import type { GoalChoice } from './desktop-goals.js'
import type { Candidate } from './desktop.js'
import {
  desktopSelection,
  hash,
  jsonFile,
  windowSuggestions,
  type DesktopSource,
  type WindowPlan,
  type WindowSuggestions,
} from './local.js'

export type Inventory = {
  inputs: Candidate[]
  outputs: Candidate[]
  buttons: Candidate[]
  menuItems: Candidate[]
  keypad: ReturnType<typeof keypadPlans>
}

function formName(tools: string[], result: string) {
  const part = (s: string) => s.replace(/^desktop_(?:set|press)_/, '')
  const name = 'desktop_form_' + part(result) + '_from_' + tools.map(part).join('_')
  return name.length <= 63 ? name : name.slice(0, 50) + '_' + hash(name).slice(0, 12)
}

const includes = (items: Candidate[], name: string) => items.some((c) => c.name === name)
function canonical(plans: WindowPlan[], inventory: Inventory) {
  const { inputs, outputs, buttons, menuItems, keypad } = inventory
  const menus = new Set<string>()
  const selected = [...new Set(plans.flatMap((p) => p.tools))]
  if (selected.length > 16) return
  for (const { kind, tools, name, result } of plans) {
    const first = tools[0]!,
      last = tools.at(-1)!
    if (kind === 'keypad') {
      if (!keypad.some((k) => k.name === name && same(tools, k.tools))) return
      continue
    }
    if (kind === 'form') {
      if (!result || !includes(outputs, result) || name !== formName(tools, result)) return
      const fields = includes(buttons, last) ? tools.slice(0, -1) : tools
      if (!fields.length || fields.length > 3 || !fields.every((f) => includes(inputs, f))) return
      continue
    }
    const field = inputs.find((c) => c.name === first)
    if (!field || name !== effectName(last)) return
    if (tools.length === 2 && includes(buttons, last)) continue
    if (tools.length === 3 && field.control.kind !== 'multiline') return
    const root = menuItems.find((c) => c.name === last)?.control.groups?.[0]
    if (
      !root ||
      !tools
        .slice(1)
        .every((t) => menuItems.some((c) => c.name === t && c.control.groups?.[0] === root))
    )
      return
    menus.add(root)
  }
  return { selected, menus: [...menus] }
}

export function inventory(candidates: Candidate[], eligible: Candidate[]): Inventory {
  const field = (c: Candidate) => ['text', 'multiline', 'range'].includes(c.control.kind)
  const safe = eligible.filter((c) => suitableForTrial(c.title))
  return {
    inputs: safe.filter(field),
    outputs: candidates.filter((c) => field(c) && suitableForTrial(c.title, 'read')),
    buttons: safe.filter(
      (c) => c.control.kind === 'press' && !/\bmenu\b|菜单|選單/iu.test(c.control.label),
    ),
    menuItems: safe.filter((c) => c.control.kind === 'menu'),
    keypad: keypadPlans(candidates),
  }
}

// Use the same canonical payload for display, approval, and startup. Bind
// human-visible labels as well as the window, target image and ordered tools.
function digest(
  window: string,
  candidates: Candidate[],
  { menus, plans }: WindowSuggestions,
  engine = VERSION,
) {
  return hash(JSON.stringify([engine, window, candidates, menus, plans]))
}

export function suggestionFor(
  approval: string,
  candidates: Candidate[],
  inventory: Inventory,
  menus: string[],
  choices: GoalChoice[],
): WindowSuggestions | null {
  const plans = choices.map((choice) => {
    const { kind } = choice
    if (kind === 'keypad') {
      const entry = inventory.keypad.find((k) => k.name === choice.name)
      if (!entry) return null
      return { kind, name: entry.name, tools: entry.tools }
    }
    if (kind === 'effect') {
      const tools = choice.controls.map((c) => c.name)
      return tools.length ? { kind, name: effectName(tools.at(-1)!), tools } : null
    }
    const tools = choice.inputs.map((c) => c.name)
    if (choice.button) tools.push(choice.button.name)
    const result = choice.output.name
    return { kind, name: formName(tools, result), tools, result }
  })
  const parsed = windowSuggestions.safeParse({ approval, menus, plans })
  if (!parsed.success || !same(canonical(parsed.data.plans, inventory)?.menus, menus)) return null
  return { ...parsed.data, approval: digest(approval, candidates, parsed.data) }
}

// Validate the data without changing the order of properties covered by the digest.
export const windowCandidate = z.strictObject({
  name: z.string(),
  title: z.string(),
  control: z.strictObject(control.shape).omit({ disabled: true, selected: true, value: true }),
})
export function uniqueCandidates(candidates: Candidate[]) {
  return (
    desktopSelection.safeParse(candidates.map((c) => c.name)).success &&
    candidates.every(
      ({ title, control: c }) => title === [...(c.groups ?? []), c.label].join(' › '),
    ) &&
    new Set(candidates.map((c) => c.title.normalize('NFC'))).size === candidates.length
  )
}

const preview = z.object({
  version: z.literal(1),
  application: z.literal('desktop'),
  edit: z.literal(false),
  actions: z.tuple([z.literal('desktop_read')]),
  identity: z.object({
    approval: z.string().regex(/^[a-f0-9]{64}$/),
    candidates: z.array(z.custom<Candidate>((c) => windowCandidate.safeParse(c).success)).max(64),
    trials: z.tuple([]),
  }),
  suggestions: windowSuggestions,
})

// Read data only. Never obtain the application, executable or grants from
// the report. No request to the model is made in the write phase.
export async function approvedSuggestions(path: string, approval: string) {
  const parsed = preview.safeParse(await jsonFile(path))
  check(parsed.success, 'SUGGEST_APPROVAL')
  const { suggestions, identity } = parsed.data
  const { candidates } = identity
  check(
    approval === suggestions.approval &&
      approval === digest(identity.approval, candidates, suggestions) &&
      uniqueCandidates(candidates) &&
      same(
        canonical(suggestions.plans, inventory(candidates, candidates))?.menus,
        suggestions.menus,
      ),
    'SUGGEST_APPROVAL',
  )
  return {
    approval: identity.approval,
    suggestions,
    selected: [...new Set(suggestions.plans.flatMap((p) => p.tools))],
    ...(suggestions.menus.length && { menus: suggestions.menus }),
    trials: true,
  }
}

function matches(
  source: DesktopSource,
  candidates: Candidate[],
  inventory: Inventory,
  engine: string,
) {
  const s = source.suggestions
  if (
    !source.approval ||
    !windowSuggestions.shape.approval.safeParse(source.approval).success ||
    (source.retainedFrom !== undefined &&
      !windowSuggestions.shape.approval.safeParse(source.retainedFrom).success) ||
    !s ||
    !windowSuggestions.safeParse(s).success
  )
    return false
  const scope = canonical(s.plans, inventory)
  // A partial retest may stop using some headings. Keep the exact read
  // scope in the approval, but never authorize writes outside the plans.
  return (
    scope &&
    s.approval === digest(source.approval, candidates, s, engine) &&
    same(scope.selected, source.selected) &&
    same(source.menus, s.menus.length ? s.menus : undefined) &&
    (source.retainedFrom
      ? scope.menus.every((m) => s.menus.includes(m))
      : same(scope.menus, s.menus))
  )
}

export function verifySuggestions(
  source: DesktopSource,
  candidates: Candidate[],
  inventory: Inventory,
) {
  check(matches(source, candidates, inventory, VERSION), 'SUGGEST_APPROVAL')
}

export function verifyPriorSuggestions(
  source: DesktopSource,
  candidates: Candidate[],
  engine: string,
): void {
  const prior = inventory(candidates, candidates)
  // Keep later aliases out of the prior keypad, without removing those
  // captions from the original inventory used to verify its approval.
  if (/^0\.(?:5[2-9]|6[0-5])\.0$/.test(engine)) {
    const literalDigits = ['0.52.0', '0.53.0', '0.54.0'].includes(engine)
    if (literalDigits) check(!candidates.some((c) => c.control.role === 'BUTTON'), 'REVIEW_PROOF')
    prior.keypad = keypadPlans(
      candidates.filter(({ control: { label } }) => {
        if (label.trim() === '∕') return false
        const digit = digitForLabel(label)
        return !literalDigits || !digit || digit === label
      }),
    )
  }
  check(
    typeof engine === 'string' &&
      engine.length > 0 &&
      uniqueCandidates(candidates) &&
      matches(source, candidates, prior, engine),
    'REVIEW_PROOF',
  )
}

export function retestSuggestions(
  approval: string,
  candidates: Candidate[],
  menus: string[],
  plans: WindowPlan[],
): WindowSuggestions {
  const parsed = windowSuggestions.safeParse({ approval, menus, plans })
  check(parsed.success && uniqueCandidates(candidates), 'REVIEW_PROOF')
  const scope = canonical(parsed.data.plans, inventory(candidates, candidates))
  check(scope && scope.menus.every((m) => menus.includes(m)), 'REVIEW_PROOF')
  return { ...parsed.data, approval: digest(approval, candidates, parsed.data) }
}

// Match both the machine name and the unique human-visible title. A match
// on just one of them must never grant the new control the old operation.
export function mapWindowPlan(plan: WindowPlan, previous: Candidate[], current: Candidate[]) {
  const titles: string[] = []
  let resultTitle: string | undefined
  let status: 'available' | 'removed' | 'changed' = 'available'
  let moved = false
  check(uniqueCandidates(previous), 'REVIEW_PROOF')
  for (const name of [...plan.tools, ...(plan.result ? [plan.result] : [])]) {
    const old = previous.find((c) => c.name === name)
    check(old, 'REVIEW_PROOF')
    if (name === plan.result) resultTitle = old.title
    else titles.push(old.title)
    const matches = current.filter(
      (c) => c.name === name || c.title.normalize('NFC') === old.title.normalize('NFC'),
    )
    const item = matches[0]
    if (!item) {
      status = 'removed'
      continue
    }
    const { path, ...before } = old.control
    const { path: now, ...after } = item.control
    if (
      matches.length !== 1 ||
      item.name !== name ||
      item.title !== old.title ||
      !same(before, after)
    ) {
      if (status !== 'removed') status = 'changed'
    } else if (!same(path, now)) moved = true
  }
  // A new button with another caption for the same operator can make
  // the keypad ambiguous even when each previously used key still exists.
  if (
    status === 'available' &&
    plan.kind === 'keypad' &&
    !canonical([plan], inventory(current, current))
  )
    status = 'changed'
  return {
    status,
    relocated: status === 'available' && moved,
    titles,
    ...(resultTitle && { resultTitle }),
  }
}
