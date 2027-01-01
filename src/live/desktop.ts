import { goalPlanner } from './desktop-goals.js'
import {
  inventory,
  suggestionFor,
  approvedSuggestions,
  verifySuggestions,
} from './desktop-suggestions.js'
import {
  guardedEditor,
  documentSample,
  draftTarget,
  draftValue,
  isDraft,
  learnGuardedDocument,
  type DocumentGuard,
} from './desktop-document.js'
import { editorMenu, isBlankEditor } from './desktop-editor-suggest.js'
import { choiceActions, learnChoice, proposeChoice, type ChoiceProposal } from './desktop-choice.js'
import { proposeStepper, learnStepper, type StepperProposal } from './desktop-stepper.js'
import { proposeSettings, learnSettings, type SettingsProposal } from './desktop-settings.js'
import { discoverFields, proposeFields, type FieldPreview } from './desktop-fields.js'
import { learnDesktopBatch } from './desktop-batch.js'
import type { WindowSuggestions } from './local.js'
import { proposeOperations, operationTests, type OperationProposal } from './desktop-operations.js'
import { learnDesktopTask, learnOperations, type TaskBinding } from './desktop-task.js'
import { learnDesktopEffects } from './desktop-effects.js'
import { effectPlanner } from './desktop-effect-suggest.js'
import { formPlanner } from './desktop-form-suggest.js'
import { learnDesktopForm } from './desktop-form.js'
import { effectSamples } from './desktop-effect-samples.js'
import { learnDesktopText } from './desktop-text.js'
import { z } from 'zod'
import { setTimeout as pause } from 'node:timers/promises'
import { isDeepStrictEqual as same } from 'node:util'
import { proposeTask, type Discovery, type TaskProposal } from './desktop-task-proposal.js'
import { desktopSource, hash, jsonFile, taskExamples, type DesktopSource } from './local.js'
import {
  getDesktopSource,
  type DesktopOptions,
  startApp,
  script,
  ensureDesktop as check,
  type DesktopControl,
  type DesktopView,
  type DesktopHost,
} from './desktop-host.js'
import type { LiveApp, LiveTool } from './types.js'
export { getDesktopSource } from './desktop-host.js'
export { documentSample }

const digest = (value: unknown) => hash(JSON.stringify(value))
const names: Record<string, string> = {
  '+': 'plus',
  '-': 'minus',
  '−': 'minus',
  '×': 'multiply',
  '÷': 'divide',
  '∕': 'divide',
  '=': 'equals',
  '.': 'point',
  '±': 'sign',
  '⌫': 'backspace',
  π: 'pi',
  '√': 'root',
  '(': 'left_paren',
  ')': 'right_paren',
  '%': 'percent',
  'x²': 'square',
  xʸ: 'power',
}
function spec(c: DesktopControl) {
  const { value, selected, disabled, ...fixed } = c
  return fixed
}
type Spec = ReturnType<typeof spec>
function title(c: Spec) {
  return [...(c.groups ?? []), c.label].join(' › ')
}
function displayKey(c: Spec) {
  return title(c).normalize('NFC')
}
function key(c: Spec) {
  const symbol = Object.hasOwn(names, c.label) ? names[c.label] : undefined
  const slug = (s: string) =>
    s
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 31)
  const item =
    slug(c.identifier) || symbol || slug(c.label) || c.kind + '_' + digest(c.label).slice(0, 7)
  const prefix =
    c.kind === 'menu' ? 'menu' : c.kind === 'press' || c.kind === 'radio' ? 'press' : 'set'
  const path = c.groups?.map((g) => slug(g) || digest(g).slice(0, 7)) ?? []
  const label = [...path, item].join('_')
  return (
    'desktop_' +
    prefix +
    '_' +
    (label.length <= 39 ? label : label.slice(0, 30) + '_' + digest(label).slice(0, 8))
  )
}
export type Candidate = { name: string; title: string; control: Spec }
export function inspect(view: DesktopView) {
  const candidates: Candidate[] = []
  const seen = new Set<string>()
  for (const c of view.controls) {
    // A position or generated identifier alone cannot disambiguate what
    // the human approved. Reject even a literal label that looks like a path.
    if (view.controls.filter((other) => displayKey(c) === displayKey(other)).length !== 1) continue
    const control = spec(c)
    const base = key(control)
    const name = seen.has(base) ? base + '_' + digest(control).slice(0, 7) : base
    check(!seen.has(name), 'COLLISION')
    seen.add(name)
    candidates.push({ name, title: title(c), control })
  }
  return candidates
}
export function locate(view: DesktopView, control: Spec) {
  const matches = view.controls.filter((c) => displayKey(c) === displayKey(control))
  return matches.length === 1 && same(spec(matches[0]!), control) ? matches[0] : undefined
}
function choose(source: DesktopSource, view: DesktopView, candidates: Candidate[]) {
  if (source.selected) {
    check(source.approval && !source.controls.length, 'SCOPE')
    const chosen = source.selected.map((name) => {
      const c = candidates.find((c) => c.name === name)
      check(c, 'SCOPE')
      return c
    })
    // Never try a menu command on the strength of a shared caption or a
    // blanket approval. The reviewed path and explicit trial grant are mandatory.
    check(
      chosen.every(
        (c) =>
          c.control.kind !== 'menu' ||
          (source.trials && c.control.groups && source.menus?.includes(c.control.groups[0]!)),
      ),
      'TRIAL_SCOPE',
    )
    return chosen
  }
  if (source.approval) {
    check(
      candidates.length &&
        !source.menus?.length &&
        candidates.every((c) => c.control.kind !== 'menu'),
      'SCOPE',
    )
    return candidates
  }
  for (const label of source.controls)
    check(
      view.controls.filter((c) => c.label.normalize('NFC') === label.normalize('NFC')).length === 1,
      'SCOPE',
    )
  const chosen = candidates.filter(
    (c) => c.control.kind !== 'menu' && source.controls.includes(c.control.label),
  )
  check(chosen.length === source.controls.length, 'SCOPE')
  return chosen
}
export function desktopInputSchema(c: Spec, guard?: DocumentGuard): Record<string, z.ZodType> {
  if (isDraft(guard) && c.kind === 'multiline') return { value: draftValue }
  switch (c.kind) {
    case 'check':
      return { value: z.boolean() }
    case 'range':
      return { value: z.number().min(c.min!).max(c.max!) }
    case 'text':
    case 'multiline':
      return {
        value: z
          .string()
          .max(512)
          .regex(
            c.kind === 'text'
              ? /^[^\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]*$/u
              : /^[^\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]*$/u,
          ),
      }
    default:
      return {}
  }
}
type Value = string | number | boolean
function matches(control: DesktopControl, value?: Value) {
  if (control.kind === 'press' || control.kind === 'menu') return false
  if (control.kind === 'radio') return control.value === true
  if (control.kind === 'range') return Number(control.value) === value
  return control.value === value
}
async function settle(host: DesktopHost, first?: DesktopView, until?: (v: DesktopView) => boolean) {
  let view = first ?? (await host.read())
  const limit = Date.now() + 1600
  do {
    await pause(75)
    const next = await host.read()
    if (same(view, next) && (!until || until(next) || Date.now() >= limit - 120)) return next
    view = next
  } while (Date.now() < limit)
  throw new Error('DESKTOP_UNSTABLE')
}

