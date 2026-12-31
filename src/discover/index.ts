import type { Capability } from '../capability.js'
import { lstat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import { needsGraph } from './graph/request.js'
import { discoverGraph } from './graph/index.js'
import { readEvidence, type Project } from '../generate/project.js'
import { prepareSources } from '../generate/sources.js'
import { inferBundle } from '../generate/index.js'
import { deploy, save } from '../generate/deploy.js'
import { publish } from '../publish.js'
import { parseDiscovery, type DiscoveryPolicy } from './request.js'
import { counters, searchRoutes, trace, describe, distinguish } from './route.js'
import { withEdges } from './sources.js'
import { checkRoute, projectFor } from './project.js'

export async function discover(
  file: string,
  directory: string,
  target: string,
  policy: DiscoveryPolicy,
) {
  return discoverFrom(await readEvidence(file), directory, target, policy)
}
export async function discoverFrom(
  raw: unknown,
  directory: string,
  target: string,
  policy: DiscoveryPolicy,
) {
  const dest = resolve(target)
  const exists = await lstat(dest).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (exists) throw new Error('GENERATE_DESTINATION_EXISTS')
  if (needsGraph(raw) || policy.flowPolicy !== undefined) {
    const result = await discoverGraph(raw, directory, policy)
    if (result.status === 'ambiguous') return result
    return finish(
      directory,
      dest,
      policy,
      result.project,
      result.check,
      result.evidence,
      result.signals,
      result.identities,
    )
  }
  const lesson = parseDiscovery(raw)
  const { request, training, depth } = lesson
  const stats = counters()
  const found = await withEdges(request, directory, policy, stats, async (edges) => {
    const routes = await searchRoutes(edges, training, request.maxSteps, depth, stats)
    const selectionCalls = stats.calls
    if (routes.length > 1) {
      const excluded = new Set(request.examples.map((e) => e.input[lesson.input]!.normalize('NFC')))
      const suggestion = await distinguish(routes, request.probes, excluded, !!policy.suggestKeys)
      return {
        status: 'ambiguous' as const,
        name: request.name,
        candidates: routes.map((r) => r.path.map(describe)),
        ...suggestion,
        selectionCalls,
        stats,
      }
    }
    const { path, vectors } = routes[0]!
    // No check value enters search. A failed source check does not trigger
    // another pass over the candidates. Final input only goes to deploy.
    const validation = await trace(path, lesson.check.input)
    if (!validation || validation.at(-1) !== lesson.check.output)
      throw new Error('DISCOVER_HOLDOUT_FAILED')
    return { status: 'selected' as const, path, vectors, validation, selectionCalls }
  })
  if (found.status === 'ambiguous') return found
  const { path, vectors, validation, selectionCalls } = found
  const project = projectFor(lesson, path, vectors, validation)
  return finish(
    directory,
    dest,
    policy,
    project,
    (inference) => checkRoute(lesson, path, inference),
    {
      ...stats,
      selectionCalls,
      training: training.length,
      observedHandoffs: training.filter((t) => t.via).length,
      sourceHoldout: 1,
      taskHoldout: 1,
      path: path.map(describe),
    },
  )
}
async function finish<T extends object>(
  directory: string,
  dest: string,
  policy: DiscoveryPolicy,
  project: Project,
  check: (inference: Awaited<ReturnType<typeof inferBundle>>) => void,
  discovery: T,
  checkSignals?: Parameters<typeof inferBundle>[3],
  checkIdentities?: (tools: Capability[]) => void,
) {
  // Catalog names were independently approved before exploration. The
  // inferred project contains exactly those selected names plus internal
  // names for newly learned, content-bound adapters.
  const resolveSources = await prepareSources(directory, project, { ...policy, only: undefined })
  const prepare = async () => {
    const prepared = await resolveSources()
    checkIdentities?.(prepared.approved)
    return prepared
  }
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
  const work = await mkdtemp(join(dirname(dest), '.any2mcp-discover-'))
  try {
    const inference = await inferBundle(project, prepare, join(work, 'search'), checkSignals)
    check(inference)
    const { workflow, selected, scoped, evidence } = inference
    const stage = join(work, 'bundle')
    const { report } = await deploy(project, workflow, selected, scoped, stage, dest, {
      ...evidence,
      status: 'published' as const,
      discovery: {
        ...discovery,
        ...(policy.keepExamples ? { projectFile: 'evidence/project.json' } : {}),
      },
    })
    if (policy.keepExamples) {
      if (Buffer.byteLength(JSON.stringify(project, null, 2)) + 1 > 2 * 1024 * 1024)
        throw new Error('DISCOVER_EVIDENCE_LIMIT')
      await mkdir(join(stage, 'evidence'), { mode: 0o700 })
      await save(join(stage, 'evidence/project.json'), project)
    }
    await publish(stage, dest)
    return report
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}
