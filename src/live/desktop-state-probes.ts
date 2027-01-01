import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { digest } from '../generate/project.js'
import { desktopApproval, inspect, type Candidate } from './desktop.js'
import { choiceActions, choiceRow, proposeChoice } from './desktop-choice.js'
import { ensureDesktop as check, type DesktopView } from './desktop-host.js'
import { settingContracts } from './desktop-settings.js'
import { priorSettings } from './desktop-settings-proof.js'
import { proposeStepper, stepperOffsets, stepperRadius } from './desktop-stepper.js'
import { uniqueCandidates, windowCandidate } from './desktop-suggestions.js'
import { describe, manifest, type Manifest } from './manifest.js'

type Sample = Record<string, string | number | boolean>
type Probes = { tools: string[]; samples: [Sample, Sample] }
const evidence = z.strictObject({
  repeats: z.literal(2),
  states: z.array(digest).min(3).max(Math.max(7, stepperOffsets.length)),
})
const observations = z.object({
  initial: digest,
  bundle: z.string().min(1),
  bridgeDigest: digest,
  // Keep the original property order covered by the window approval.
  candidates: z.array(z.custom<Candidate>((c) => windowCandidate.safeParse(c).success)).max(64),
  settingsEvidence: z.object({ trials: z.array(z.object({ states: z.array(digest) })) }).optional(),
  choiceProposal: z.object({ initial: z.string() }).optional(),
  stepperProposal: z.object({ initial: z.int() }).optional(),
  choiceEvidence: evidence.extend({ combined: z.array(digest).length(5).optional() }).optional(),
  stepperEvidence: evidence
    .extend({ step: z.int().positive(), min: z.int(), max: z.int() })
    .optional(),
})
const scope = 'COMPOSE_SOURCE'

function plan(first: Manifest): Probes {
  const { source, identity, actions, engine } = manifest.parse(first)
  const data = observations.parse(identity)
  const { initial, candidates, choiceEvidence, stepperEvidence } = data
  check(
    source.type === 'desktop' &&
      first.edit &&
      !first.visible &&
      !first.explore &&
      source.trials &&
      source.approval &&
      source.approval === identity.approval &&
      source.approval === desktopApproval(source, identity) &&
      source.selected &&
      source.image === identity.image &&
      identity.menus === undefined &&
      identity.trials === undefined &&
      uniqueCandidates(candidates) &&
      !candidates.some((c) => c.control.kind === 'menu') &&
      new Set(candidates.map((c) => JSON.stringify(c.control.path))).size === candidates.length,
    scope,
  )

  // Candidates omit live values. Rebuild only the fields used by the
  // existing approval predicates. Unselected controls stay inert.
  const view: DesktopView = {
    title: '',
    lines: data.stepperProposal ? [String(data.stepperProposal.initial)] : [],
    controls: candidates.map(({ name, control }) => ({
      ...control,
      disabled: !source.selected!.includes(name),
      ...(control.kind === 'radio' || control.role === 'TOGGLE_BUTTON'
        ? { value: control.label === data.choiceProposal?.initial }
        : {}),
    })),
  }
  check(same(inspect(view), candidates), scope)
  const samples: [Sample, Sample] = [{}, {}]
  if (source.settingsApproval) {
    check(
      !choiceEvidence && !stepperEvidence && !data.stepperProposal && !data.choiceProposal,
      scope,
    )
    const { controls } = priorSettings(engine, source, identity)
    const observed = data.settingsEvidence!.trials.flatMap(({ states }) => states.slice(1, -1))
    check(
      same(actions, describe({ tools: settingContracts(controls) })) &&
        new Set(observed).size === observed.length &&
        !view.controls.some((c) => !c.disabled && choiceRow(view, c)),
      scope,
    )
    for (const c of controls) {
      samples[0][c.tool] = c.samples[0]!
      samples[1][c.tool] = c.samples[1] ?? c.initial
    }
  } else {
    check(identity.settingsProposal === undefined && identity.settingsEvidence === undefined, scope)
    const choice = source.choiceApproval
      ? proposeChoice(view, source.approval, candidates)
      : undefined
    const numeric = source.stepperApproval
      ? proposeStepper(view, source.approval, candidates)
      : choice?.stepper
    check(
      (choice || numeric) &&
        same(choice, identity.choiceProposal) &&
        same(numeric, identity.stepperProposal) &&
        (choice
          ? choice.approval === source.choiceApproval
          : numeric?.approval === source.stepperApproval) &&
        same(
          source.selected,
          choice ? choiceActions(choice) : [numeric!.increase.name, numeric!.decrease.name],
        ) &&
        !!choice === !!choiceEvidence &&
        !!numeric === !!stepperEvidence,
      scope,
    )

    const schemas: Record<string, z.ZodType> = {}
    if (choice && choiceEvidence) {
      const { states, combined } = choiceEvidence
      const labels = choice.options.map((o) => o.title)
      check(
        states.length === labels.length + 1 &&
          states[0] === initial &&
          states.at(-1) === initial &&
          new Set(states).size === labels.length &&
          !!combined === !!numeric,
        scope,
      )
      const alternatives = labels.filter((s) => s !== choice.initial)
      schemas[choice.tool] = z.enum(labels)
      samples[0][choice.tool] = alternatives[0]!
      samples[1][choice.tool] = numeric ? choice.initial : (alternatives[1] ?? choice.initial)
    }
    if (numeric && stepperEvidence) {
      const { step, min, max, states } = stepperEvidence
      const start = numeric.initial
      // The calibration digests are opaque here. Check restoration and every shared
      // state; the runtime checks the underlying snapshots on reconnect.
      const seen = new Map(stepperOffsets.map((offset, i) => [offset, states[i]]))
      check(
        min === start - stepperRadius * step &&
          max === start + stepperRadius * step &&
          Number.isSafeInteger(max - min) &&
          seen.get(0) === initial &&
          seen.has(1) &&
          seen.has(-1) &&
          same(
            states,
            stepperOffsets.map((n) => seen.get(n)),
          ) &&
          new Set(states).size === seen.size,
        scope,
      )
      if (choiceEvidence) {
        const mixed = choiceEvidence.combined!
        check(
          same(mixed, [initial, choiceEvidence.states[1], mixed[2], seen.get(1), initial]) &&
            new Set([...states, ...choiceEvidence.states, mixed[2]]).size ===
              seen.size + choice!.options.length,
          scope,
        )
      }
      schemas[numeric.tool] =
        step === 1
          ? z.int().min(min).max(max)
          : z.literal(Array.from({ length: stepperRadius * 2 + 1 }, (_, i) => min + i * step))
      samples[0][numeric.tool] = start + step
      samples[1][numeric.tool] = start - step
    }
    const tools = Object.keys(schemas)
    check(
      actions.length === tools.length + 1 &&
        actions.every(
          (a, i) =>
            a.name === (i ? tools[i - 1] : 'desktop_read') &&
            a.mutates === Boolean(i) &&
            same(
              a.inputSchema,
              z.toJSONSchema(z.strictObject(i ? { value: schemas[a.name]! } : {}), { io: 'input' }),
            ),
        ),
      scope,
    )
  }
  const tools = actions.slice(1).map((a) => a.name)
  check(
    same(Object.keys(samples[0]), tools) &&
      same(Object.keys(samples[1]), tools) &&
      tools.every((name) => samples[0][name] !== samples[1][name]),
    scope,
  )
  return { tools, samples }
}

export function stateProbes(first: Manifest): Probes {
  try {
    return plan(first)
  } catch {
    check(false, scope)
  }
}