// A successful AX call is only an acknowledgement. A second independent
// observation must show the requested value or a visible effect of the press.
async function perform(
  host: DesktopHost,
  before: DesktopView,
  target: DesktopControl,
  value?: Value,
  strictView?: true,
  draft?: (view: DesktopView) => DesktopControl | undefined,
) {
  const observed = (after: DesktopView) => {
    if (target.kind === 'menu') {
      // Ignore menu validation, shortcut state and transient highlight changes.
      const content = (v: DesktopView) => [
        v.title,
        v.lines,
        v.controls.filter((c) => c.kind !== 'menu').map((c) => [title(c), c.value, c.selected]),
      ]
      return !same(content(before), content(after))
    }
    if (target.kind === 'press') return !same(before, after)
    const current = draft ? draft(after) : locate(after, spec(target))
    return current !== undefined && matches(current, value)
  }
  const first = await host.act(target, value, strictView)
  const after = await settle(host, first, observed)
  return { after, applied: observed(after) }
}
function sample(c: DesktopControl, index: number): Value | undefined {
  if (c.kind === 'multiline') return c.value === documentSample ? 'B7m Trial' : documentSample
  if (c.kind === 'text') return String(index + 2) === c.value ? '1' : String(index + 2)
  if (c.kind === 'check') return !c.value
  if (c.kind === 'range') {
    const middle = c.min! / 2 + c.max! / 2
    return Number(c.value) === middle ? c.min : middle
  }
}
type Trial = {
  name: string
  sample?: Value
  before: string
  after: string
  changed: boolean
  revealed: string[]
}
async function exercise(host: DesktopHost, start: DesktopView, chosen: Candidate[]) {
  let view = start
  const results: Trial[] = []
  check(chosen.length > 0 && chosen.length <= 16, 'TRIAL_SCOPE')
  for (const { control, name } of chosen) {
    const target = locate(view, control)
    check(target && !target.disabled, 'TRIAL_CHANGED')
    const value = sample(target, results.length)
    const { after, applied } = await perform(host, view, target, value)
    results.push({
      name,
      ...(value !== undefined ? { sample: value } : {}),
      before: digest(view),
      after: digest(after),
      changed: applied,
      revealed: after.controls
        .filter(
          (v) =>
            !v.disabled &&
            !view.controls.some((prev) => displayKey(prev) === displayKey(v) && !prev.disabled),
        )
        .map((v) => title(v)),
    })
    view = after
  }
  return results
}

export function desktopApproval(
  source: DesktopSource,
  {
    bundle,
    initial,
    bridgeDigest,
    candidates,
    clock,
    dialog,
    dialogItems,
  }: Record<string, unknown>,
) {
  return digest({
    digest: source.digest,
    file: source.file,
    bundle,
    initial,
    bridgeDigest,
    candidates,
    clock,
    ...(source.menus ? { menuScope: source.menus } : {}),
    ...(source.blankDocument && { blankDocument: source.blankDocument }),
    ...(source.openDialog && { openDialog: source.openDialog, dialog }),
    ...(dialogItems ? { dialogItems } : {}),
  })
}

type PreviewControl = Pick<Candidate, 'name' | 'title'>
type EffectProposal = { menu: string | null; controls: PreviewControl[] }
type FormProposal = { inputs: PreviewControl[]; output: PreviewControl; button?: PreviewControl }
const previewControl = ({ name, title }: Candidate): PreviewControl => ({ name, title })
const isField = (c: Candidate) => ['text', 'multiline', 'range'].includes(c.control.kind)
type AutomaticPreview =
  | { discovery: { mode: 'choice'; menus: [] }; choiceProposal: ChoiceProposal }
  | { discovery: { mode: 'stepper'; menus: [] }; stepperProposal: StepperProposal }
  | { discovery: { mode: 'settings'; menus: [] }; settingsProposal: SettingsProposal }
  | {
      discovery: { mode: 'document'; menus: string[] }
      documentProposal: PreviewControl & { sample: typeof documentSample; guard?: DocumentGuard }
    }
  | { discovery: { mode: 'operations'; menus: string[] }; operationProposal: OperationProposal }
  | {
      discovery: { mode: 'fields'; menus: [] }
      fieldProposal: NonNullable<FieldPreview['fieldProposal']>
    }
  | { discovery: { mode: 'read'; menus: string[] } }
type SuggestionPreview =
  | AutomaticPreview
  | { effectProposal: EffectProposal | null }
  | { formProposal: FormProposal | null }
  | { suggestions: WindowSuggestions | null }
