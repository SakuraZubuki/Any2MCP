import { digitForLabel } from './desktop-keypad.js'

export type Action = { tool: string; value?: string }
export type Trace = { input: Record<string, string>; steps: Action[]; output: string }
type Control = { name: string; kind: string; label: string }
type Step =
  | { kind: 'fixed'; tool: string }
  | { kind: 'value'; tool: string; input: string }
  | { kind: 'keys'; input: string }
export type Plan = { steps: Step[]; digits: Record<string, string> }

const maxSteps = 24
function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error('DESKTOP_TRACE_' + code)
}

function checkInput(input: Trace['input'], fields: string[]) {
  check(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).length === fields.length &&
      fields.every((key) => Object.hasOwn(input, key) && typeof input[key] === 'string'),
    'INPUT',
  )
}

export function expandTrace(plan: Plan, input: Trace['input']): Action[] {
  check(plan.steps.length > 0 && plan.steps.length <= maxSteps, 'LIMIT')
  const fields = new Set(plan.steps.flatMap((s) => (s.kind === 'fixed' ? [] : [s.input])))
  checkInput(input, [...fields])
  const actions: Action[] = []
  for (const step of plan.steps) {
    if (step.kind === 'fixed') actions.push({ tool: step.tool })
    else if (step.kind === 'value') actions.push({ tool: step.tool, value: input[step.input]! })
    else {
      check(step.kind === 'keys', 'INPUT')
      const value = input[step.input]!
      check(value.length <= maxSteps - actions.length, 'LIMIT')
      check(/^[0-9]+$/.test(value), 'DIGIT')
      for (const digit of value) {
        check(Object.hasOwn(plan.digits, digit) && plan.digits[digit], 'DIGIT')
        actions.push({ tool: plan.digits[digit]! })
      }
    }
    check(actions.length <= maxSteps, 'LIMIT')
  }
  return actions
}

export function inferTrace(training: Trace[], controls: Control[]): Plan {
  check(Array.isArray(training) && training.length >= 2 && training.length <= 7, 'LIMIT')
  const fields = Object.keys(training[0]?.input ?? {}).sort()
  check(fields.length >= 1 && fields.length <= 3, 'LIMIT')
  const approved = new Map(controls.map((c) => [c.name, c]))
  check(approved.size === controls.length && !approved.has(''), 'SCOPE')
  const labels = controls.filter((c) => c.kind === 'press').map((c) => digitForLabel(c.label))
  for (const row of training) {
    check(row && Array.isArray(row.steps), 'INPUT')
    const { input, steps } = row
    checkInput(input, fields)
    check(steps.length > 0 && steps.length <= maxSteps, 'LIMIT')
    for (const action of steps) {
      const control = approved.get(action?.tool)
      check(control && Object.keys(action).every((k) => k === 'tool' || k === 'value'), 'SCOPE')
      if (control.kind === 'press' || control.kind === 'menu')
        check(!Object.hasOwn(action, 'value'), 'SCOPE')
      else
        check(
          ['text', 'multiline', 'range'].includes(control.kind) && typeof action.value === 'string',
          'SCOPE',
        )
    }
  }
  const inputs = fields.map((key) => {
    const values = training.map((row) => row.input[key]!)
    check(new Set(values).size > 1, 'VARY')
    const numeric = values.every((v) => v.length <= maxSteps && /^[0-9]+$/.test(v))
    return { key, values, numeric }
  })

  // Each cursor points to the next unconsumed action in one demonstration.
  // A shared prefix might be a fixed key or the start of a longer input. Try
  // both, requiring every row to match and every field to be used at least once.
  const dead = new Set<string>()
  const answers: Plan[] = []
  let unused = false
  let conflict = false
  function search(at: number[], used: number, { steps, digits }: Plan) {
    const state = JSON.stringify([at, used, digits])
    if (dead.has(state)) return
    check(dead.size < 32768, 'LIMIT')
    const current = training.map((row, i) => row.steps[at[i]!])
    if (current.every((s) => !s)) {
      if (used === (1 << fields.length) - 1) {
        check(!answers.length, 'AMBIGUOUS')
        answers.push({ steps, digits })
        return
      }
      unused = true
    }
    if (current.some((s) => !s)) {
      dead.add(state)
      return
    }
    const previous = answers.length
    const first = current[0]!
    const same = current.every((s) => s!.tool === first.tool)
    const next = at.map((index) => index + 1)
    if (same && first.value === undefined)
      search(next, used, { steps: [...steps, { kind: 'fixed', tool: first.tool }], digits })
    for (const [index, { key, values, numeric }] of inputs.entries()) {
      const mask = used | (1 << index)
      if (same && current.every((s, i) => s!.value === values[i])) {
        search(next, mask, {
          steps: [...steps, { kind: 'value', tool: first.tool, input: key }],
          digits,
        })
      }
      if (!numeric || first.value !== undefined) continue
      // Only presses that actually encode a parameter can widen the alphabet.
      // Fixed presses, menus and unused controls do not teach a new digit.
      const keys = { ...digits }
      const matches = values.every((value, i) => {
        for (let j = 0; j < value.length; j++) {
          const digit = value[j]!
          const action = training[i]!.steps[at[i]! + j]
          const c = action && approved.get(action.tool)
          if (c?.kind !== 'press' || digitForLabel(c.label) !== digit) return false
          if (labels.indexOf(digit) !== labels.lastIndexOf(digit)) {
            conflict = true
            return false
          }
          keys[digit] = c.name
        }
        return true
      })
      if (matches)
        search(
          at.map((pos, i) => pos + values[i]!.length),
          mask,
          {
            steps: [...steps, { kind: 'keys', input: key }],
            digits: keys,
          },
        )
    }
    // Cache failures only. Reaching a successful suffix by a second route
    // proves ambiguity, even if the remaining actions are identical.
    if (answers.length === previous) dead.add(state)
  }
  search(
    training.map(() => 0),
    0,
    { steps: [], digits: {} },
  )
  check(answers.length, unused ? 'UNUSED_INPUT' : conflict ? 'AMBIGUOUS' : 'UNMATCHED')
  return answers[0]!
}
