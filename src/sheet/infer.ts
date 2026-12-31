import { z } from 'zod'
import { identifier } from '../primitives.js'
import { operand, result, letter, index, requireSheet } from './formula.js'
import { type Program, calculate } from './grid.js'
import { distinct, pairs } from './contract.js'

const schema = z
  .array(z.strictObject({ input: pairs(operand), output: pairs(result) }))
  .min(3)
  .max(8)
export type Example = z.infer<typeof schema>[number]
export type Route = { ins: number[]; outs: number[] }
const names = (args: Record<string, string>) => Object.keys(args).sort()
export function examples(raw: unknown) {
  const v = schema.safeParse(raw)
  requireSheet(v.success, 'EXAMPLES')
  const items = v.data
  const inputs = names(items[0]!.input),
    outputs = names(items[0]!.output)
  requireSheet(
    inputs.length && inputs.length <= 4 && outputs.length && outputs.length <= 3,
    'EXAMPLES',
  )
  requireSheet(
    items.every(
      (e) =>
        String(names(e.input)) === String(inputs) && String(names(e.output)) === String(outputs),
    ) && distinct(items.map((e) => JSON.stringify(inputs.map((k) => e.input[k])))),
    'EXAMPLES',
  )
  return { items, inputs, outputs }
}
function permutations(values: number[], length: number): number[][] {
  if (!length) return [[]]
  return values.flatMap((v) =>
    permutations(
      values.filter((n) => n !== v),
      length - 1,
    ).map((a) => [v, ...a]),
  )
}
export function leaves(p: Program, outs: number[]) {
  return [...new Set(outs.flatMap((o) => p.columns[o]!.leaves))].sort((a, b) => a - b)
}
export function project(p: Program, r: Route, names: string[], input: Record<string, string>) {
  return calculate(p, new Map(r.ins.map((i, j) => [i, input[names[j]!]!])), r.outs)
}
export function fitting(p: Program, lesson: ReturnType<typeof examples>, bindings: string[] = []) {
  const { inputs, outputs } = lesson
  const train = lesson.items.slice(0, -1)
  const bind = new Map<string, number>()
  for (const arg of bindings) {
    const [key, col] = arg.split('=')
    requireSheet(
      key &&
        identifier.safeParse(key).success &&
        col &&
        /^[A-P]$/.test(col) &&
        arg === key + '=' + col &&
        !bind.has(key) &&
        inputs.includes(key) !== outputs.includes(key) &&
        (inputs.includes(key) ? p.inputs : p.outputs).includes(index(col)),
      'BINDING',
    )
    bind.set(key, index(col))
  }
  requireSheet(distinct([...bind.values()]), 'BINDING')
  const allowed = (fields: string[], columns: number[]) =>
    fields.every((k, i) => !bind.has(k) || bind.get(k) === columns[i])
  const matches: Route[] = []
  let candidates = 0
  for (const outs of permutations(p.outputs, outputs.length)) {
    if (!allowed(outputs, outs)) continue
    const deps = leaves(p, outs)
    if (deps.length !== inputs.length || outs.some((o) => !p.columns[o]!.leaves.length)) continue
    for (const ins of permutations(deps, inputs.length)) {
      if (!allowed(inputs, ins)) continue
      candidates++
      const route = { ins, outs }
      const fits = train.every((e) => {
        try {
          const row = project(p, route, inputs, e.input)
          return outs.every((o, j) => row.values[o] === e.output[outputs[j]!])
        } catch (err) {
          if (err instanceof Error && ['SHEET_RANGE', 'SHEET_DIVIDE'].includes(err.message))
            return false
          throw err
        }
      })
      if (fits) matches.push(route)
    }
  }
  requireSheet(matches.length, 'NO_MATCH')
  return { matches, candidates }
}
export function infer(p: Program, lesson: ReturnType<typeof examples>, bindings: string[] = []) {
  const { inputs, outputs } = lesson
  const { matches, candidates } = fitting(p, lesson, bindings)
  if (matches.length > 1) {
    const differing = [...inputs, ...outputs].flatMap((name, i) => {
      const choices = [...new Set(matches.map((r) => letter([...r.ins, ...r.outs][i]!)))].sort()
      return choices.length > 1 ? [name + '=' + choices.join('/')] : []
    })
    throw new Error('SHEET_AMBIGUOUS ' + matches.length + ' ' + differing.join(' '))
  }
  return { route: matches[0]!, candidates }
}

// Adjacent whole numbers work well for thresholds and rounding boundaries.
// The held-out answer is never examined. Exclude every existing input,
// including the held-out input, from proposed questions.
export function challenge(p: Program, lesson: ReturnType<typeof examples>, matches: Route[]) {
  requireSheet(matches.length <= 48, 'QUESTION_LIMIT')
  const { inputs, items } = lesson
  const key = (v: Record<string, string>) => JSON.stringify(inputs.map((k) => v[k]))
  const seen = new Set(items.map((e) => key(e.input)))
  let tried = 0,
    valid = 0
  let winner:
    | { input: Record<string, string>; rows: ReturnType<typeof calculate>[]; counts: number[] }
    | undefined
  for (const { input } of items.slice(0, -1))
    for (const k of inputs)
      for (const offset of [1, -1]) {
        const n = String(Number(input[k]) + offset)
        const probe = { ...input, [k]: n }
        if (!operand.safeParse(n).success || seen.has(key(probe))) continue
        seen.add(key(probe))
        tried++
        try {
          const rows = matches.map((r) => project(p, r, inputs, probe))
          const groups = new Map<string, number>()
          matches.forEach(({ outs }, i) => {
            const token = JSON.stringify(outs.map((col) => rows[i]!.values[col]))
            groups.set(token, (groups.get(token) ?? 0) + 1)
          })
          valid++
          if (groups.size < 2) continue
          const counts = [...groups.values()].sort((a, b) => b - a)
          if (
            !winner ||
            counts[0]! < winner.counts[0]! ||
            (counts[0] === winner.counts[0] && counts.length > winner.counts.length)
          )
            winner = { input: probe, rows, counts }
        } catch (e) {
          if (!(e instanceof Error) || !['SHEET_RANGE', 'SHEET_DIVIDE'].includes(e.message)) throw e
        }
      }
  return { winner, tried, valid }
}