type Request =
  | { approveDocument: string; approval?: never }
  | { task: Discovery; approval?: string }
  | { operations: true; approval?: string }
  | { choice: true; approveChoice?: string; approval?: never }
  | { stepper: true; approveStepper?: string; approval?: never }
  | { settings: true; approval?: string; selected?: string[]; previousPin?: string }
  | { fields: true; approval?: never; approveFields?: string }
  | {
      approval?: never
      suggest: (
        view: DesktopView,
        bundle: string,
        bridgeDigest: string,
        approval: string,
      ) => Promise<SuggestionPreview>
    }

// Match the trial requirements locally. Field contents and enabled state
// must not be part of the model request.
function effectCandidates(view: DesktopView, candidates = inspect(view)) {
  return candidates.filter(({ control }) => {
    if (control.kind === 'press' || control.kind === 'menu') return true
    const field = locate(view, control)
    if (!field) return false
    try {
      effectSamples(field)
      return true
    } catch (error) {
      if (error instanceof Error && error.message === 'DESKTOP_EFFECT_SCOPE') return false
      throw error
    }
  })
}

async function previewForm(source: DesktopSource, planner: ReturnType<typeof formPlanner>) {
  return openDesktop(source, undefined, undefined, {
    async suggest(view) {
      const candidates = inspect(view)
      const choice = await planner(
        effectCandidates(view, candidates).filter(isField),
        candidates.filter(isField),
        candidates.filter((c) => c.control.kind === 'press'),
      )
      if (!choice) return { formProposal: null }
      return {
        formProposal: {
          inputs: choice.inputs.map(previewControl),
          output: previewControl(choice.output),
          ...(choice.button && { button: previewControl(choice.button) }),
        },
      }
    },
  })
}

async function previewWithMenus(
  source: DesktopSource,
  headings: (view: DesktopView) => Promise<string[]>,
  suggest: (
    view: DesktopView,
    approval: string,
    source: DesktopSource,
  ) => Promise<SuggestionPreview> | SuggestionPreview,
) {
  // Read only the headings first. Close the app before asking which
  // branches to inspect in a fresh instance of the same verified source.
  const bridge = await script(!!source.linux)
  const host = await startApp(source, bridge)
  let initial: DesktopView
  try {
    initial = await settle(host, host.view)
  } finally {
    await host.close()
  }
  const { menus = [], ...baseline } = initial
  const requested = await headings(initial)
  check(
    requested.every((menu) => menus.includes(menu)),
    'EFFECT_SCOPE',
  )
  const { menus: _, ...plain } = source
  const scoped = requested.length ? desktopSource.parse({ ...plain, menus: requested }) : plain
  return openDesktop(scoped, undefined, undefined, {
    async suggest(current, bundle, bridgeDigest, approval) {
      const { menus: roots, controls, ...view } = current
      check(
        host.bundle === bundle &&
          hash(bridge) === bridgeDigest &&
          (!requested.length || same(menus, roots)) &&
          same(baseline, { ...view, controls: controls.filter((c) => c.kind !== 'menu') }),
        'CHANGED',
      )
      return suggest(current, approval, scoped)
    },
  })
}

async function previewEffects(source: DesktopSource, planner: ReturnType<typeof effectPlanner>) {
  let menu: string | null | undefined
  return previewWithMenus(
    source,
    async (view) => {
      menu = await planner.menu(view.menus ?? [], effectCandidates(view))
      return menu == null ? [] : [menu]
    },
    async (view) => {
      if (menu === undefined) return { effectProposal: null }
      const chosen = await planner.controls(effectCandidates(view))
      return { effectProposal: chosen && { menu, controls: chosen.map(previewControl) } }
    },
  )
}

function windowInventory(view: DesktopView, candidates = inspect(view)) {
  return inventory(candidates, effectCandidates(view, candidates))
}

function offerDocument(doc: Candidate, menus: string[], guard?: DocumentGuard): AutomaticPreview {
  return {
    discovery: { mode: 'document', menus },
    documentProposal: { ...previewControl(doc), sample: documentSample, ...(guard && { guard }) },
  }
}

export function documentPreview(view: DesktopView): AutomaticPreview {
  const editor = guardedEditor(view)
  if (editor) return offerDocument(editor.doc, [], editor.guard)
  const [doc] = view.controls
  if (
    view.menus !== undefined ||
    view.lines.join('\n') !== '' ||
    view.controls.length !== 1 ||
    !doc ||
    !isBlankEditor(doc)
  )
    return { discovery: { mode: 'read', menus: [] } }
  return offerDocument(inspect(view)[0]!, [])
}

// The router can only produce existing, independently verifiable proposals.
// It has no host, write binding, model endpoint or authority to try a control.
export function automaticPreview(
  view: DesktopView,
  approval: string,
  source: DesktopSource,
): AutomaticPreview {
  const menus = source.menus ?? []
  const candidates = inspect(view)
  const operation = proposeOperations(source, approval, candidates, view)
  const read: AutomaticPreview = { discovery: { mode: 'read', menus } }
  if (menus.length) {
    if (menus.length !== 1 || editorMenu(view) !== menus[0]) return read
    if (operation?.kind === 'editor')
      return { discovery: { mode: 'operations', menus }, operationProposal: operation }
    // A basic editor may have no transformations. Propose just its one
    // empty document. No command (even Select All) is part of this trial.
    const doc = candidates.find((c) => c.control.kind === 'multiline')
    if (!doc || view.controls.filter((c) => c.kind !== 'menu').length !== 1) return read
    return offerDocument(doc, menus)
  }
  if (view.controls.some((c) => c.kind === 'menu') || operation?.kind === 'editor') return read
  const pool = windowInventory(view, candidates)
  // Several coupled numeric groups may share a result. Prefer observing
  // them over assuming RGB when a broader bounded probe is available.
  if (!pool.keypad.length) {
    const fieldProposal = proposeFields(
      { start: view, locate: (v, i) => locate(v, pool.inputs[i]!.control) },
      approval,
      pool,
    )
    if (!fieldProposal) {
      const choiceProposal = proposeChoice(view, approval, candidates)
      if (choiceProposal) return { discovery: { mode: 'choice', menus: [] }, choiceProposal }
      const stepperProposal = proposeStepper(view, approval, candidates)
      if (stepperProposal) return { discovery: { mode: 'stepper', menus: [] }, stepperProposal }
      // A verified editor header can expose a Menu toggle. Keep it passive
      // instead of treating it as a setting, even when there is only one.
      if (
        !operation &&
        source.linux &&
        source.menus === undefined &&
        view.controls.some((c) => c.kind === 'multiline')
      ) {
        const editor = documentPreview(view)
        if ('documentProposal' in editor) return editor
      }
    }
    // A solitary numeric input alongside switches often controls its own
    // state without computing a second field. Never probe a command key.
    if (
      !fieldProposal ||
      (fieldProposal.inputs.length === 1 &&
        view.controls.some((c) => typeof c.value === 'boolean' && c.kind !== 'radio'))
    ) {
      const settingsProposal = proposeSettings(view, approval, candidates)
      if (settingsProposal) return { discovery: { mode: 'settings', menus: [] }, settingsProposal }
    }
    if (fieldProposal) return { discovery: { mode: 'fields', menus: [] }, fieldProposal }
  }
  if (operation) return { discovery: { mode: 'operations', menus }, operationProposal: operation }
  return read
}

