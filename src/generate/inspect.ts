import { lstat, readFile, realpath } from 'node:fs/promises'
import { resolve, dirname, basename, join, relative, sep, isAbsolute } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { loadTools, type Capability } from '../capability.js'
import { isWrite } from '../catalog.js'
import { draftTeam, assignTeam, catalogPin } from '../team/contract.js'
import { workflowDefinition } from '../workflows/index.js'
import { identifier } from '../primitives.js'
import { workflowPin } from '../workflows/serve.js'
import { resolveGrants } from '../grants.js'
import { invocationId, producer, structuralKey } from './occurrences.js'
import { pythonExamplesDigest } from '../python/index.js'
import { confirmDirections } from './conversions.js'
import { checkBoundGraph } from './bindings.js'
import { readProject, type Project } from './project.js'
import { requireReadOnly, type Grants } from './sources.js'
import { readLesson } from './lesson.js'
import { batchPin } from './batch.js'

export async function destination(root: string, out: string) {
  const parent = await realpath(dirname(resolve(out)))
  const target = join(parent, basename(resolve(out)))
  const rel = relative(root, target)
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw new Error('REFRESH_OVERLAP')
  if (
    await lstat(target).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
  )
    throw new Error('REFRESH_DESTINATION_EXISTS')
  return { parent, target }
}

type Identity = Pick<Project, 'name' | 'sources'> &
  Partial<Pick<Project, 'examples' | 'conversions' | 'maxUsesPerTool' | 'bindings'>>
export async function snapshot(root: string, project: Identity, recorded = false) {
  if (!(await lstat(root)).isDirectory()) throw new Error('REFRESH_BUNDLE')
  const file = join(root, project.name + '.json')
  if (!(await lstat(file)).isFile() || !(await lstat(join(root, 'tools'))).isDirectory())
    throw new Error('REFRESH_BUNDLE')
  if ((await lstat(file)).size > 512 * 1024) throw new Error('REFRESH_BUNDLE')
  const raw = await readFile(file, 'utf8')
  let doc
  try {
    doc = JSON.parse(raw, (k, v) => {
      if (k === '__proto__') throw new Error()
      return v
    })
  } catch {
    throw new Error('REFRESH_BUNDLE')
  }
  const team = !!doc && typeof doc === 'object' && Object.hasOwn(doc, 'workflow')
  const parsed = workflowDefinition.safeParse(team ? doc.workflow : doc)
  if (!parsed.success) throw new Error('REFRESH_GRAPH')
  const graph = parsed.data
  const tools = await loadTools(join(root, 'tools'))
  if (project.bindings) checkBoundGraph(project.bindings, graph, tools)
  const steps = graph.steps
  if (
    steps.length > (recorded ? 8 : 4) ||
    (recorded && project.sources.length !== 0) ||
    steps.some((s) => s.write || !tools.some((t) => t.name === s.tool)) ||
    tools.some(isWrite)
  )
    throw new Error('REFRESH_READ_ONLY')
  if (!recorded) {
    // Studio and batch launches have the pinned graph, not the lesson.
    // A refresh with a lesson must also respect its explicit use limit.
    const numbered = steps.every((s, i) => s.id === invocationId(s.tool, i, 4))
    const uses = project.maxUsesPerTool ?? (!project.examples && numbered ? 4 : 1)
    if (
      steps.some((s, i) => s.id !== invocationId(s.tool, i, uses)) ||
      tools.some((t) => steps.filter((s) => s.tool === t.name).length > uses) ||
      (numbered && structuralKey()(steps) === undefined)
    )
      throw new Error('REFRESH_READ_ONLY')
  }
  // Confirm the exact source identities and any current handoff restrictions.
  for (const t of tools) {
    const source = project.sources.length
      ? project.sources.find((s) => s.name === t.name)
      : { kind: 'catalog' as const, name: t.name, from: undefined }
    const calls = steps.filter((s) => s.tool === t.name)
    if (
      !source ||
      !calls.length ||
      calls.some((s) =>
        Object.values(s.args).some(
          (ref) =>
            typeof ref === 'string' && source.from && !source.from.includes(producer(ref, steps)),
        ),
      )
    )
      throw new Error('REFRESH_SCOPE')
    if (source.kind === 'catalog') continue
    if (source.kind === 'python') {
      const c = t.contract
      if (
        c.provider !== 'python' ||
        source.snapshot !== c.sourceDigest ||
        !same([...source.candidates].sort(), c.reviewed) ||
        c.hints.length ||
        pythonExamplesDigest(source.examples) !== c.examplesDigest
      )
        throw new Error('REFRESH_SOURCE')
      continue
    }
    if (source.kind === 'spec-examples') {
      const c = t.contract
      if (
        c.provider !== 'spec' ||
        !c.examples ||
        source.origin !== t.origin ||
        !same([...source.candidates].sort(), c.examples.candidates)
      )
        throw new Error('REFRESH_SOURCE')
      continue
    }
    if (
      source.kind !== t.contract.provider ||
      (source.kind === 'dataset' &&
        (t.contract.provider !== 'dataset' ||
          !t.contract.projection ||
          (source.snapshot !== undefined && source.snapshot !== t.contract.sourceDigest))) ||
      (source.kind === 'filter' &&
        (t.contract.provider !== 'filter' ||
          (source.profile !== undefined && source.profile !== t.contract.profileDigest))) ||
      ((source.kind === 'editor' || source.kind === 'vim') &&
        ((t.contract.provider !== 'editor' && t.contract.provider !== 'vim') ||
          (t.contract.chain && (source.maxSteps ?? 1) < 2))) ||
      ('url' in source && source.url !== t.origin + t.path) ||
      (source.kind === 'table' && (t.contract.provider !== 'table' || !t.contract.projection)) ||
      (source.kind === 'spec' &&
        (source.origin !== t.origin ||
          t.contract.provider !== 'spec' ||
          t.contract.examples !== undefined ||
          source.lookupKey !== t.contract.lookup?.key)) ||
      ('operation' in source &&
        (!('operation' in t.contract) || source.operation !== t.contract.operation))
    )
      throw new Error('REFRESH_SOURCE')
  }
  confirmDirections(
    project.conversions,
    project.examples?.find((e) => e.via)?.via?.length ?? 0,
    graph,
    tools,
  )
  if (!same(doc, team ? draftTeam(file, graph, tools) : graph)) throw new Error('REFRESH_GRAPH')
  return { raw, graph, tools, team }
}

