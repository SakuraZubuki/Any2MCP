import { WidgetFailure } from '../widget/page.js'
import { maxProbes, maxSteps, type Step, type WizardContract } from './contract.js'
import type { Stage } from './dom.js'

type Input = Record<string, string>
type Sample = { input: Input; expected: string }
type Examples = { keys: string[]; training: Sample[]; heldOut: Sample[] }
type Route = Pick<WizardContract, 'steps' | 'terminal'>
type Probe = (steps: Step[], input: Input) => Promise<Stage | null>

// Each parameter can be used once, in any screen. Values that cannot possibly
// fill a control in a training run can be excluded without trying the button.
function assignments(fields: Stage['fields'], keys: string[], samples: Sample[]): string[][] {
  const [field, ...rest] = fields
  if (!field) return [[]]
  const accepts = (v: string) =>
    field.kind === 'select'
      ? field.choices.includes(v)
      : field.kind === 'number'
        ? /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v)
        : true
  return keys.flatMap((k) =>
    samples.every((s) => accepts(s.input[k]!))
      ? assignments(
          rest,
          keys.filter((v) => v !== k),
          samples,
        ).map((tail) => [k, ...tail])
      : [],
  )
}

export function result(route: Route, stage: Stage | null) {
  if (
    !stage ||
    stage.fields.length ||
    stage.buttons ||
    route.terminal.digest !== stage.digest ||
    route.terminal.displays !== stage.displays.length
  )
    return undefined
  const value = stage.displays[route.terminal.output]
  return value && value.length <= 4096 && value === value.trim() && !value.includes('\0')
    ? value
    : undefined
}

export async function search(initial: Stage, { keys, training, heldOut }: Examples, replay: Probe) {
  let probes = 0,
    candidates = 0
  const probe = (steps: Step[], sample: Sample) => {
    if (++probes > maxProbes) throw new WidgetFailure('WIZARD_BUDGET')
    return replay(steps, sample.input)
  }
  let routes: Route[] = []
  const first = training[0]!
  async function expand(stage: Stage, steps: Step[], remaining: string[]): Promise<void> {
    if (!stage.buttons) {
      if (remaining.length || stage.fields.length || steps.length < 2) return
      candidates += stage.displays.length
      for (let output = 0; output < stage.displays.length; output++) {
        const terminal = { digest: stage.digest, displays: stage.displays.length, output }
        const route = { steps, terminal }
        if (result(route, stage) === first.expected) routes.push(route)
      }
      return
    }
    if (steps.length === maxSteps) return
    for (const fields of assignments(stage.fields, remaining, training)) {
      for (let button = 0; button < stage.buttons; button++) {
        const path = [...steps, { digest: stage.digest, fields, button, buttons: stage.buttons }]
        const next = await probe(path, first)
        if (next)
          await expand(
            next,
            path,
            remaining.filter((k) => !fields.includes(k)),
          )
      }
    }
  }
  await expand(initial, [], keys)
  const survivors = [routes.length]
  for (const sample of training.slice(1)) {
    if (!routes.length) break
    // Multiple output positions can share one replay of the same path.
    const seen = new Map<Step[], Stage | null>()
    const matches: Route[] = []
    for (const route of routes) {
      if (!seen.has(route.steps)) seen.set(route.steps, await probe(route.steps, sample))
      if (result(route, seen.get(route.steps)!) === sample.expected) matches.push(route)
    }
    routes = matches
    survivors.push(routes.length)
  }
  if (!routes.length) throw new WidgetFailure('WIZARD_NO_MATCH')
  if (routes.length !== 1) throw new WidgetFailure('WIZARD_AMBIGUOUS')
  const winner = routes[0]!
  for (const sample of heldOut) {
    if (result(winner, await probe(winner.steps, sample)) !== sample.expected)
      throw new WidgetFailure('WIZARD_HOLDOUT_FAILED')
  }
  return { ...winner, probes, candidates, survivors }
}