function previewGoals(
  source: DesktopSource,
  planner: ReturnType<typeof goalPlanner>,
  count: number,
) {
  let menus: string[] | null
  return previewWithMenus(
    source,
    async (view) => {
      const { inputs, outputs, buttons, keypad } = windowInventory(view)
      menus = await planner.menus(
        view.menus ?? [],
        inputs,
        outputs,
        buttons,
        keypad.length ? keypad.map(({ name, label }) => ({ name, label })) : undefined,
      )
      return menus ?? []
    },
    async (view, approval) => {
      if (!menus) return { suggestions: null }
      const candidates = inspect(view)
      const pool = windowInventory(view, candidates)
      const choices = await planner.plans(pool.inputs, pool.outputs, pool.buttons, pool.menuItems)
      return {
        suggestions:
          choices?.length === count
            ? suggestionFor(approval, candidates, pool, menus, choices)
            : null,
      }
    },
  )
}

export type DesktopPreview =
  | { taskProposal: TaskProposal | null }
  | { operationProposal: OperationProposal | null }
  | { settingsProposal: SettingsProposal | null }
  | { choiceProposal: ChoiceProposal | null }
  | { stepperProposal: StepperProposal | null }
  | FieldPreview
  | SuggestionPreview

export async function createDesktop(
  target: string,
  o: DesktopOptions & {
    auto?: boolean
    autoDocument?: boolean
    approveDocument?: string
    suggest?: string[]
    applySuggestions?: string
    approveSuggestions?: string
    suggestForm?: string
    suggestEffects?: string
    endpoint?: string
    model?: string
    approveTask?: string
    readOnly?: boolean
    discoverChoice?: boolean
    approveChoice?: string
    discoverStepper?: boolean
    approveStepper?: string
    discoverSettings?: boolean
    approveSettings?: string
    discoverFields?: boolean
    approveFields?: string
    discoverOperations?: boolean
    approveOperations?: string
  },
) {
  const form = o.suggestForm !== undefined || o.discoverForm !== undefined
  const applying = o.applySuggestions !== undefined || o.approveSuggestions !== undefined
  const goals = applying || o.suggest !== undefined
  const fields = !!o.discoverFields || o.approveFields !== undefined
  const settings = !!o.discoverSettings || o.approveSettings !== undefined
  const choice = !!o.discoverChoice || o.approveChoice !== undefined
  const stepper = !!o.discoverStepper || o.approveStepper !== undefined
  const writing =
    o.approveDocument !== undefined ||
    applying ||
    o.approveFields !== undefined ||
    o.approveSettings !== undefined ||
    o.approveStepper !== undefined ||
    o.approveChoice !== undefined
  check(
    o.approveDocument === undefined || (o.autoDocument && /^[a-f0-9]{64}$/.test(o.approveDocument)),
    'DOCUMENT_APPROVAL',
  )
  const automatic = o.auto || o.autoDocument
  const scopeError = automatic
    ? 'AUTO_SCOPE'
    : choice
      ? 'CHOICE_SCOPE'
      : stepper
        ? 'STEPPER_SCOPE'
        : settings
          ? 'SETTINGS_SCOPE'
          : fields
            ? 'FIELDS_SCOPE'
            : goals
              ? 'SUGGEST_SCOPE'
              : form
                ? 'FORM_SCOPE'
                : 'EFFECT_SCOPE'
  if (
    automatic ||
    choice ||
    stepper ||
    settings ||
    fields ||
    goals ||
    o.suggestForm !== undefined ||
    o.suggestEffects !== undefined ||
    o.endpoint !== undefined ||
    o.model !== undefined
  ) {
    check(
      [
        o.auto,
        o.autoDocument,
        choice,
        stepper,
        settings,
        o.suggestEffects !== undefined,
        o.suggestForm !== undefined,
        o.suggest !== undefined,
        applying,
        fields,
      ].filter(Boolean).length === 1 &&
        o.discoverForm === undefined &&
        !o.menus &&
        !o.menu?.length &&
        !o.only?.length &&
        !o.discoverOperations &&
        o.approveOperations === undefined &&
        !o.discoverEffects &&
        !o.learnText &&
        !o.discoverText &&
        o.learnTask === undefined &&
        o.discoverTask === undefined &&
        o.approveTask === undefined &&
        o.approveVisible === undefined &&
        !o.allowTool?.length &&
        !o.allowControl?.length &&
        !!o.confirmEdit === writing &&
        !!o.confirmTrials === writing,
      scopeError,
    )
    if (o.autoDocument) {
      check(
        o.autoDocument === true && o.model === undefined && o.endpoint === undefined && !o.readOnly,
        'AUTO_SCOPE',
      )
      const source = await getDesktopSource(target, {
        ...o,
        confirmEdit: false,
        confirmTrials: false,
      })
      if (o.approveDocument)
        return openDesktop(source, undefined, undefined, { approveDocument: o.approveDocument })
      return openDesktop(source, undefined, undefined, {
        async suggest(view) {
          return documentPreview(view)
        },
      })
    }
    if (o.auto) {
      check(o.auto === true && o.model === undefined && o.endpoint === undefined, 'AUTO_SCOPE')
      return previewWithMenus(
        await getDesktopSource(target, { ...o, menus: true }),
        async (view) => {
          const root = editorMenu(view)
          return root ? [root] : []
        },
        automaticPreview,
      )
    }
    if (settings || stepper || choice) {
      const approval = choice ? o.approveChoice : stepper ? o.approveStepper : o.approveSettings
      check(
        (choice ? o.discoverChoice : stepper ? o.discoverStepper : o.discoverSettings) === true &&
          o.endpoint === undefined &&
          o.model === undefined &&
          !o.readOnly,
        scopeError,
      )
      if (writing)
        check(
          typeof approval === 'string' && /^[a-f0-9]{64}$/.test(approval),
          choice ? 'CHOICE_APPROVAL' : stepper ? 'STEPPER_APPROVAL' : 'SETTINGS_APPROVAL',
        )
      const app = await getDesktopSource(target, { ...o, confirmEdit: false, confirmTrials: false })
      return openDesktop(
        app,
        undefined,
        undefined,
        choice
          ? { choice: true, approveChoice: approval }
          : stepper
            ? { stepper: true, approveStepper: approval }
            : { settings: true, approval },
      )
    }
    if (fields) {
      check(
        o.discoverFields === true &&
          o.model === undefined &&
          o.endpoint === undefined &&
          !o.readOnly &&
          (o.approveFields === undefined || /^[a-f0-9]{64}$/.test(o.approveFields)),
        'FIELDS_SCOPE',
      )
      const app = await getDesktopSource(target, { ...o, confirmEdit: false, confirmTrials: false })
      return openDesktop(app, undefined, undefined, {
        fields: true,
        approveFields: o.approveFields,
      })
    }
    if (applying) {
      check(
        o.model === undefined &&
          o.endpoint === undefined &&
          !o.readOnly &&
          typeof o.applySuggestions === 'string' &&
          !!o.applySuggestions.trim() &&
          typeof o.approveSuggestions === 'string' &&
          /^[a-f0-9]{64}$/.test(o.approveSuggestions),
        'SUGGEST_SCOPE',
      )
      const approved = await approvedSuggestions(o.applySuggestions, o.approveSuggestions)
      const app = await getDesktopSource(target, { ...o, confirmEdit: false, confirmTrials: false })
      return openDesktop(desktopSource.parse({ ...app, ...approved }))
    }
    if (o.suggest !== undefined) {
      const planner = goalPlanner(o.suggest, o.endpoint, o.model)
      return previewGoals(
        await getDesktopSource(target, { ...o, menus: true }),
        planner,
        o.suggest.length,
      )
    }
    if (o.suggestForm !== undefined) {
      const planner = formPlanner(o.suggestForm, o.endpoint, o.model)
      return previewForm(await getDesktopSource(target, o), planner)
    }
    const planner = effectPlanner(o.suggestEffects!, o.endpoint, o.model)
    return previewEffects(await getDesktopSource(target, { ...o, menus: true }), planner)
  }
  if (o.discoverEffects || o.discoverForm !== undefined) {
    check(
      !o.readOnly &&
        !o.discoverOperations &&
        o.approveOperations === undefined &&
        o.approveTask === undefined,
      scopeError,
    )
    return openDesktop(await getDesktopSource(target, o))
  }
  if (o.discoverOperations || o.approveOperations !== undefined) {
    const apply = o.approveOperations !== undefined
    check(
      o.discoverOperations &&
        !o.menus &&
        !o.only?.length &&
        !o.allowTool?.length &&
        !o.allowControl?.length &&
        o.approveVisible === undefined &&
        o.approveTask === undefined &&
        !o.learnText &&
        !o.discoverText &&
        o.learnTask === undefined &&
        o.discoverTask === undefined &&
        !o.readOnly &&
        !!o.confirmEdit === apply &&
        !!o.confirmTrials === apply,
      'OPERATIONS_SCOPE',
    )
    if (apply) check(/^[a-f0-9]{64}$/.test(o.approveOperations!), 'OPERATIONS_APPROVAL')
    const source = await getDesktopSource(target, {
      ...o,
      confirmEdit: false,
      confirmTrials: false,
    })
    return openDesktop(source, undefined, undefined, {
      operations: true,
      approval: o.approveOperations,
    })
  }
  const approvedTask = o.approveTask !== undefined
  const preview =
    o.discoverTask !== undefined &&
    o.approveVisible === undefined &&
    !o.confirmEdit &&
    !o.confirmTrials
  if (!approvedTask && !preview)
    return openDesktop(await getDesktopSource(target, o), undefined, o.only)
  check(
    o.discoverTask !== undefined &&
      o.learnTask === undefined &&
      !o.learnText &&
      !o.discoverText &&
      !o.allowControl?.length &&
      !o.allowTool?.length &&
      !o.only?.length &&
      o.approveVisible === undefined &&
      (!approvedTask || (o.confirmEdit && o.confirmTrials && !o.readOnly)),
    'TASK_SCOPE',
  )
  if (approvedTask) check(/^[a-f0-9]{64}$/.test(o.approveTask!), 'TASK_APPROVAL')
  const task = { ...taskExamples.parse(await jsonFile(o.discoverTask)), discover: true as const }
  const source = await getDesktopSource(target, {
    ...o,
    discoverTask: undefined,
    confirmEdit: false,
    confirmTrials: false,
  })
  return openDesktop(source, undefined, undefined, { task, approval: o.approveTask })
}