export function compatible(old: Capability, fresh: Capability, confirmRpcRebind = false) {
  const a = old.contract,
    b = fresh.contract
  if (
    old.name !== fresh.name ||
    old.origin !== fresh.origin ||
    old.path !== fresh.path ||
    a.provider !== b.provider ||
    !('outputs' in a) ||
    !('outputs' in b) ||
    !same(a.inputs, b.inputs) ||
    !same(a.outputs, b.outputs)
  )
    return false
  if (a.provider === 'table' && b.provider === 'table')
    return !!a.projection && !!b.projection && a.key === b.key && a.caption === b.caption
  if (a.provider === 'json' && b.provider === 'json')
    return same(a.query, b.query) && same(a.pagination, b.pagination)
  if (a.provider === 'rpc' && b.provider === 'rpc')
    return (
      a.operation === b.operation &&
      (a.paramStructure === b.paramStructure || confirmRpcRebind) &&
      a.result === b.result
    )
  if (a.provider === 'spec' && b.provider === 'spec')
    return (
      a.operation === b.operation &&
      a.route === b.route &&
      same(a.parameters, b.parameters) &&
      same(a.lookup, b.lookup) &&
      same(a.examples?.bindings, b.examples?.bindings) &&
      same(a.examples?.candidates, b.examples?.candidates)
    )
  if (
    (a.provider === 'editor' && b.provider === 'editor') ||
    (a.provider === 'vim' && b.provider === 'vim')
  )
    return a.command === b.command && a.chain?.second === b.chain?.second
  if (a.provider === 'filter' && b.provider === 'filter')
    return (
      a.profileDigest === b.profileDigest && a.program === b.program && same(a.selected, b.selected)
    )
  if (a.provider === 'graphql' && b.provider === 'graphql')
    return a.operation === b.operation && same(a.parameters, b.parameters)
  if (a.provider === 'wizard' && b.provider === 'wizard')
    return same(a.steps, b.steps) && same(a.terminal, b.terminal)
  return a.provider === 'widget'
}

