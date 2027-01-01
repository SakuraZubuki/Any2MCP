import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { ensureDesktop as check } from './desktop-host.js'
import { digitForLabel } from './desktop-keypad.js'
import type { Relation } from './desktop-relation.js'
import type { Plan } from './desktop-trace.js'

type Control = { name: string; kind: string; label: string }
type Example = { input: Record<string, string>; output: string }
type Step = Plan['steps'][number]
const maxPlans = 36
const maxTrials = 60
const maxActions = 384

// A field is assigned once. Fix the order of assignments by parameter name,
// so independent fields do not create factorially many equivalent schedules.
function* assignments(inputs: string[], fields: Control[]): Generator<Step[]> {
  if (!inputs.length) {
    yield []
    return
  }
  for (const field of fields)
    for (const tail of assignments(
      inputs.slice(1),
      fields.filter((f) => f !== field),
    ))
      yield [{ kind: 'value', input: inputs[0]!, tool: field.name }, ...tail]
}

function* sequence(commands: Control[], length: number): Generator<Step[]> {
  if (!length) {
    yield []
    return
  }
  for (const c of commands)
    for (const tail of sequence(commands, length - 1))
      yield [{ kind: 'fixed', tool: c.name }, ...tail]
}

function operands(r: Relation): string[] {
  return 'arg' in r ? [r.arg] : [...operands(r.left), ...operands(r.right)]
}

// The relation fixes operand order. Only an explicitly reviewed proposal
// may constrain the last button. All other command positions are searched.
function* candidates(
  controls: Control[],
  rows: Example[],
  relation?: Relation,
  finish?: string,
): Generator<Plan> {
  const fields = controls.filter((c) => ['range', 'text', 'multiline'].includes(c.kind))
  const presses = controls.filter((c) => c.kind === 'press' || c.kind === 'menu')
  check(fields.length + presses.length === controls.length, 'TASK_SCOPE')
  const names = Object.keys(rows[0]!.input).sort()
  if (finish !== undefined)
    check(
      !fields.length &&
        relation &&
        presses.some((c) => c.name === finish && c.kind === 'press' && !digitForLabel(c.label)),
      'TASK_SCOPE',
    )
  if (fields.length) {
    check(fields.length >= names.length, 'TASK_FIELDS')
    for (let n = 0; n <= 2; n++)
      for (const values of assignments(names, fields))
        for (const commands of sequence(presses, n))
          yield { steps: [...values, ...commands], digits: {} }
    return
  }
  const keys = new Map<string, string>()
  const commands = presses.filter((c) => {
    const digit = c.kind === 'press' && digitForLabel(c.label)
    if (!digit) return c.name !== finish
    check(!keys.has(digit), 'TASK_DIGIT')
    keys.set(digit, c.name)
    return false
  })
  const order = relation ? operands(relation) : names
  const digits: Record<string, string> = {}
  check(order.length === 1 || relation, 'TASK_ORDER')
  for (const row of rows)
    for (const name of order) {
      const value = row.input[name]!
      check(/^[0-9]{1,6}$/.test(value), 'TASK_INPUT')
      for (const digit of value) {
        const tool = keys.get(digit)
        check(tool, 'TASK_DIGIT')
        digits[digit] = tool
      }
    }
  if (finish !== undefined) {
    for (const ops of sequence(commands, order.length - 1)) {
      const steps: Step[] = []
      for (const [i, input] of order.entries()) {
        steps.push({ kind: 'keys', input }, ops[i] ?? { kind: 'fixed', tool: finish })
      }
      yield { steps, digits }
    }
    return
  }
  // One separator between runs of digits, and optionally a final action.
  // Single-field tasks may use a second action (e.g. a unary transformation).
  for (let n = order.length - 1; n <= Math.max(2, order.length); n++) {
    for (const ops of sequence(commands, n)) {
      const steps: Step[] = []
      for (const [i, input] of order.entries()) {
        steps.push({ kind: 'keys', input })
        if (ops[i]) steps.push(ops[i]!)
      }
      steps.push(...ops.slice(order.length))
      yield { steps, digits }
    }
  }
}

// If a whole depth cannot fit, reject it before executing any of its plans.
// A later, deeper layer is irrelevant once the shortest match is unique.
function* layers(plans: Generator<Plan>) {
  let layer: Plan[] = []
  let count = 0
  for (const plan of plans) {
    if (layer.length && plan.steps.length !== layer[0]!.steps.length) {
      yield layer
      layer = []
    }
    check(++count <= maxPlans, 'TASK_LIMIT')
    layer.push(plan)
  }
  if (layer.length) yield layer
}

const observation = z.strictObject({
  states: z
    .array(z.string().regex(/^[a-f0-9]{64}$/))
    .min(1)
    .max(25),
  matches: z.array(z.string().min(1).max(80)).max(244),
  disabled: z.literal(true).optional(),
})
type Observation = z.infer<typeof observation>
type Attempt = { plan: Plan; trials: Observation[] }
type Test = { count: number; run: () => Promise<Observation> }

// Regenerate the entire shortlist and elimination decisions from the same
// examples on reconnect. Never dispatch a losing path in a client session.
export async function findTask(
  controls: Control[],
  rows: Example[],
  relation: Relation | undefined,
  initial: string,
  prepare: (plan: Plan) => Test[] | undefined,
  expected?: Record<string, unknown>,
  finish?: string,
) {
  const saved =
    expected &&
    z
      .object({
        search: z.object({
          attempts: z
            .array(z.object({ trials: z.array(observation).min(1).max(rows.length) }))
            .min(1)
            .max(maxPlans),
        }),
      })
      .safeParse(expected.task)
  if (expected) check(saved?.success, 'TASK_PROOF')
  const attempts: Attempt[] = []
  let winner: Attempt | undefined
  let trials = 0,
    actions = 0
  for (const level of layers(candidates(controls, rows, relation, finish))) {
    for (const plan of level) {
      const tests = prepare(plan)
      if (!tests) continue
      const attempt: Attempt = { plan, trials: [] }
      const index = attempts.push(attempt) - 1
      let matches: string[] = []
      for (const [i, test] of tests.entries()) {
        actions += test.count
        check(++trials <= maxTrials && actions <= maxActions, 'TASK_LIMIT')
        const proof = saved ? saved.data?.search.attempts[index]?.trials[i] : await test.run()
        check(
          proof &&
            proof.states[0] === initial &&
            (proof.disabled
              ? proof.states.length <= test.count && !proof.matches.length
              : proof.states.length === test.count + 1),
          'TASK_PROOF',
        )
        attempt.trials.push(proof)
        matches = i ? matches.filter((k) => proof.matches.includes(k)) : proof.matches
        if (!matches.length) break
      }
      if (!matches.length) continue
      check(!winner && matches.length === 1, 'TASK_AMBIGUOUS')
      winner = attempt
    }
    if (winner) break
  }
  check(winner, 'TASK_NO_MATCH')
  const search = { attempts, selected: attempts.indexOf(winner) }
  if (expected) check(same((expected.task as Record<string, unknown>).search, search), 'TASK_PROOF')
  return { search, winner }
}
