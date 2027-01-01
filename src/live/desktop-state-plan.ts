import { isDeepStrictEqual as same } from 'node:util'
import { documentProof, isDraft } from './desktop-document.js'
import { identifier } from '../primitives.js'
import { ensureDesktop as check } from './desktop-host.js'
import { hash, priorDraftEngines, priorGuardedEngines, priorStateEngines } from './local.js'
import type { Manifest } from './manifest.js'
import { choiceApproval, type ChoiceProposal } from './desktop-choice.js'
import { stepperApproval, type StepperProposal } from './desktop-stepper.js'
import { settingsProposal, type SettingsProposal } from './desktop-settings.js'
import { stateStamp, stateValue, type StatePlan } from './desktop-state.js'
import { readStateExample, type StateExample } from './desktop-state-example.js'

export function stateSource(s: Manifest['source']) {
  return s.type === 'desktop' && !!(s.settingsApproval || s.choiceApproval || s.stepperApproval)
}

// Prefer short names. If shortening would lose information, preserve the
// verbs for the entire group so a fallback never collides with another label.
export function stateParameters(tools: string[]) {
  const names = tools.map((tool) => tool.replace(/^desktop_(select|set)_/, ''))
  const short =
    new Set(names).size === names.length && names.every((n) => identifier.safeParse(n).success)
  return tools.map((tool, i) => ({
    tool,
    parameter: short ? names[i]! : tool.slice('desktop_'.length),
  }))
}

// Only accept an order actually demonstrated in full. A second recording may
// omit a setter exactly when its requested value is already present on opening.
export async function stateExamples(
  o: {
    demo: string
    check: string
    pin: string
    withPin: string
  },
  current?: Manifest,
) {
  const [a, b] = await Promise.all([readStateExample(o.demo), readStateExample(o.check)])
  const writes = a.writes.length >= b.writes.length ? a.writes : b.writes
  check(
    a.pin === b.pin &&
      a.withPin === b.withPin &&
      a.second === b.second &&
      same(a.start, b.start) &&
      same(a.blank, b.blank) &&
      [a, b].every((e) =>
        same(
          e.writes,
          writes.filter((t) => e.writes.includes(t)),
        ),
      ) &&
      (a.start.text ? a.start.controls.length === writes.length : writes.length === 1),
    'COMPOSE_EXAMPLES',
  )
  const prior = a.pin !== o.pin || a.withPin !== o.withPin
  const engine =
    prior && current
      ? ([...priorStateEngines].reverse().find((v) => earlierPin(current, v) === a.pin) ?? '0.60.0')
      : '0.60.0'
  const state: StatePlan = {
    start: stateStamp(a.start),
    blank: stateStamp(a.blank),
    fields: stateParameters(writes),
    ...(!a.start.text && { read: writes[0] }),
    ...(prior && {
      prior: {
        engine,
        pin: a.pin,
        withPin: a.withPin,
      },
    }),
  }
  function normalize(e: StateExample) {
    const input = Object.fromEntries(
      state.fields.map(({ tool, parameter: key }) => [key, stateValue(e.final, tool)]),
    )
    return { ...e, input, mode: 'state' as const, first: writes[0]! }
  }
  return { demo: normalize(a), held: normalize(b), state }
}

// Earlier logs have no authority to open an older server. Check whether the
// two *current*, separately pinned services would have produced exactly the
// recorded pins under that engine, with the same bridge, actions and evidence.
function earlierPin(current: Manifest, engine: string) {
  const { source, identity } = structuredClone(current)
  check(source.type === 'desktop' && source.approval, 'COMPOSE_SOURCE')
  const window = source.approval
  if (source.settingsApproval) {
    const settings = identity.settingsProposal as SettingsProposal | undefined
    check(
      settings &&
        Array.isArray(settings.controls) &&
        settings.approval === source.settingsApproval &&
        same(settings, settingsProposal(window, settings.controls)),
      'COMPOSE_EXAMPLES',
    )
    const plan = settingsProposal(window, settings.controls, engine)
    identity.settingsProposal = plan
    source.settingsApproval = plan.approval
  }
  let stepper: StepperProposal | undefined
  if (source.stepperApproval || identity.stepperProposal) {
    const original = identity.stepperProposal as StepperProposal | undefined
    check(original, 'COMPOSE_EXAMPLES')
    const { approval, ...plan } = original
    check(
      approval === stepperApproval(window, plan) &&
        (!source.stepperApproval || source.stepperApproval === approval),
      'COMPOSE_EXAMPLES',
    )
    stepper = { approval: stepperApproval(window, plan, engine), ...plan }
    identity.stepperProposal = stepper
    if (source.stepperApproval) source.stepperApproval = stepper.approval
  }
  if (source.choiceApproval) {
    const choice = identity.choiceProposal as ChoiceProposal | undefined
    check(choice, 'COMPOSE_EXAMPLES')
    const { approval: granted, ...plan } = choice
    check(
      granted === source.choiceApproval &&
        granted === choiceApproval(window, plan) &&
        same(plan.stepper, current.identity.stepperProposal),
      'COMPOSE_EXAMPLES',
    )
    if (stepper) plan.stepper = stepper
    const approval = choiceApproval(window, plan, engine)
    identity.choiceProposal = { approval, ...plan }
    source.choiceApproval = approval
  }
  return hash(JSON.stringify({ ...current, source, identity, engine }))
}

