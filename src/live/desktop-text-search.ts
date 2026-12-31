import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { ensureDesktop as check } from './desktop-host.js'

// These are postconditions, never alternate implementations. Only strings
// read from the application can be published as results.
export const checks = {
  uppercase: (s: string) => s.toUpperCase(),
  lowercase: (s: string) => s.toLowerCase(),
  toggle_case: (s: string) => (s === s.toLowerCase() ? s.toUpperCase() : s.toLowerCase()),
  invert_case: (s: string) =>
    Array.from(s, (c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(''),
  strip_trailing_spaces: (s: string) => s.replace(/[ \t]+(?=\n|$)/g, ''),
  duplicate_first_line: (s: string) => s.split('\n', 1)[0] + '\n' + s,
  duplicate_last_line: (s: string) => s + '\n' + s.slice(s.lastIndexOf('\n') + 1),
  indent_first_line: (s: string) => '\t' + s,
  indent_last_line: (s: string) => {
    const i = s.lastIndexOf('\n') + 1
    return s.slice(0, i) + '\t' + s.slice(i)
  },
  move_first_line_down: (s: string) => {
    const lines = s.split('\n')
    if (lines.length > 1) lines.splice(0, 2, lines[1]!, lines[0]!)
    return lines.join('\n')
  },
  move_last_line_up: (s: string) => {
    const lines = s.split('\n')
    if (lines.length > 1) lines.splice(-2, 2, lines.at(-1)!, lines.at(-2)!)
    return lines.join('\n')
  },
}
type Operation = keyof typeof checks
const operations = Object.keys(checks) as Operation[]
const samples = ['zEbRa 47  \n  aLPHa\t树   ', 'East 号  \n sUn 8 \nGReen 码  ']
const caseChallenges = ['blue 26\nplum café', 'MOSS 17\nLAKE NORD']
const evidence = z.strictObject({
  sample: z.string(),
  observed: z.string().max(4096),
  states: z
    .array(z.string().regex(/^[a-f0-9]{64}$/))
    .min(2)
    .max(4),
  disabled: z.literal(true).optional(),
  selected: z.literal(true).optional(),
})
export type Evidence = z.infer<typeof evidence>
type Attempt = { tools: string[]; outcome: string; trials: Evidence[] }
export type Route = { operation: Operation; path: number[] }
export const textResource = 'live://session/export/txt'

// Some editors format the word under the caret when no range is selected.
// Require two isolated observations changing exactly one word and no other
// character before exploring the same command with a full selection.
function wordCase(t: Evidence) {
  if (t.observed === t.sample || t.disabled) return false
  for (const m of t.sample.matchAll(/\p{L}+/gu)) {
    const word = m[0]
    for (const transform of [checks.uppercase, checks.lowercase, checks.invert_case]) {
      if (
        t.observed ===
        t.sample.slice(0, m.index) + transform(word) + t.sample.slice(m.index! + word.length)
      )
        return true
    }
  }
  return false
}
const legacyOperations = new Set([
  'uppercase',
  'lowercase',
  'invert_case',
  'strip_trailing_spaces',
  'duplicate_last_line',
])
function classify(trials: Evidence[], legacy = false) {
  const first = trials[0]!
  if (first.disabled) return 'disabled'
  if (first.observed === first.sample) {
    if (!first.selected) return 'unchanged'
    return trials.every((t) => t.selected && t.sample === t.observed) ? 'selection' : 'inconsistent'
  }
  const matches = operations.filter(
    (op) =>
      (!legacy || legacyOperations.has(op)) &&
      trials.every((t) => !t.disabled && checks[op](t.sample) === t.observed),
  )
  if (matches.length === 1) return matches[0]!
  if (matches.length) return 'ambiguous'
  return trials.every(wordCase) ? 'word_case' : 'unverified'
}
function hasCaseEffect(t: Evidence) {
  return (
    t.observed !== t.sample &&
    [checks.lowercase, checks.uppercase, checks.invert_case].some((f) => f(t.sample) === t.observed)
  )
}

// Rebuild the same search on reconnect, consuming data only. An untrusted
// report cannot insert a menu, reorder a path or turn a failed trial into a tool.
export async function findTextRoutes(
  actions: string[],
  field: number,
  discover: boolean,
  initial: string,
  probe: (path: number[], value: string) => Promise<Evidence>,
  expected?: Record<string, unknown>,
  mode: 'search' | 'retained' | 'legacy' = 'search',
) {
  // Rebuild older proofs for comparison only. New runs always challenge case
  // transformations and never explore additional routes during maintenance.
  const legacy = mode === 'legacy'
  if (legacy) check(expected && !discover, 'TEXT_PROOF')
  const attempts: Attempt[] = []
  const routes: Route[] = []
  const stored =
    expected &&
    (discover
      ? z
          .object({
            attempts: z
              .array(z.object({ tools: z.array(z.string()).min(2).max(3), trials: z.unknown() }))
              .max(11),
          })
          .safeParse(expected.discovery)
      : undefined)
  if (expected && discover) check(stored?.success, 'TEXT_PROOF')
  async function tryPath(path: number[]) {
    const trials: Evidence[] = []
    const saved =
      expected && (discover ? stored?.data?.attempts[attempts.length]?.trials : expected.trials)
    const recorded = expected ? z.array(evidence).min(1).max(4).safeParse(saved) : undefined
    if (expected) check(recorded?.success, 'TEXT_PROOF')
    const inputs = [...samples]
    for (const sample of inputs) {
      const t = recorded ? recorded.data?.[trials.length] : await probe(path, sample)
      check(
        t &&
          t.sample === sample &&
          t.states[0] === initial &&
          t.states.length === path.length + (t.disabled ? 0 : 1) &&
          (!t.disabled || (discover && t.observed === sample && !t.selected)),
        'TEXT_PROOF',
      )
      // A fixed point may legitimately leave the final state unchanged. All
      // setup states must remain distinct, and a changed result needs its own state.
      const selectionStep = path.length === 2 && t.selected
      const states =
        !t.disabled && !selectionStep && (t.observed === sample || t.observed === '')
          ? t.states.slice(0, -1)
          : t.states
      check(new Set(states).size === states.length, 'TEXT_PROOF')
      trials.push(t)
      // Mixed case alone cannot distinguish a toggle from lowercase. Challenge
      // the inferred behavior on both fixed points before publishing any case tool.
      if (!legacy && trials.length === 1 && hasCaseEffect(t)) inputs.push(...caseChallenges)
      if (
        discover &&
        ['disabled', 'unchanged', 'unverified', 'inconsistent'].includes(classify(trials))
      )
        break
    }
    let outcome: string = classify(trials, legacy)
    const operation = operations.find((op) => outcome === op)
    if (operation) {
      if (routes.some((r) => r.operation === operation)) outcome = 'duplicate'
      else routes.push({ operation, path })
    }
    attempts.push({ tools: path.map((i) => actions[i]!), outcome, trials })
    return outcome
  }
  if (mode === 'retained') {
    // A reviewed service carries only independently retested paths. It must
    // replay their evidence without running discovery or accepting extra tools.
    const paths = stored?.data?.attempts
    check(discover && paths && paths.length <= 6, 'TEXT_PROOF')
    const covered = new Set<string>()
    for (const { tools } of paths) {
      const path = tools.map((name) => actions.indexOf(name))
      check(
        path[0] === field && path.every((i) => i >= 0) && new Set(path).size === path.length,
        'TEXT_PROOF',
      )
      tools.forEach((name) => covered.add(name))
      await tryPath(path)
    }
    check(covered.size === actions.length && routes.length === paths.length, 'TEXT_PROOF')
  } else if (!discover) {
    await tryPath(actions.map((_, i) => i))
  } else {
    const helpers: number[] = [],
      suspended: number[] = []
    // The deterministic traversal is independent of the order of approval.
    const menus = actions
      .map((_, i) => i)
      .filter((i) => i !== field)
      .sort((a, b) => (actions[a]! < actions[b]! ? -1 : 1))
    for (const i of menus) {
      const effect = await tryPath([field, i])
      if (effect === 'selection') helpers.push(i)
      if (effect === 'disabled' || effect === 'unchanged' || effect === 'word_case')
        suspended.push(i)
    }
    // Only a uniquely verified full selection can be an intermediate step.
    // Never chain arbitrary mutations, even when both happened to be approved.
    if (helpers.length === 1) for (const i of suspended) await tryPath([field, helpers[0]!, i])
  }
  check(routes.length, 'TEXT_UNVERIFIED')
  const operationsInfo = routes.map(({ operation, path }) => ({
    name: 'desktop_' + operation,
    plan: path.map((i, p) =>
      p ? { tool: actions[i]! } : { tool: actions[i]!, argument: 'value' },
    ),
    resource: textResource,
  }))
  const identity = discover
    ? { discovery: { attempts }, textOperations: operationsInfo }
    : { trials: attempts[0]!.trials, textOperation: operationsInfo[0]! }
  if (expected)
    for (const [key, value] of Object.entries(identity))
      check(same(value, expected[key]), 'TEXT_PROOF')
  return { identity, routes }
}
