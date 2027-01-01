import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { VERSION } from '../version.js'
import { ensureDesktop as check } from './desktop-host.js'
import { effectName } from './desktop-effects.js'
import { keypadPlans } from './desktop-operations.js'
import { suitableForTrial } from './desktop-task-suggest.js'
import type { GoalChoice } from './desktop-goals.js'
import type { Candidate } from './desktop.js'
import {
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
function digest(window: string, candidates: unknown, { menus, plans }: WindowSuggestions) {
  return hash(JSON.stringify([VERSION, window, candidates, menus, plans]))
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

const preview = z.object({
  version: z.literal(1),
  application: z.literal('desktop'),
  edit: z.literal(false),
  actions: z.tuple([z.literal('desktop_read')]),
  identity: z.object({
    approval: z.string().regex(/^[a-f0-9]{64}$/),
    candidates: z.array(z.json()).max(64),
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
  check(
    approval === suggestions.approval &&
      approval === digest(identity.approval, identity.candidates, suggestions),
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

export function verifySuggestions(
  source: DesktopSource,
  candidates: Candidate[],
  inventory: Inventory,
) {
  const s = source.suggestions!
  const scope = canonical(s.plans, inventory)
  check(
    source.approval &&
      s.approval === digest(source.approval, candidates, s) &&
      scope &&
      same(scope.selected, source.selected) &&
      same(scope.menus, s.menus) &&
      same(source.menus, s.menus.length ? s.menus : undefined),
    'SUGGEST_APPROVAL',
  )
}
