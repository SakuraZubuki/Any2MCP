import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { digest } from '../generate/project.js'
import { identifier } from '../primitives.js'
import { effectSamples } from './desktop-effect-samples.js'
import { effectName } from './desktop-effects.js'
import { parameters } from './desktop-form.js'
import { keypadTests } from './desktop-operations.js'
import { validateTaskExamples } from './desktop-task.js'
import { expandTrace, type Plan } from './desktop-trace.js'
import { desktopSelection, hash, taskString, windowSuggestions, type WindowPlan } from './local.js'

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('DESKTOP_REVIEW_PROOF')
}

const observation = z.strictObject({ states: z.array(digest).min(2).max(25), output: digest })
const formTrial = observation.extend({ input: z.record(identifier, taskString), echo: z.boolean() })
const effectTrial = observation.extend({
  input: taskString,
  path: desktopSelection,
  outcome: z.enum(['changed', 'unchanged', 'selection', 'disabled', 'invalid']),
  numeric: z.string().min(1).max(64).optional(),
})
const reader = z
  .string()
  .regex(/^(?:equation|line:(?:0|[1-9][0-9]?|1[0-7][0-9])|desktop_set_[a-z0-9_]{1,51})$/)
const keyTrial = observation.extend({ matches: z.array(reader).min(1).max(244) })
const setter = /^desktop_set_[a-z0-9_]+$/
const fixed = (tool: string) => ({ kind: 'fixed' as const, tool })
const value = (tool: string, input: string) => ({ kind: 'value' as const, tool, input })
function semantic<T extends { states: string[] }>({ states: _, ...rest }: T) {
  return rest
}

// Read only observations from disk. Each validator reconstructs the expected
// envelope and compares it in full before dropping platform-specific stamps.
const forms = z.object({ form: z.object({ trials: z.array(formTrial).max(10) }) })
const effects = z.object({ effects: z.object({ trials: z.array(effectTrial).max(10) }) })
const pairs = z.array(z.tuple([keyTrial, keyTrial])).max(9)
const keypad = z.object({ operations: z.tuple([z.object({ proofs: pairs })]) })

// Range baselines vary with the initial value. Retain the exact tested
// integers for comparison, including the per-field rotation on forms.
function sampleKind(values: string[], offset = 0) {
  const ordered = [...values.slice(3 - offset), ...values.slice(0, 3 - offset)]
  if (ordered.every((v) => Number.isSafeInteger(Number(v)) && String(Number(v)) === v)) {
    check(ordered.every((v, i) => !i || Number(v) > Number(ordered[i - 1])))
    return 'range'
  }
  const kind = ordered[0]!.includes('\n') ? 'multiline' : 'text'
  const samples = effectSamples({
    kind,
    disabled: false,
    value: '',
    label: '',
    role: 'TEXT',
    identifier: '',
    path: [],
  })
  check(same(samples, ordered))
  return kind
}

function formEvidence(
  { name, tools, result: channel }: WindowPlan,
  proof: unknown,
  initial: string,
) {
  const button = tools.at(-1)!.startsWith('desktop_press_')
  const fields = button ? tools.slice(0, -1) : tools
  const n = fields.length
  check(name.startsWith('desktop_form_') && n >= 1 && n <= 3 && fields.every((f) => setter.test(f)))
  const keys = parameters(fields)
  const plan: Plan = { steps: fields.map((tool, i) => value(tool, keys[i]!)), digits: {} }
  if (button) plan.steps.push(fixed(tools.at(-1)!))
  const { trials } = forms.parse(proof).form
  check(trials.length === 2 * (n + 2) && !trials.every((t) => t.echo))
  const base = trials[0]!
  const last = trials.at(-1)!
  for (const [i, key] of keys.entries()) {
    const variant = trials[(i + 1) * 2]!
    const kind = sampleKind([base.input[key]!, variant.input[key]!, last.input[key]!], i)
    check(
      same(variant.input, { ...base.input, [key]: variant.input[key] }) &&
        same(variant.states.slice(0, i + 1), base.states.slice(0, i + 1)) &&
        variant.states[i + 1] !== base.states[i + 1] &&
        variant.states.at(-1) !== base.states.at(-1) &&
        variant.output !== base.output,
    )
    // A range can be mirrored as "4.0" rather than "4".
    if (n === 1)
      for (const t of trials) {
        const equal = t.output === hash(t.input[key]!)
        check(t.echo === equal || (kind === 'range' && t.echo))
      }
  }
  for (const [i, t] of trials.entries()) {
    check(
      t.states[0] === initial &&
        t.states.length === tools.length + 1 &&
        Object.keys(t.input).length === n &&
        keys.every((k) => Object.hasOwn(t.input, k)) &&
        t.output !== hash('') &&
        (!t.echo || n === 1) &&
        (!button || t.states.at(-1) !== t.states.at(-2)) &&
        (!(i % 2) || same(t, trials[i - 1])),
    )
  }
  const form = { name, channel, plan, trials }
  check(same(proof, { form }))
  return { form: { ...form, trials: trials.map(semantic) } }
}

