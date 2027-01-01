import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { effectArgument, effectSamples } from './desktop-effect-samples.js'
import { ensureDesktop as check, type DesktopControl, type DesktopView } from './desktop-host.js'
import { sessionTask, taskSession, type TaskBinding } from './desktop-task.js'
import type { Plan } from './desktop-trace.js'
import { desktopSelection, hash, taskOutput, taskString } from './local.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const trial = z.strictObject({
  input: z.record(identifier, taskString),
  states: z.array(digest).min(2).max(5),
  output: digest,
  echo: z.boolean(),
})
type Trial = z.infer<typeof trial>
const stamp = (view: DesktopView) => hash(JSON.stringify(view))
const setter = /^desktop_set_[a-z0-9_]{1,51}$/

export function parameters(tools: string[]) {
  const keys = tools.map((tool) => tool.slice('desktop_set_'.length))
  const used = new Set(keys)
  return keys.map((key, i) => {
    if (identifier.safeParse(key).success) return key
    let n = i + 1
    while (used.has('field_' + n)) n++
    const fallback = 'field_' + n
    used.add(fallback)
    return fallback
  })
}

function matches(c: DesktopControl, actual: string, requested: string) {
  return c.kind === 'range'
    ? /^-?(?:0|[1-9][0-9]*)(?:\.0+)?$/.test(actual) && Number(actual) === Number(requested)
    : actual === requested
}

export function formContract(
  keys: string[],
  fields: DesktopControl[],
  button: boolean,
  channel: string,
  approvedName?: string,
) {
  const base = 'desktop_form_' + channel.slice('desktop_set_'.length)
  const name =
    approvedName ?? (base.length <= 63 ? base : base.slice(0, 50) + '_' + hash(base).slice(0, 12))
  return {
    name,
    mutates: true,
    description:
      'Fill ' +
      keys.join(', ') +
      (button ? ' and press the approved button' : '') +
      '. Read ' +
      channel +
      ' as text. Repeats in two new instances to check consistency only.',
    inputSchema: Object.fromEntries(keys.map((k, i) => [k, effectArgument(fields[i]!)])),
  }
}