// A toolkit can publish the editor before it supplies the frame title.
// Stay on the same bridge-owned frame and require a settled, titled view.
export async function clockWindow(host: DesktopHost): Promise<DesktopHost> {
  const titled = (v: DesktopView) => !!v.title.trim()
  const view = await settle(host, host.view, titled)
  check(titled(view) && same(host.view.clock, view.clock), 'CHANGED')
  return { ...host, view }
}

// Compare independent cold starts before treating a passive label as a clock.
// Keep its position and identity in the digest. Only its digits are unavailable
// as a result channel. The driver still receives and checks the full raw view.
export function bindClock(host: DesktopHost, baseline: DesktopView, confirm = false): DesktopHost {
  const clock = baseline.clock
  check(clock && baseline.controls.length === 1 && baseline.controls[0]?.value === '', 'CHANGED')
  const { line } = clock
  function project(view: DesktopView) {
    const field = view.controls[0]
    check(
      same(view.clock, clock) &&
        view.menus === undefined &&
        !view.calculation &&
        view.controls.length === 1 &&
        field?.kind === 'multiline' &&
        !field.disabled &&
        /^\d\d:\d\d:\d\d$/.test(view.lines[line] ?? ''),
      'CHANGED',
    )
    return { ...view, lines: view.lines.filter((_, i) => i !== line) }
  }
  const view = project(host.view)
  check(
    same(project(baseline), view) &&
      (!confirm || baseline.lines[clock.line] !== host.view.lines[clock.line]),
    'CHANGED',
  )
  return {
    ...host,
    view,
    read: async () => project(await host.read()),
    act: async (target, value) => project(await host.act(target, value, true)),
  }
}