function effectEvidence({ name, tools }: WindowPlan, proof: unknown, initial: string) {
  const channel = tools[0]!,
    cmd = tools.at(-1)!
  const selection = tools.length === 3
  check(
    name === effectName(cmd) &&
      setter.test(channel) &&
      (tools.slice(1).every((s) => s.startsWith('desktop_menu_')) ||
        (!selection && cmd.startsWith('desktop_press_'))),
  )
  const { trials } = effects.parse(proof).effects
  check(trials.length === (selection ? 10 : 6))
  const changes = trials.slice(-6)
  const samples = changes.filter((_, i) => i % 2 === 0)
  const kind = sampleKind(samples.map((t) => t.input))
  check(!selection || kind === 'multiline')
  for (const t of trials) {
    check(
      t.states[0] === initial &&
        t.states.length === t.path.length + Number(t.outcome !== 'disabled'),
    )
    if (t.outcome === 'changed')
      check(
        t.output !== hash(t.input) && t.output !== hash('') && t.states.at(-1) !== t.states.at(-2),
      )
    else if (t.outcome !== 'invalid') check(t.output === hash(t.input))
    if (kind === 'range')
      check(
        t.numeric &&
          t.numeric.trim() &&
          Number.isFinite(Number(t.numeric)) &&
          Number(t.numeric) !== Number(t.input) &&
          hash(t.numeric) === t.output,
      )
    else check(t.numeric === undefined)
  }
  for (const [i, t] of samples.entries()) {
    check(t.outcome === 'changed' && same(t.path, tools) && same(t, changes[i * 2 + 1]))
    if (selection) {
      const s = trials[i]!
      check(
        s.outcome === 'selection' &&
          same(s.path, tools.slice(0, 2)) &&
          s.input === t.input &&
          s.states.at(-1) !== s.states.at(-2) &&
          same(s.states, t.states.slice(0, 3)),
      )
    }
  }
  // The command-alone observation is distinct from all three selected runs.
  if (selection) {
    const direct = trials[3]!
    check(
      same(direct.path, [channel, cmd]) &&
        direct.input === samples[0]!.input &&
        direct.outcome !== 'selection' &&
        direct.states[1] === samples[0]!.states[1],
    )
  }
  const results = samples.map((t) => (kind === 'range' ? Number(t.numeric) : t.output))
  check(new Set(results).size === 3)
  const signs =
    kind === 'range'
      ? samples.map((t) => (Number(t.numeric) > Number(t.input) ? 'increase' : 'decrease'))
      : []
  const operations = [
    {
      name,
      channel,
      ...(new Set(signs).size === 1 && { direction: signs[0] }),
      plan: { steps: [value(channel, 'value'), ...tools.slice(1).map(fixed)], digits: {} },
      verification: { repeat: true, challenges: samples.map((t) => t.output) },
    },
  ]
  check(same(proof, { effects: { trials, operations } }))
  return { effects: { trials: trials.map(semantic), operations } }
}

// One approved operator and one final key imply exactly one search attempt.
// Its observations must also be the first run of each training pair.
function keypadEvidence({ name, tools }: WindowPlan, proof: unknown, initial: string) {
  const lesson = keypadTests().find((t) => 'desktop_' + t.lesson.name === name)?.lesson
  check(lesson && tools.every((t) => t.startsWith('desktop_press_')))
  const verification = { relation: validateTaskExamples(lesson) }
  const plan: Plan = {
    steps: [
      { kind: 'keys', input: 'left' },
      fixed(tools[10]!),
      { kind: 'keys', input: 'right' },
      fixed(tools[11]!),
    ],
    digits: Object.fromEntries(tools.slice(0, 10).map((key, i) => [i, key])),
  }
  const tests = [...lesson.training, ...lesson.heldOut]
  const { proofs } = keypad.parse(proof).operations[0]
  check(proofs.length === tests.length)
  const trials = proofs
    .slice(0, lesson.training.length)
    .map(([{ states, matches }]) => ({ states, matches }))
  const common = trials[0]!.matches.filter((key) => trials.every((t) => t.matches.includes(key)))
  check(common.length === 1)
  const channel = common[0]!
  for (const [i, [a, b]] of proofs.entries()) {
    const { input, output } = tests[i]!
    check(
      same(a, b) &&
        a.states[0] === initial &&
        a.states.length === expandTrace(plan, input).length + 1 &&
        a.output === hash(output) &&
        a.matches.includes(channel) &&
        same(a.matches, [...new Set(a.matches)].sort()),
    )
  }
  const operation = { name, plan, channel, verification }
  const search = { selected: 0, attempts: [{ plan, trials }] }
  check(same(proof, { operations: [{ ...operation, search, proofs }] }))
  return {
    operations: [
      {
        ...operation,
        inputs: tests.map((test) => test.input),
        search: { selected: 0, attempts: [{ plan, trials: trials.map(semantic) }] },
        proofs: proofs.map((pair) => pair.map(semantic)),
      },
    ],
  }
}

export function batchEvidence(plan: WindowPlan, proof: unknown, initial: string) {
  try {
    windowSuggestions.shape.plans.parse([plan])
    digest.parse(initial)
    if (plan.kind === 'form') return formEvidence(plan, proof, initial)
    if (plan.kind === 'effect') return effectEvidence(plan, proof, initial)
    return keypadEvidence(plan, proof, initial)
  } catch {
    throw Error('DESKTOP_REVIEW_PROOF')
  }
}
