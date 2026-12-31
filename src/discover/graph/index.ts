import { isDeepStrictEqual as same } from 'node:util'
import type { DiscoveryPolicy } from '../request.js'
import { withPool } from '../sources.js'
import { counters } from '../route.js'
import { parseGraph, type GraphRequest, type Row } from './request.js'
import { matchObservations, observationQuestion, observationReport } from './observations.js'
import { openFlow } from './flow.js'
import { operations } from './operations.js'
import { searchGraph, executeGraph, type Candidate } from './search.js'
import type { Capability } from '../../capability.js'
import {
  checkIdentities,
  buildProject,
  describeGraph,
  verifyGraph,
  compareSignals,
} from './project.js'
import type { inferBundle } from '../../generate/index.js'

function probesFor(r: GraphRequest, suggest: boolean) {
  const items = [...r.q.probes]
  const used = new Set(r.seen)
  if (suggest) {
    // Recombine already demonstrated inputs instead of guessing output
    // values. Neither held-out tuple nor any hidden source cell is suggested.
    outer: for (const a of r.training)
      for (const b of r.training)
        for (const k of r.inputs) {
          if (items.length >= 32) break outer
          const input = { ...a.input, [k]: b.input[k]! }
          const id = r.identity(input)
          if (used.has(id)) continue
          items.push(input)
          used.add(id)
        }
  }
  return items
}
async function distinguish(candidates: Candidate[], request: GraphRequest, allow: boolean) {
  let recommendation: { input?: Row; probe?: number; groups: number; largest: number } | null = null
  let checked = 0
  for (const [i, tuple] of probesFor(request, allow).entries()) {
    const counts = new Map<string, number>()
    let valid = true
    for (const graph of candidates) {
      const result = await executeGraph(graph, tuple)
      if (!result) {
        valid = false
        break
      }
      const key = JSON.stringify(request.outputs.map((k) => result.output[k]))
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    if (!valid) continue
    checked++
    const largest = Math.max(...counts.values())
    if (
      counts.size > 1 &&
      (!recommendation ||
        recommendation.largest > largest ||
        (recommendation.largest === largest && recommendation.groups < counts.size))
    ) {
      recommendation = {
        ...(i < request.q.probes.length ? { probe: i + 1 } : { input: tuple }),
        groups: counts.size,
        largest,
      }
    }
    if (largest === 1) break
  }
  return { checked, recommendation }
}

export async function discoverGraph(raw: unknown, directory: string, policy: DiscoveryPolicy) {
  const request = parseGraph(raw)
  const { q, training } = request
  const observed = q.observations ?? []
  const flow =
    policy.flowPolicy === undefined ? undefined : await openFlow(policy.flowPolicy, request)
  const stats = { ...counters(), bindings: 0, memoHits: 0, mergedOrders: 0 }
  return withPool(
    q,
    directory,
    policy,
    stats,
    async (edges, tools) => {
      const ops = operations(edges, tools)
      stats.edges = ops.length
      const candidates = await searchGraph(
        ops,
        training,
        {
          maxSteps: q.maxSteps,
          maxUsesPerTool: q.maxUsesPerTool,
          flow,
          matches: observed.length ? (nodes) => matchObservations(nodes, observed) : undefined,
        },
        stats,
      )
      const selectionCalls = stats.calls
      if (candidates.length > 1) {
        const suggestion = await distinguish(candidates, request, !!policy.suggestKeys)
        return {
          status: 'ambiguous' as const,
          name: q.name,
          topology: 'graph',
          candidates: candidates.map(describeGraph),
          observationQuestion: observationQuestion(candidates, training.length),
          ...suggestion,
          ...(flow ? { flow: flow.evidence() } : {}),
          selectionCalls,
          stats,
        }
      }
      const candidate = candidates[0]!
      const validation = await executeGraph(candidate, request.check.input)
      if (!validation || !same(validation.output, request.check.output))
        throw new Error('DISCOVER_HOLDOUT_FAILED')
      const { project, graph } = buildProject(
        request,
        candidate,
        validation.signals,
        !!flow || observed.length > 0,
      )
      return {
        status: 'selected' as const,
        project,
        identities: (tools: Capability[]) => checkIdentities(candidate, graph, tools),
        signals: compareSignals(candidate, graph, validation.signals),
        check: (inference: Awaited<ReturnType<typeof inferBundle>>) =>
          verifyGraph(candidate, graph, inference),
        evidence: {
          topology: 'graph' as const,
          ...stats,
          ...(observed.length
            ? { observations: observationReport(candidate.nodes, observed) }
            : {}),
          ...(flow ? { flow: flow.evidence() } : {}),
          selectionCalls,
          training: training.length,
          sourceHoldout: 1,
          taskHoldout: 1,
          graph,
        },
      }
    },
    flow?.checkScope,
  )
}
