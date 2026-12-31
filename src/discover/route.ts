import type { Edge, Sample } from './request.js'

// A state is a path plus its observed vector on the training inputs. Never
// merge paths by vector equality: they can disagree on a new input.
type State = { path: Edge[]; vectors: string[][] }
export const counters = () => ({ edges: 0, proposals: 0, calls: 0, cacheHits: 0, depth: 0 })
export type Counters = ReturnType<typeof counters>
const fail = (): never => {
  throw new Error('DISCOVER_SEARCH_LIMIT')
}

async function follow(e: Edge, values: string[]) {
  const result: string[] = []
  for (const value of values) {
    const next = await e.read(value)
    if (next === undefined) return
    result.push(next)
  }
  return result
}
export async function searchRoutes(
  edges: Edge[],
  training: Sample[],
  maxSteps: number,
  depth: number | undefined,
  stats: Counters,
) {
  let level: State[] = [{ path: [], vectors: [training.map((s) => s.input)] }]
  stats.edges = edges.length
  if (edges.length > 32768) fail()
  for (let step = 1; step <= (depth ?? maxSteps); step++) {
    stats.depth = step
    const next: State[] = [],
      found: State[] = []
    for (const state of level) {
      const values = state.vectors.at(-1)!
      const distinct = new Set(values.map((s) => s.normalize('NFC'))).size === values.length
      for (const e of edges) {
        if (++stats.proposals > 200000) fail()
        if (state.path.some((p) => p.group === e.group)) continue
        if (e.source.kind !== 'catalog' && !distinct) continue
        const outputs = await follow(e, values)
        if (!outputs || new Set(outputs).size < 2) continue
        if (
          depth &&
          step < depth &&
          training.some((row, i) => row.via && row.via[step - 1] !== outputs[i])
        )
          continue
        const row = { path: [...state.path, e], vectors: [...state.vectors, outputs] }
        if ((!depth || step === depth) && training.every((s, i) => s.output === outputs[i])) {
          found.push(row)
          if (found.length > 64) fail()
        } else if (!found.length && step < (depth ?? maxSteps)) {
          if (next.length >= 4096) fail()
          next.push(row)
        }
      }
    }
    if (found.length) return found
    level = next
    if (!level.length) break
  }
  throw new Error('DISCOVER_NO_MATCH')
}
export async function trace(path: Edge[], input: string) {
  const values = [input]
  for (const edge of path) {
    const out = await edge.read(values.at(-1)!)
    if (out === undefined) return
    values.push(out)
  }
  return values
}

export const describe = (edge: Edge) => ({
  source: edge.id,
  kind: edge.source.kind,
  ...(edge.source.kind === 'catalog'
    ? { name: edge.source.name, fingerprint: edge.fingerprint }
    : {}),
  ...(edge.source.kind === 'dataset' ? { snapshot: edge.source.snapshot } : {}),
  ...edge.position,
})
// Probe results remain local. A missing result cannot be evidence against a
// candidate. Prefer a split with the smallest possible worst-case group.
export async function distinguish(
  routes: State[],
  probes: string[],
  exclude: Set<string>,
  suggestKeys: boolean,
) {
  const candidates = [...probes]
  const used = new Set([...probes.map((k) => k.normalize('NFC')), ...exclude])
  if (suggestKeys) {
    const root = routes.find((r) => r.path[0]!.keys)?.path[0]
    for (const k of root?.keys?.() ?? []) {
      if (candidates.length >= 32) break
      if (!k || k.length > 256 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(k) || used.has(k.normalize('NFC')))
        continue
      used.add(k.normalize('NFC'))
      candidates.push(k)
    }
  }
  let best: { probe?: number; input?: string; groups: number; largest: number } | null = null
  let checked = 0
  for (const [index, input] of candidates.entries()) {
    const counts = new Map<string, number>()
    for (const { path } of routes) {
      const result = (await trace(path, input))?.at(-1)
      if (result === undefined) break
      counts.set(result, (counts.get(result) ?? 0) + 1)
    }
    const sizes = [...counts.values()]
    if (sizes.reduce((a, b) => a + b, 0) !== routes.length) continue
    checked++
    const largest = Math.max(...sizes)
    if (
      counts.size > 1 &&
      (!best || largest < best.largest || (largest === best.largest && counts.size > best.groups))
    )
      best = {
        ...(index < probes.length ? { probe: index + 1 } : { input }),
        groups: counts.size,
        largest,
      }
    if (largest === 1) break
  }
  return { checked, recommendation: best }
}