export async function inspect(files: string[], root: string, policy: Grants) {
  if (!policy.pin || !/^[a-f0-9]{64}$/.test(policy.pin)) throw new Error('REFRESH_REQUIRES_PIN')
  if (!files.length || files.length > 16) throw new Error('GENERATE_BATCH_LIMIT')
  if (policy.lesson && (files.length !== 1 || policy.recorded || policy.agreeAs !== undefined))
    throw new Error('LESSON_OPTIONS')
  const lesson = policy.lesson ? await readLesson(files[0]!) : undefined
  const projects = lesson?.projects ?? (await Promise.all(files.map(readProject)))
  requireReadOnly({ ...policy, pin: undefined })
  for (const p of projects)
    for (const s of p.sources)
      if (
        s.kind === 'spec-examples' &&
        !s.candidates.every((c) => policy.allowOperation?.includes(c))
      )
        throw new Error('GENERATE_OPERATION_REQUIRED')
  for (const p of projects)
    for (const s of p.sources)
      if (
        s.kind === 'python' &&
        !s.candidates.every((c) => policy.allowPythonCandidate?.includes(s.name + '.' + c))
      )
        throw new Error('GENERATE_PYTHON_REQUIRED')
  if (
    policy.recorded &&
    projects.some(
      (p) =>
        p.sources.length ||
        p.conversions ||
        p.maxUsesPerTool !== undefined ||
        p.examples.some((e) => e.via),
    )
  )
    throw new Error('REFRESH_RECORDING_ONLY')
  const result = await bindProjects(projects, root, policy, policy.recorded)
  return { ...result, lessonAgreement: lesson?.agreeAs }
}

export async function bindProjects<T extends Identity>(
  projects: T[],
  root: string,
  policy: Grants,
  recorded = false,
) {
  const base = { ...policy, pin: undefined }
  requireReadOnly(base, false)
  if (
    !projects.length ||
    projects.length > 16 ||
    projects.some((p) => !identifier.safeParse(p.name).success)
  )
    throw new Error('BATCH_INVALID_REVISIONS')
  if (new Set(projects.map((p) => p.name.toLowerCase())).size !== projects.length)
    throw new Error('GENERATE_DUPLICATE_NAME')
  const grants = await resolveGrants(base)
  const batch = projects.length > 1
  const tasks = []
  const required = new Set<string>()
  // Recompute revisions directly from the same declarations the server uses.
  // A saved report, config or executable path is never a trust anchor.
  for (const project of projects) {
    const folder = batch ? project.name : ''
    const directory = join(root, folder)
    const original = await snapshot(directory, project, recorded)
    const { tools, team, raw } = original
    const names = tools.map((t) => t.name)
    for (const name of names) required.add(name)
    const approved = grants.authorize(tools, names)
    if (!same(approved, tools)) throw new Error('REFRESH_SOURCE_CHANGED')
    const pin = team
      ? (
          await assignTeam(
            project.name + '.json',
            tools,
            base,
            grants.profilePaths,
            grants.nativePaths,
            raw,
            grants.datasetPaths,
            grants.wasmPaths,
            grants.peerPaths,
            grants.imagePaths,
            grants.pythonPaths,
            grants.jsdocPaths,
            grants.sheetPaths,
          )
        ).pin
      : workflowPin(catalogPin(tools), new Map([[project.name, JSON.parse(raw)]]))
    tasks.push({ project, name: project.name, folder, directory, original, pin })
  }
  if (
    base.only?.length &&
    (base.only.some((n) => !required.has(n)) || [...required].some((n) => !base.only!.includes(n)))
  )
    throw new Error('GENERATE_SCOPE')
  const pin = batch ? batchPin(tasks) : tasks[0]!.pin
  if (pin !== policy.pin)
    throw new Error('TEAM_REVISION_CHANGED: review the assigned tools and plan again.')
  return { tasks, base, grants, batch, pin, recorded }
}
export type Inspection = Awaited<ReturnType<typeof inspect>>
export type Task = Inspection['tasks'][number]