export async function openDesktop(
  source: DesktopSource,
  expected?: Record<string, unknown>,
  scope?: string[],
  request?: Request,
  blankDocument?: string,
): Promise<LiveApp & { source: DesktopSource; preview?: DesktopPreview }> {
  const bridge = await script(!!source.linux)
  const bridgeDigest = hash(bridge)
  if (expected) check(expected.bridgeDigest === bridgeDigest, 'CHANGED')
  let host = await startApp(source, bridge)
  const close = () => host.close()
  try {
    const bundle = host.bundle
    // Only a disposable Linux image with a single blank editor is eligible.
    const baseline =
      source.image && host.view.clock && (!source.trials || source.task)
        ? (await clockWindow(host)).view
        : undefined
    if (baseline) {
      await host.close()
      await pause(1050)
      host = await startApp(source, bridge)
      check(host.bundle === bundle, 'CHANGED')
      host = bindClock(await clockWindow(host), baseline, true)
    }
    const start = await settle(host, host.view)
    if (source.blankDocument)
      check(start.controls.find((c) => c.kind === 'multiline')?.value === '', 'BLANK_SCOPE')
    if (source.openDialog)
      check(
        start.dialog &&
          !start.lines.length &&
          start.controls.find((c) => c.kind !== 'press')?.value === '',
        'DIALOG_SCOPE',
      )
    const dialogInfo = {
      ...(start.dialog && {
        dialog: { title: start.title, openDialog: source.openDialog, ...start.dialog },
      }),
      ...(start.dialogItems && { dialogItems: start.dialogItems }),
    }
    const candidates = inspect(start)
    const initial = digest(start)
    const approval = desktopApproval(source, {
      bundle,
      initial,
      bridgeDigest,
      candidates,
      clock: baseline?.clock,
      ...dialogInfo,
    })
    if (expected) check(expected.approval === approval, 'CHANGED')
    if (source.approval) check(source.approval === approval && !source.controls.length, 'APPROVAL')
    const suggestion =
      request && 'suggest' in request
        ? await request.suggest(start, bundle, bridgeDigest, approval)
        : undefined
    const task =
      request && 'task' in request
        ? request.task
        : source.taskApproval && source.task && 'discover' in source.task
          ? source.task
          : undefined
    const operations = !!((request && 'operations' in request) || source.operationApproval)
    const proposal = task ? proposeTask(source, approval, candidates, task) : undefined
    const group = operations ? proposeOperations(source, approval, candidates, start) : undefined
    const selection = request && 'choice' in request ? request : undefined
    const choice =
      selection || source.choiceApproval ? proposeChoice(start, approval, candidates) : undefined
    const choiceGrant = source.choiceApproval ?? selection?.approveChoice
    if (choiceGrant) {
      check(choice && choice.approval === choiceGrant, 'CHOICE_APPROVAL')
      const selected = choiceActions(choice)
      if (selection)
        source = desktopSource.parse({
          ...source,
          approval,
          selected,
          trials: true,
          choiceApproval: choiceGrant,
        })
      else check(expected && same(selected, source.selected), 'CHOICE_PROOF')
    }
    const pair = request && 'stepper' in request ? request : undefined
    const stepper =
      pair || source.stepperApproval ? proposeStepper(start, approval, candidates) : undefined
    const stepperGrant = source.stepperApproval ?? pair?.approveStepper
    if (stepperGrant) {
      check(stepper && stepper.approval === stepperGrant, 'STEPPER_APPROVAL')
      const selected = [stepper.increase.name, stepper.decrease.name]
      if (pair)
        source = desktopSource.parse({
          ...source,
          approval,
          selected,
          trials: true,
          stepperApproval: stepperGrant,
        })
      else check(expected && same(selected, source.selected), 'STEPPER_PROOF')
    }
    const review = request && 'settings' in request ? request : undefined
    const settings =
      review || source.settingsApproval
        ? proposeSettings(
            start,
            approval,
            candidates,
            review?.selected ?? (source.retainedFrom ? source.selected : undefined),
          )
        : undefined
    const settingsGrant = source.settingsApproval ?? review?.approval
    if (settingsGrant) {
      check(settings && settings.approval === settingsGrant, 'SETTINGS_APPROVAL')
      const selected = settings.controls.map((c) => c.name)
      if (review) {
        check(
          review.selected
            ? review.previousPin && same(review.selected, selected)
            : !review.previousPin,
          'SETTINGS_SCOPE',
        )
        source = desktopSource.parse({
          ...source,
          approval,
          selected,
          trials: true,
          settingsApproval: settingsGrant,
          ...(review.previousPin ? { retainedFrom: review.previousPin } : {}),
        })
      } else check(expected && same(selected, source.selected), 'SETTINGS_PROOF')
    }
    const grant =
      request && !('settings' in request)
        ? request.approval
        : (source.taskApproval ?? source.operationApproval)
    if (grant) {
      const reviewed = group ?? proposal
      const code = operations ? 'OPERATIONS_APPROVAL' : 'TASK_APPROVAL'
      check(reviewed && reviewed.approval === grant, code)
      const selected = reviewed.controls.map((c) => c.name).sort()
      const editor = group?.kind === 'editor'
      if (request) {
        // Bind a new grant to this exact observation before any trial.
        const fields = operations
          ? { operationApproval: grant, ...(editor ? { discoverText: true } : {}) }
          : { task, taskApproval: grant }
        source = desktopSource.parse({ ...source, ...fields, approval, selected, trials: true })
      } else
        check(
          same(selected, source.selected) &&
            !!source.discoverText === editor &&
            same(operations ? expected?.operationProposal : expected?.taskProposal, reviewed),
          code,
        )
    }
    const approveDocument =
      request && 'approveDocument' in request ? request.approveDocument : undefined
    const editor = approveDocument || source.guardDocument ? guardedEditor(start) : undefined
    if (approveDocument || source.guardDocument) {
      check(editor && source.linux, 'DOCUMENT_SCOPE')
      if (approveDocument) {
        check(approveDocument === approval, 'DOCUMENT_APPROVAL')
        source = desktopSource.parse({
          ...source,
          approval,
          selected: [editor.doc.name],
          trials: true,
          guardDocument: true,
        })
      } else check(expected && same(source.selected, [editor.doc.name]), 'DOCUMENT_PROOF')
    }
    const chosen = choose(source, start, candidates)
    if (blankDocument !== undefined && editor)
      check(expected && !request && editor.doc.name === blankDocument, 'CHAIN_READBACK')
    if (blankDocument !== undefined && !editor) {
      const c = start.controls[0]
      check(
        expected &&
          !request &&
          chosen.length === 1 &&
          chosen[0]!.name === blankDocument &&
          start.controls.length === 1 &&
          c?.kind === 'multiline' &&
          c.value === '' &&
          !c.disabled &&
          locate(start, chosen[0]!.control) === c &&
          start.lines.join('\n') === '',
        'CHAIN_READBACK',
      )
    }
    const fields = request && 'fields' in request ? windowInventory(start, candidates) : undefined
    if (source.suggestions)
      verifySuggestions(source, candidates, windowInventory(start, candidates))
    if (source.formResult) {
      const result = candidates.find((c) => c.name === source.formResult)
      check(result && isField(result) && !chosen.includes(result), 'FORM_SCOPE')
    }
    // Some GTK editors keep the welcome message until the first edit after
    // a whole-second timer expires. A 1.5s delay still produced two different
    // status lines for the same input in Geany. Allow two seconds plus a
    // scheduling margin before editing, preserving full-window comparisons.
    const waitForStatus =
      source.linux &&
      (editor || source.discoverEffects || source.formResult || source.suggestions || fields) &&
      start.lines.length > 0 &&
      (fields?.inputs ?? chosen).some((c) => c.control.kind === 'multiline')
    const next = async () => {
      await host.close()
      host = await startApp(source, bridge)
      if (baseline) host = bindClock(await clockWindow(host), baseline)
      if (waitForStatus) await pause(2250)
      const state = await settle(host, host.view)
      check(host.bundle === bundle && digest(state) === initial, 'TRIAL_RESET')
      return state
    }
    const identity = {
      bundle,
      bridgeDigest,
      ...(source.linux
        ? { backend: 'atspi', ...source.linux, ...(source.image ? { image: source.image } : {}) }
        : {}),
      initial,
      approval,
      candidates,
      ...(baseline && { clock: baseline.clock }),
      ...dialogInfo,
      ...(start.menus ? { menus: start.menus } : {}),
      ...(source.suggestions ? { suggestions: source.suggestions } : {}),
      ...(source.taskApproval ? { taskProposal: proposal } : {}),
      ...(source.operationApproval ? { operationProposal: group } : {}),
    }

    // Only an approved draft mirrors its body in a changing group label.
    // Do not generalize this exception to normal control lookup.
    const draft =
      editor && isDraft(editor.guard)
        ? (view: DesktopView) => draftTarget(view, editor.doc.control, editor.guard)
        : undefined
    const find = (view: DesktopView, c: Candidate) =>
      draft && c.name === editor?.doc.name ? draft(view) : locate(view, c.control)
    const bindingFor = (controls: Candidate[]): TaskBinding => ({
      start,
      finish: group?.finish ?? proposal?.finish,
      actions: controls.map((c) => c.name),
      next,
      close,
      locate: (view, i) => find(view, controls[i]!),
      // For adjustments, check the entire last observation inside the bridge
      // immediately before dispatch, including unrelated controls.
      perform: (view, target, value) =>
        perform(
          host,
          view,
          target,
          value,
          settingsGrant ||
            stepperGrant ||
            choiceGrant ||
            editor ||
            source.selectionText ||
            source.blankDocument ||
            source.openDialog
            ? true
            : undefined,
          draft,
        ),
      read: () => settle(host),
      // Dialog output must come from the newly observed row, never an input echo.
      readings: (view) =>
        view.dialog
          ? Object.fromEntries(view.lines.map((cell, i) => ['cell:' + i, cell]))
          : Object.fromEntries([
              ...view.lines.map((line, i) => ['line:' + i, line]),
              ...candidates.flatMap(({ name, control }) => {
                const c = locate(view, control)
                return c && typeof c.value === 'string' ? [[name, c.value]] : []
              }),
            ]),
    })
    if (choice && choiceGrant) {
      const app = await learnChoice(bindingFor(chosen), choice, expected)
      return { ...app, source, identity: { ...identity, ...app.identity } }
    }
    if (stepper && stepperGrant) {
      const app = await learnStepper(bindingFor(chosen), stepper, expected)
      return { ...app, source, identity: { ...identity, ...app.identity } }
    }
    if (settings && settingsGrant) {
      const app = await learnSettings(bindingFor(chosen), settings, expected)
      return { ...app, source, identity: { ...identity, ...app.identity } }
    }
    const fieldPreview =
      fields && request && 'fields' in request
        ? await discoverFields(
            bindingFor(fields.inputs),
            approval,
            candidates,
            fields,
            request.approveFields,
          )
        : undefined
    if (
      source.suggestions ||
      source.discoverEffects ||
      source.formResult ||
      source.learnText ||
      source.discoverText ||
      source.task ||
      source.operationApproval
    ) {
      const binding = bindingFor(chosen)
      async function learn() {
        if (source.suggestions)
          return learnDesktopBatch(binding, source.suggestions.plans, candidates, expected)
        if (source.formResult) return learnDesktopForm(binding, source.formResult, expected)
        if (source.discoverEffects) return learnDesktopEffects(binding, expected)
        if (source.task) return learnDesktopTask(binding, source.task, expected)
        if (group && group.kind !== 'editor')
          return learnOperations(binding, operationTests(group, chosen), expected)
        return learnDesktopText(
          {
            ...binding,
            discover: !!source.discoverText,
            retained: !!source.retainedFrom,
          },
          expected,
        )
      }
      const app = await learn()
      return { ...app, source, identity: { ...identity, ...app.identity } }
    }
    if (editor && waitForStatus) await pause(2250)
    const guarded = editor
      ? await learnGuardedDocument(bindingFor(chosen), editor.guard, expected)
      : undefined
    let trials: Trial[] = guarded?.trials ?? []
    if (source.trials && !guarded) {
      if (expected) {
        const shape = z
          .array(
            z.strictObject({
              name: z.string(),
              sample: z.union([z.string(), z.number(), z.boolean()]).optional(),
              before: z.string(),
              after: z.string(),
              changed: z.boolean(),
              revealed: z.array(z.string()),
            }),
          )
          .max(16)
        trials = shape.parse(expected.trials)
        check(
          same(
            trials.map((t) => t.name),
            chosen.map((x) => x.name),
          ),
          'CHANGED',
        )
      } else {
        trials = await exercise(host, start, chosen)
        const clean = await next()
        check(same(trials, await exercise(host, clean, chosen)), 'TRIAL_CHANGED')
        await next()
      }
    }
    const enabled = chosen.filter(
      ({ name }) =>
        (!scope?.length || scope.includes(name)) &&
        (!source.trials || trials.some((t) => t.name === name && t.changed)),
    )
    if (chosen.length && !expected) check(enabled.length, 'UNVERIFIED')
    function read(view: DesktopView) {
      return {
        title: view.title,
        text: guarded ? '' : view.lines.join('\n'),
        controls: view.controls
          .filter((c) => !guarded || c.kind === 'multiline')
          .map((c) => {
            const entry = enabled.find((candidate) => find(view, candidate) === c)
            return {
              kind: c.kind,
              label: title(entry?.control ?? c),
              ...(c.value === undefined ? {} : { value: c.value }),
              ...(c.selected === undefined ? {} : { selected: c.selected }),
              ...(c.disabled ? { disabled: true } : entry ? { tool: entry.name } : {}),
            }
          }),
      }
    }
    let busy = false,
      closed = false
    async function run(candidate?: Candidate, value?: Value): Promise<Record<string, unknown>> {
      check(!busy && !closed, 'SESSION')
      busy = true
      try {
        const before = await settle(host)
        guarded?.verify(before)
        if (!candidate) return read(before)
        // The state-to-document adapter may write only to the initial blank.
        // Also require a matching fresh observation inside the native bridge.
        if (blankDocument !== undefined)
          check(candidate.name === blankDocument && same(before, start), 'CHAIN_READBACK')
        const target = find(before, candidate)
        if (!target || target.disabled)
          return { applied: false, reason: 'Control unavailable or changed.', ...read(before) }
        if (matches(target, value))
          return { applied: false, reason: 'Already set.', ...read(before) }
        const { after, applied } = await perform(
          host,
          before,
          target,
          value,
          guarded || blankDocument !== undefined ? true : undefined,
          draft,
        )
        if (guarded) {
          check(applied, 'DOCUMENT_READBACK')
          await guarded.commit(after, value)
          return { applied, ...read(after) }
        }
        const addedLines = after.lines.filter((line) => !before.lines.includes(line))
        return {
          applied,
          ...(applied
            ? {}
            : {
                dispatched: true,
                reason:
                  'Action dispatched. No matching change observed. Do not repeat it automatically.',
              }),
          ...(addedLines.length ? { addedLines } : {}),
          ...read(after),
        }
      } catch (error) {
        closed = true
        await close()
        throw error
      } finally {
        busy = false
      }
    }
    const action = ({ name, control }: Candidate): LiveTool => {
      const inputSchema = desktopInputSchema(control, editor?.guard)
      const verb =
        control.kind === 'menu'
          ? 'Choose menu item'
          : ['press', 'radio'].includes(control.kind)
            ? 'Press'
            : 'Set'
      return {
        name,
        description:
          verb +
          ' ' +
          JSON.stringify(title(control)) +
          ' (' +
          control.kind +
          ') in the desktop window. Returns current window text and values.',
        inputSchema,
        mutates: true,
        run: async (input) => {
          check(z.strictObject(inputSchema).safeParse(input).success, 'INPUT')
          return run({ name, control, title: title(control) }, input.value as Value | undefined)
        },
      }
    }
    return {
      source,
      preview:
        fieldPreview ??
        (choice !== undefined ? { choiceProposal: choice } : undefined) ??
        (stepper !== undefined ? { stepperProposal: stepper } : undefined) ??
        (settings !== undefined ? { settingsProposal: settings } : undefined) ??
        suggestion ??
        (group !== undefined
          ? { operationProposal: group }
          : proposal !== undefined
            ? { taskProposal: proposal }
            : undefined),
      identity: {
        ...identity,
        trials,
        ...(guarded && { documentEvidence: guarded.documentEvidence }),
      },
      close,
      tools: [
        {
          name: 'desktop_read',
          description: 'Read the current desktop window, results and available controls.',
          inputSchema: {},
          mutates: false,
          run: async (input) => {
            check(!Object.keys(input).length, 'INPUT')
            return run()
          },
        },
        ...enabled.map(action),
      ],
    }
  } catch (e) {
    await close()
    throw e
  }
}
