import type { Row, Pairs } from './request.js'
import type { Operation } from './operations.js'
import type { FlowGate } from './flow.js'
import type { Counters } from '../route.js'

type Signals = Map<string, string[]>
export type Node = { id: string; op: Operation; args: Row; signals: Signals }
type State = { nodes: Node[]; signals: Signals }
export type Candidate = State & { outputs: Row }
export type Stats = Counters & { bindings: number; memoHits: number; mergedOrders: number }
type SearchOptions = {
  maxSteps: number
  maxUsesPerTool: number
  flow?: FlowGate
  matches?: (nodes: Node[]) => boolean
}
const fail = (): never => {
  throw new Error('DISCOVER_SEARCH_LIMIT')
}

// Generate assignments lazily. Parameter order and wire identity matter even
// when observed values coincide. No permutations of sample values are used.
function* product(names: string[], choices: string[][], i = 0, args: Row = {}): Generator<Row> {
  if (i === 0 && choices.some((c) => !c.length)) return
  if (i === names.length) {
    yield { ...args }
    return
  }
  for (const ref of choices[i]!) {
    args[names[i]!] = ref
    yield* product(names, choices, i + 1, args)
  }
}
function rows(args: Row, signals: Signals, n: number) {
  return Array.from({ length: n }, (_, i) =>
    Object.fromEntries(Object.entries(args).map(([field, ref]) => [field, signals.get(ref)![i]!])),
  )
}

export async function searchGraph(
  ops: Operation[],
  training: Pairs[],
  limits: SearchOptions,
  stats: Stats,
) {
  const inputKeys = Object.keys(training[0]!.input).sort()
  const outputs = Object.keys(training[0]!.output).sort()
  const input: Signals = new Map(
    inputKeys.map((k) => ['input.' + k, training.map((e) => e.input[k]!)]),
  )
  let level: State[] = [{ nodes: [], signals: input }]
  // Intern expressions by operation and bound arguments. Thus A followed
  // by independent B has the same node set as B followed by A.
  const memo = new Map<string, Node | null>()
  let stored = 0
  const limit = () => {
    if (++stats.proposals > 200000) fail()
  }
  async function expand(op: Operation, args: Row, signals: Signals) {
    const key = JSON.stringify([op.index, args])
    if (memo.has(key)) {
      stats.memoHits++
      return memo.get(key)
    }
    if (memo.size >= 32768) fail()
    memo.set(key, null)
    const calls = rows(args, signals, training.length)
    if (!calls.every((a) => op.accepts(a))) return null
    const uid = 'n' + memo.size
    const results: Row[] = []
    for (const a of calls) {
      const output = await op.read(a)
      if (!output) return null
      results.push(output)
    }
    const picked: Signals = new Map()
    for (const f of op.outputs) {
      const values = results.map((r) => r[f]!)
      if (new Set(values).size < 2) continue
      stored += values.reduce((total, s) => total + s.length + 1, 0)
      if (stored > 16 * 1024 * 1024) fail()
      picked.set(uid + '.' + f, values)
    }
    if (!picked.size) return null
    const node = { op, args, signals: picked, id: uid }
    memo.set(key, node)
    return node
  }
  for (let depth = 1; depth <= limits.maxSteps; depth++) {
    stats.depth = depth
    const found: Candidate[] = [],
      next: State[] = []
    const seen = new Set<string>()
    for (const state of level) {
      const available = [...state.signals.keys()]
      const priorArgs = new Set(state.nodes.flatMap((node) => Object.values(node.args)))
      for (const op of ops) {
        if (op.tool && state.nodes.filter((n) => n.op === op).length >= limits.maxUsesPerTool)
          continue
        for (const args of product(
          op.inputs,
          op.inputs.map((k) =>
            limits.flow
              ? available.filter((ref) => limits.flow!.permits(ref, state.nodes, op, k))
              : available,
          ),
        )) {
          limit()
          const consumed = new Set([...priorArgs, ...Object.values(args)])
          const covers = [...input.keys()].every((w) => consumed.has(w))
          const leaves = state.nodes.filter(
            (n) => ![...n.signals.keys()].some((w) => consumed.has(w)),
          )
          const canEnd = covers && leaves.length + 1 <= outputs.length
          if (!canEnd && (depth === limits.maxSteps || found.length)) continue
          const node = await expand(op, args, state.signals)
          if (!node || state.nodes.includes(node)) continue
          const nodes = [...state.nodes, node]
          const plan = nodes
            .map((n) => n.id)
            .sort()
            .join(',')
          if (seen.has(plan)) {
            stats.mergedOrders++
            continue
          }
          seen.add(plan)
          if (seen.size > 32768) fail()
          const signals = new Map([...state.signals, ...node.signals])
          if (canEnd && (!limits.matches || limits.matches(nodes))) {
            const picks = outputs.map((k) =>
              [...signals].flatMap(([ref, values]) =>
                !ref.startsWith('input.') &&
                training.every((e, i) => e.output[k] === values[i]) &&
                (!limits.flow || limits.flow.permits(ref, nodes, 'output.' + k))
                  ? [ref]
                  : [],
              ),
            )
            if (picks.every((p) => p.length)) {
              for (const bindings of product(outputs, picks)) {
                limit()
                if (
                  [...leaves, node].some(
                    (n) => !Object.values(bindings).some((ref) => n.signals.has(ref)),
                  )
                )
                  continue
                stats.bindings++
                found.push({ nodes, signals, outputs: bindings })
                if (found.length > 64) fail()
              }
            }
          }
          if (!found.length && depth < limits.maxSteps) {
            if (next.length >= 4096) fail()
            next.push({ nodes, signals })
          }
        }
      }
    }
    if (found.length) return found
    if (!next.length) break
    level = next
  }
  throw new Error('DISCOVER_NO_MATCH')
}

export async function executeGraph(graph: Candidate, input: Row) {
  const signals = new Map(Object.entries(input).map(([k, v]) => ['input.' + k, v]))
  for (const node of graph.nodes) {
    const args = Object.fromEntries(
      Object.entries(node.args).map(([k, ref]) => [k, signals.get(ref)!]),
    )
    if (!node.op.accepts(args)) return
    const result = await node.op.read(args)
    if (!result) return
    for (const [field, value] of Object.entries(result)) signals.set(node.id + '.' + field, value)
  }
  const output = Object.fromEntries(
    Object.entries(graph.outputs).map(([k, ref]) => [k, signals.get(ref)!]),
  )
  return { output, signals }
}
