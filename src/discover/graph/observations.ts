import { port, sourceId } from './flow.js'
import type { Candidate, Node } from './search.js'
import type { GraphRequest } from './request.js'

type Observations = NonNullable<GraphRequest['q']['observations']>

// Only signals that really reach a downstream argument count. An unrelated
// matching cell, a task input or a final answer is not a witnessed handoff.
function handoffs(nodes: Node[]) {
  const refs = new Set(nodes.flatMap((n) => Object.values(n.args)))
  return nodes.flatMap((node) =>
    [...node.signals].flatMap(([ref, values]) =>
      refs.has(ref) ? [{ source: sourceId(node.op), ref, values }] : [],
    ),
  )
}

// Bipartite matching keeps differently named observations on distinct
// wires, even when both share a prefix. Avoid factorial search over aliases.
export function matchObservations(nodes: Node[], observations: Observations) {
  return matches(handoffs(nodes), observations)
}
function matches(
  wires: ReturnType<typeof handoffs>,
  observations: Observations,
  forced?: { index: number; ref: string },
) {
  if (wires.length < observations.length) return false
  const options = observations.map(({ source, values }, index) =>
    wires.filter(
      (w) =>
        (forced?.index !== index || forced.ref === w.ref) &&
        (!source || source === w.source) &&
        values.every((v, i) => v === null || w.values[i] === v),
    ),
  )
  const owners = new Map<string, number>()
  function assign(index: number, seen: Set<string>): boolean {
    for (const w of options[index]!) {
      if (seen.has(w.ref)) continue
      seen.add(w.ref)
      const prior = owners.get(w.ref)
      if (prior !== undefined && !assign(prior, seen)) continue
      owners.set(w.ref, index)
      return true
    }
    return false
  }
  return observations.every((_, i) => assign(i, new Set()))
}

// A matching is evidence of consistency. Do not pretend a particular
// column is uniquely identified when multiple assignments are still possible.
export function observationReport(nodes: Node[], observations: Observations) {
  const wires = handoffs(nodes)
  return observations.map(({ name, values, source }, index) => {
    const compatible = wires.filter(
      (w) =>
        (!source || source === w.source) &&
        values.every((v, i) => v === null || w.values[i] === v) &&
        matches(wires, observations, { index, ref: w.ref }),
    )
    return {
      name,
      rows: values.flatMap((v, i) => (v === null ? [] : [i + 1])),
      compatible: compatible.map((w) => {
        const p = port(nodes, w.ref)
        const n = nodes.findIndex((n) => n.signals.has(w.ref))
        return { step: n + 1, source: w.source, field: p.field }
      }),
    }
  })
}

type Question = { source: number; rows: number[]; groups: number; largest: number }
export function observationQuestion(candidates: Candidate[], count: number) {
  if (candidates.length < 2) return null
  const views = candidates.map((c) => handoffs(c.nodes))
  const shared = new Set(views[0]!.map((w) => w.source))
  let best: Question | null = null
  for (const source of shared) {
    const pools = views.map((view) => view.filter((w) => w.source === source))
    if (pools.some((p) => !p.length)) continue
    for (let a = 0; a < count; a++)
      for (let b = a + 1; b < count; b++) {
        const groups = new Map<string, number>()
        let complete = true
        for (const pool of pools) {
          const keys = new Set(
            pool.flatMap((w) => {
              const left = w.values[a],
                right = w.values[b]
              return left === right ? [] : [JSON.stringify([left, right])]
            }),
          )
          if (!keys.size) {
            complete = false
            break
          }
          for (const k of keys) groups.set(k, (groups.get(k) ?? 0) + 1)
        }
        if (!complete) continue
        const largest = Math.max(...groups.values())
        if (largest >= candidates.length || (best && best.largest <= largest)) continue
        best = { source, rows: [a + 1, b + 1], groups: groups.size, largest }
        if (largest === 1) return best
      }
  }
  return best
}