export function verifyDocumentSource(second: Manifest, document: string) {
  const to = second.source
  check(
    to.type === 'desktop' &&
      to.trials &&
      to.approval &&
      to.approval === second.identity.approval &&
      !to.menus &&
      !second.visible &&
      !second.storeId &&
      second.actions.some((a) => !a.mutates && a.name === 'desktop_read') &&
      !to.choiceApproval &&
      !to.settingsApproval &&
      !to.stepperApproval &&
      !to.learnText &&
      !to.discoverText &&
      !to.suggestions &&
      !to.task &&
      !to.formResult &&
      !to.operationApproval &&
      !to.discoverEffects &&
      same(to.selected, [document]) &&
      second.actions.length === 2 &&
      second.actions.some((a) => a.mutates && a.name === document),
    'COMPOSE_SOURCE',
  )
  const candidates = second.identity.candidates as { name: string; control: { kind: string } }[]
  const trials = second.identity.trials as {
    name: string
    changed: boolean
    before: string
    after: string
    revealed: string[]
  }[]
  const guard = to.guardDocument
    ? documentProof(second.identity, document).documentEvidence.guard
    : undefined
  if (!guard)
    check(
      second.identity.documentEvidence === undefined &&
        Array.isArray(candidates) &&
        candidates.length === 1 &&
        candidates[0]?.name === document &&
        candidates[0]?.control?.kind === 'multiline',
      'COMPOSE_SOURCE',
    )
  check(
    Array.isArray(trials) &&
      trials.length === 1 &&
      trials[0]?.name === document &&
      trials[0].changed === true &&
      typeof trials[0].before === 'string' &&
      trials[0].before === second.identity.initial &&
      typeof trials[0].after === 'string' &&
      trials[0].before !== trials[0].after &&
      same(trials[0].revealed, []),
    'COMPOSE_SOURCE',
  )
  return guard
}

export function verifyStateSources(
  state: Pick<StatePlan, 'fields' | 'read' | 'prior'> & {
    discovery?: { projection: 'labels' | 'text' }
  },
  first: Manifest,
  second: Manifest,
  document: string,
) {
  const from = first.source,
    to = second.source
  check(
    from.type === 'desktop' &&
      stateSource(from) &&
      to.type === 'desktop' &&
      from.trials &&
      from.approval &&
      from.approval === first.identity.approval &&
      first.actions.filter((a) => !a.mutates).length === 1 &&
      first.actions.some((a) => !a.mutates && a.name === 'desktop_read') &&
      !from.menus &&
      !first.visible &&
      !first.storeId &&
      (state.read || state.discovery?.projection === 'labels'
        ? !!from.settingsApproval
        : !!(from.choiceApproval || from.stepperApproval)) &&
      same(state.fields, stateParameters(state.fields.map((f) => f.tool))) &&
      (state.read || first.actions.length === state.fields.length + 1) &&
      !(
        to.guardDocument &&
        state.prior &&
        !priorGuardedEngines.some((v) => v === state.prior?.engine)
      ),
    'COMPOSE_SOURCE',
  )
  const guard = verifyDocumentSource(second, document)
  if (state.prior) {
    if (guard?.header)
      check(
        priorDraftEngines.some((v) => v === state.prior?.engine) ||
          (state.prior.engine === '0.65.0' && !isDraft(guard)),
        'COMPOSE_SOURCE',
      )
    const { engine, pin, withPin } = state.prior
    check(
      earlierPin(first, engine) === pin && earlierPin(second, engine) === withPin,
      'COMPOSE_EXAMPLES',
    )
  }
  return Object.fromEntries(
    state.fields.map(({ tool, parameter: key }) => {
      const actions = first.actions.filter((t) => t.mutates && t.name === tool)
      const schema = actions[0]?.inputSchema
      const props = schema?.properties
      check(
        actions.length === 1 &&
          schema?.type === 'object' &&
          schema.additionalProperties === false &&
          same(schema.required, ['value']) &&
          props &&
          typeof props === 'object' &&
          !Array.isArray(props) &&
          props.value !== undefined &&
          same(Object.keys(props), ['value']),
        'COMPOSE_SOURCE',
      )
      return [key, props.value]
    }),
  )
}
