import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { ensureDesktop as check, type DesktopControl, type DesktopView } from './desktop-host.js'
import { effectArgument, effectSamples } from './desktop-effect-samples.js'
import {
  sessionTask,
  taskSession,
  type TaskBinding,
  type CheckedOperation,
} from './desktop-task.js'
import { desktopSelection, hash, taskString, taskOutput } from './local.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const evidence = z.strictObject({
  path: desktopSelection,
  input: taskString,
  states: z.array(digest).min(2).max(4),
  outcome: z.enum(['changed', 'unchanged', 'selection', 'disabled', 'invalid']),
  output: digest,
  numeric: z.string().max(64).optional(),
})
type Trial = z.infer<typeof evidence>
const stamp = (view: DesktopView) => hash(JSON.stringify(view))
const caption = (c: DesktopControl) => [...(c.groups ?? []), c.label].join(' › ')

export function effectName(command: string) {
  const name = 'desktop_effect_' + command.slice('desktop_'.length)
  return name.length <= 63 ? name : name.slice(0, 50) + '_' + hash(name).slice(0, 12)
}

function checkScope(actions: string[]) {
  check(
    desktopSelection.safeParse(actions).success && actions.length >= 2 && actions.length <= 6,
    'EFFECT_SCOPE',
  )
}

// The approved command path determines its name. Its only output channel
// is the field the user allowed us to change.
export async function calibrateEffects(b: TaskBinding, expected?: Record<string, unknown>) {
  const { start, actions, locate } = b
  checkScope(actions)
  const controls = actions.map((_, i) => {
    const c = locate(start, i)
    check(c, 'EFFECT_SCOPE')
    return c
  })
  return calibrate(actions, controls, stamp(start), expected, b)
}

// Offline review has no host. Only return contracts and paired observations,
// never a runnable task or a numeric result copied from a trial.
export async function verifyEffectContracts(
  actions: string[],
  controls: DesktopControl[],
  initial: string,
  proof: unknown,
) {
  checkScope(actions)
  check(controls.length === actions.length, 'EFFECT_SCOPE')
  const { tasks, identity } = await calibrate(actions, controls, initial, { effects: proof })
  const numeric = controls.some((c) => c.kind === 'range')
  for (const t of identity.effects.trials) {
    // Each sample is deliberately different from the starting value. Only
    // numeric controls can reformat an unchanged input, e.g. "12" as "12.0".
    check(t.states[1] !== initial, 'EFFECT_PROOF')
    if (t.outcome === 'changed') check(t.output !== hash(''), 'EFFECT_PROOF')
    else if (!numeric && t.outcome !== 'invalid') check(t.output === hash(t.input), 'EFFECT_PROOF')
  }
  return tasks.map(({ proof: { name }, description, inputSchema }, i) => {
    const operation = identity.effects.operations[i]!
    const path = operation.plan.steps.map((s) => s.tool)
    const trials = identity.effects.trials.filter((t) => same(t.path, path))
    check(trials.length === 6, 'EFFECT_PROOF')
    return {
      contract: { name, mutates: true, description, inputSchema },
      trials: trials.filter((_, j) => j % 2 === 0).map(({ input, output }) => ({ input, output })),
    }
  })
}