// The write order and the distinct result field are fixed before any trial.
// Other fields can legitimately move together, so compare complete views
// across identical runs rather than requiring unrelated fields to stay still.
export async function calibrateForm(
  b: TaskBinding,
  channel: string,
  expected?: Record<string, unknown>,
  approvedName?: string,
) {
  const { start, actions, locate } = b
  check(
    desktopSelection.safeParse(actions).success &&
      actions.length <= 4 &&
      setter.test(channel) &&
      !actions.includes(channel),
    'FORM_SCOPE',
  )
  const controls = actions.map((_, i) => {
    const c = locate(start, i)
    check(c, 'FORM_SCOPE')
    return c
  })
  const button = controls.at(-1)!.kind === 'press'
  const fields = button ? controls.slice(0, -1) : controls
  check(
    fields.length >= 1 &&
      fields.length <= 3 &&
      fields.every(
        (c, i) => setter.test(actions[i]!) && ['text', 'multiline', 'range'].includes(c.kind),
      ) &&
      (!button || actions.at(-1)!.startsWith('desktop_press_')) &&
      typeof b.readings(start)[channel] === 'string',
    'FORM_SCOPE',
  )
  const keys = parameters(actions.slice(0, fields.length))
  // Equal ranges and text controls would otherwise get identical baselines.
  const samples = fields.map((c, i) => {
    const values = effectSamples(c)
    return [...values.slice(i), ...values.slice(0, i)]
  })
  const plan: Plan = {
    steps: keys.map((input, i) => ({ kind: 'value', tool: actions[i]!, input })),
    digits: {},
  }
  if (button) plan.steps.push({ kind: 'fixed', tool: actions.at(-1)! })
  const { name, inputSchema, description } = formContract(
    keys,
    fields,
    button,
    channel,
    approvedName,
  )
  const schema = z.strictObject(inputSchema)
  function prepare(raw: unknown) {
    const parsed = schema.safeParse(raw)
    check(parsed.success, 'TASK_INPUT')
    return parsed.data
  }
  const initial = stamp(start)
  async function run(input: Trial['input']) {
    let view = await b.next()
    check(stamp(view) === initial, 'TASK_RESET')
    const states = [initial]
    function verify(current: DesktopView, i: number) {
      const actual = locate(current, i)?.value
      const requested = input[keys[i]!]!
      check(typeof actual === 'string' && matches(fields[i]!, actual, requested), 'TASK_VALUE')
    }
    for (const [i, c] of controls.entries()) {
      const target = locate(view, i)
      check(target && !target.disabled && target.kind === c.kind, 'TASK_CHANGED')
      const raw = c.kind === 'press' ? undefined : input[keys[i]!]!
      const { after, applied } = await b.perform(
        view,
        target,
        c.kind === 'range' ? Number(raw) : raw,
      )
      check(applied, 'TASK_VALUE')
      if (c.kind !== 'press') verify(after, i)
      else check(b.readings(after)[channel] !== b.readings(view)[channel], 'FORM_UNVERIFIED')
      states.push(stamp(after))
      view = after
    }
    const observed = await b.read()
    check(same(view, observed), 'TASK_CHANGED')
    for (let i = 0; i < fields.length; i++) verify(observed, i)
    const text = b.readings(observed)[channel]
    check(typeof text === 'string' && taskOutput.safeParse(text).success, 'TASK_OUTPUT')
    // A single field may be mirrored with a different decimal precision.
    // In a multi-input form the independent perturbations rule out a simple mirror.
    const echo = fields.length === 1 && matches(fields[0]!, text, input[keys[0]!]!)
    return {
      text,
      final: { view: observed, states },
      proof: { input, states, output: hash(text), echo },
    }
  }

  // Baseline, one change per input, then one fresh joint challenge. The
  // synthetic values are regenerated locally even when restoring evidence.
  const inputs = Array.from({ length: fields.length + 2 }, (_, j) =>
    prepare(
      Object.fromEntries(
        keys.map((k, i) => [k, samples[i]![j === fields.length + 1 ? 2 : j === i + 1 ? 1 : 0]]),
      ),
    ),
  )
  const saved =
    expected === undefined
      ? undefined
      : z.object({ trials: z.array(trial).length(inputs.length * 2) }).safeParse(expected?.form)
  if (saved) check(saved.success, 'FORM_PROOF')
  const trials: Trial[] = []
  for (const [j, input] of inputs.entries()) {
    for (let pass = 0; pass < 2; pass++) {
      const proof = saved ? saved.data?.trials[trials.length] : (await run(input)).proof
      check(
        proof &&
          same(input, proof.input) &&
          proof.states[0] === initial &&
          proof.states.length === actions.length + 1 &&
          proof.output !== hash('') &&
          (!button || proof.states.at(-1) !== proof.states.at(-2)),
        'FORM_PROOF',
      )
      if (pass) check(same(proof, trials.at(-1)), 'TASK_REPEAT')
      trials.push(proof)
    }
    if (j > 0 && j <= fields.length) {
      const baseline = trials[0]!
      const variant = trials.at(-1)!
      // A change to field j cannot alter the preceding steps.
      check(
        same(variant.states.slice(0, j), baseline.states.slice(0, j)) &&
          variant.states[j] !== baseline.states[j] &&
          variant.states.at(-1) !== baseline.states.at(-1),
        'FORM_PROOF',
      )
      check(variant.output !== baseline.output, 'FORM_UNVERIFIED')
    }
  }
  check(!trials.every((t) => t.echo), 'TASK_ECHO')
  const form = { name, channel, plan, trials }
  if (expected) check(same(form, expected.form), 'FORM_PROOF')
  else check(stamp(await b.next()) === initial, 'TASK_RESET')

  let challenge = !!expected
  const task = sessionTask<Trial['input']>({
    label: name,
    description,
    proof: form,
    inputSchema,
    prepare,
    async execute(input) {
      if (challenge) {
        const held = trials.at(-1)!
        check(same((await run(held.input)).proof, held), 'TASK_CHALLENGE')
        challenge = false
      }
      const one = await run(input)
      const known = trials.find((t) => same(t.input, input))
      check(!known || same(one.proof, known), 'TASK_RESULT')
      const two = await run(input)
      check(same(one.proof, two.proof) && one.text === two.text, 'TASK_REPEAT')
      return { text: two.text, final: two.final, verification: 'repeat' }
    },
  })
  return { tasks: [task], identity: { form } }
}

export async function learnDesktopForm(
  b: TaskBinding,
  channel: string,
  expected?: Record<string, unknown>,
) {
  const { tasks, identity } = await calibrateForm(b, channel, expected)
  return taskSession(b, tasks, identity, !!expected)
}