async function calibrate(
  actions: string[],
  controls: DesktopControl[],
  initial: string,
  expected: Record<string, unknown> | undefined,
  b?: TaskBinding,
) {
  const indices = controls.map((_, i) => i)
  const commands = indices.filter((i) => ['menu', 'press'].includes(controls[i]!.kind))
  const fields = indices.filter((i) => !commands.includes(i))
  check(fields.length === 1, 'EFFECT_SCOPE')
  const field = fields[0]!
  const source = controls[field]!
  const channel = actions[field]!
  const numeric = source.kind === 'range'
  const inputSchema = { value: effectArgument(source) }
  const schema = z.strictObject(inputSchema)
  function prepare(args: unknown) {
    const parsed = schema.safeParse(args)
    check(parsed.success, 'TASK_INPUT')
    return parsed.data.value
  }

  const otherFields = (view: DesktopView, main: DesktopControl) =>
    view.controls.filter((c) => c !== main && c.kind !== 'menu' && c.kind !== 'press')
  const neighbors = b && otherFields(b.start, source)
  function readField(view: DesktopView) {
    const c = b?.locate(view, field)
    check(
      c && !c.disabled && typeof c.value === 'string' && same(neighbors, otherFields(view, c)),
      'TASK_CHANGED',
    )
    return { text: c.value, selected: c.selected }
  }
  const equal = (a: string, b: string) => (numeric ? Number(a) === Number(b) : a === b)
  const pathNames = (path: number[]) => path.map((i) => actions[i]!)

  async function run(path: number[], input: string, probing = false) {
    check(b, 'EFFECT_PROOF')
    let view = await b.next()
    check(stamp(view) === initial, 'TASK_RESET')
    const states = [initial]
    let disabled = false
    for (const [step, i] of path.entries()) {
      const target = b.locate(view, i)
      check(target, 'TASK_CHANGED')
      if (probing && step === path.length - 1 && target.disabled) {
        disabled = true
        break
      }
      check(!target.disabled, 'TASK_CHANGED')
      const { after, applied } = await b.perform(
        view,
        target,
        step ? undefined : numeric ? Number(input) : input,
      )
      const current = readField(after)
      if (!step) check(applied && equal(input, current.text) && !current.selected, 'TASK_VALUE')
      else if (step < path.length - 1)
        check(applied && current.text === input && current.selected === input, 'TASK_CHANGED')
      states.push(stamp(after))
      view = after
    }
    const observed = await b.read()
    check(same(view, observed), 'TASK_CHANGED')
    const { text, selected } = readField(observed)
    check(b.readings(observed)[channel] === text, 'TASK_CHANGED')
    const outcome = !taskOutput.safeParse(text).success
      ? 'invalid'
      : disabled
        ? 'disabled'
        : !equal(text, input)
          ? 'changed'
          : selected === input && path.length === 2
            ? 'selection'
            : 'unchanged'
    const proof: Trial = {
      path: pathNames(path),
      input,
      states,
      outcome,
      output: hash(text),
      ...(numeric && outcome === 'changed' && { numeric: text }),
    }
    return { text, final: { view: observed, states }, proof }
  }

  // On reconnect replay the decisions from evidence only. Neither a report
  // nor a model may add a control or cause exploration at server start.
  const saved =
    expected &&
    z
      .object({
        effects: z.object({ trials: z.array(evidence).max(40) }),
      })
      .safeParse(expected)
  if (expected) check(saved?.success, 'EFFECT_PROOF')
  // The initial value is private. During offline review take the three
  // inputs in first-observed order. A live binding always regenerates them.
  const samples = b
    ? effectSamples(source)
    : [...new Set(saved?.data?.effects.trials.map((t) => t.input))]
  check(samples.length === 3, 'EFFECT_PROOF')
  const trials: Trial[] = []
  async function probe(path: number[], input: string) {
    const trial = saved
      ? saved.data?.effects.trials[trials.length]
      : (await run(path, input, true)).proof
    check(
      trial &&
        same(trial.path, pathNames(path)) &&
        trial.input === input &&
        trial.states.length === path.length + (trial.outcome === 'disabled' ? 0 : 1) &&
        trial.states[0] === initial &&
        (numeric && trial.outcome === 'changed'
          ? trial.numeric !== undefined &&
            trial.numeric.trim() !== '' &&
            hash(trial.numeric) === trial.output &&
            Number(trial.numeric) !== Number(input) &&
            Number(trial.numeric) >= source.min! &&
            Number(trial.numeric) <= source.max!
          : trial.numeric === undefined) &&
        (trial.outcome !== 'changed' ||
          (trial.output !== hash(input) && trial.states.at(-1) !== trial.states.at(-2))) &&
        (trial.outcome !== 'selection' ||
          (source.kind === 'multiline' && path.length === 2 && trial.output === hash(input))),
      'EFFECT_PROOF',
    )
    trials.push(trial)
    return trial
  }

  // Only a demonstrated full selection is allowed as an intermediate
  // command. Never enumerate arbitrary sequences of button presses.
  const first = new Map<number, Trial>()
  let selection: number | undefined
  for (const cmd of commands) {
    const path = [field, cmd]
    const trial = await probe(path, samples[0]!)
    first.set(cmd, trial)
    if (trial.outcome !== 'selection') continue
    check(selection === undefined, 'EFFECT_AMBIGUOUS')
    for (const sample of samples.slice(1))
      check((await probe(path, sample)).outcome === 'selection', 'EFFECT_SELECTION')
    selection = cmd
  }

  function directionOf(trial: Trial) {
    if (trial.numeric === undefined) return
    return Number(trial.numeric) > Number(trial.input)
      ? ('increase' as const)
      : ('decrease' as const)
  }
  const operations = []
  const tasks: CheckedOperation<string>[] = []
  for (const cmd of commands) {
    if (cmd === selection) continue
    const path = selection === undefined ? [field, cmd] : [field, selection, cmd]
    const verified: Trial[] = []
    for (const [i, sample] of samples.entries()) {
      const a = i === 0 && selection === undefined ? first.get(cmd)! : await probe(path, sample)
      if (
        a.outcome !== 'changed' ||
        verified.some((t) =>
          numeric ? Number(t.numeric) === Number(a.numeric) : t.output === a.output,
        )
      )
        break
      const repeat = await probe(path, sample)
      check(same(a, repeat), 'TASK_REPEAT')
      verified.push(a)
    }
    if (verified.length !== samples.length) continue
    const sign = directionOf(verified[0]!)
    const direction = sign && verified.every((t) => directionOf(t) === sign) ? sign : undefined
    const proof = {
      ...(direction && { direction }),
      name: effectName(actions[cmd]!),
      channel,
      plan: {
        steps: [
          { kind: 'value', tool: channel, input: 'value' },
          ...path.slice(1).map((i) => ({ kind: 'fixed', tool: actions[i]! })),
        ],
        digits: {},
      },
      verification: { repeat: true, challenges: verified.map((t) => t.output) },
    }
    operations.push(proof)
    const labels = path.map((i) => caption(controls[i]!))
    let challenge = !!expected
    const captionList = JSON.stringify(labels)
    check(captionList.length <= 1600, 'EFFECT_SCOPE')
    tasks.push({
      label: controls[cmd]!.label,
      direction,
      description:
        (direction ? 'Observed to ' + direction + ' the number on every sample. ' : '') +
        'Set the first field to value and perform the following approved controls in order: ' +
        captionList +
        '. Returns the observed field text. Checks repeatability only. Requires a changed, nonempty result.',
      proof,
      inputSchema,
      prepare,
      async execute(input) {
        if (challenge) {
          const held = verified.at(-1)!
          check(same((await run(path, held.input)).proof, held), 'TASK_CHALLENGE')
          challenge = false
        }
        const one = await run(path, input)
        check(
          one.proof.outcome === 'changed' && taskOutput.safeParse(one.text).success,
          'TASK_OUTPUT',
        )
        check(!direction || directionOf(one.proof) === direction, 'TASK_RESULT')
        const known = verified.find((t) => t.input === input)
        check(!known || same(known, one.proof), 'TASK_RESULT')
        const two = await run(path, input)
        check(same(one.proof, two.proof) && one.text === two.text, 'TASK_REPEAT')
        return { text: two.text, final: two.final, verification: 'repeat' }
      },
    })
  }
  check(tasks.length > 0, 'EFFECT_UNVERIFIED')
  const effects = { trials, operations }
  if (expected) check(same(expected.effects, effects), 'EFFECT_PROOF')
  else check(b && stamp(await b.next()) === initial, 'TASK_RESET')
  return { tasks: tasks.map(sessionTask), identity: { effects } }
}

export async function learnDesktopEffects(b: TaskBinding, expected?: Record<string, unknown>) {
  const { tasks, identity } = await calibrateEffects(b, expected)
  return taskSession(b, tasks, identity, !!expected)
}
