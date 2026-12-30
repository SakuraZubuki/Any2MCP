import { lstat, readFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { resolve, dirname, basename, join, relative, sep, isAbsolute } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { loadTools, saveTool, type Capability } from '../capability.js'
import { isWrite } from '../catalog.js'
import { publish } from '../publish.js'
import { draftTeam } from '../team/contract.js'
import { workflowDefinition } from '../workflows/index.js'
import { reviewCatalogs } from '../maintenance/compare.js'
import { readProject, type Project } from './project.js'
import { prepareSources, type Grants } from './sources.js'
import { deploy, save } from './deploy.js'
import { audit } from './audit.js'

async function destination(root: string, out: string) {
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

async function snapshot(root: string, project: Project) {
  const file = join(root, project.name + '.json')
  if (!(await lstat(file)).isFile() || !(await lstat(join(root, 'tools'))).isDirectory())
    throw new Error('REFRESH_BUNDLE')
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
  const steps = graph.steps
  if (
    steps.length > 4 ||
    steps.length !== tools.length ||
    steps.some((s) => s.write || s.id !== s.tool) ||
    tools.some(isWrite)
  )
    throw new Error('REFRESH_READ_ONLY')
  // Confirm the exact source identities and any current handoff restrictions.
  for (const t of tools) {
    const source = project.sources.length
      ? project.sources.find((s) => s.name === t.name)
      : { kind: 'catalog' as const, name: t.name, from: undefined }
    const step = steps.find((s) => s.tool === t.name)
    if (
      !source ||
      !step ||
      Object.values(step.args).some(
        (ref) => typeof ref === 'string' && source.from && !source.from.includes(ref),
      )
    )
      throw new Error('REFRESH_SCOPE')
    if (source.kind === 'catalog') continue
    if (
      source.kind !== t.contract.provider ||
      ('url' in source && source.url !== t.origin + t.path) ||
      (source.kind === 'spec' && source.origin !== t.origin) ||
      ('operation' in source &&
        (!('operation' in t.contract) || source.operation !== t.contract.operation))
    )
      throw new Error('REFRESH_SOURCE')
  }
  if (!same(doc, team ? draftTeam(file, graph, tools) : graph)) throw new Error('REFRESH_GRAPH')
  return { raw, graph, tools, team }
}

function compatible(old: Capability, fresh: Capability) {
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
  if (a.provider === 'json' && b.provider === 'json')
    return same(a.query, b.query) && same(a.pagination, b.pagination)
  if (a.provider === 'spec' && b.provider === 'spec')
    return a.route === b.route && same(a.parameters, b.parameters)
  if (a.provider === 'graphql' && b.provider === 'graphql')
    return a.operation === b.operation && same(a.parameters, b.parameters)
  return a.provider === 'widget'
}

export async function refresh(file: string, bundle: string, policy: Grants, out?: string) {
  if (!policy.pin || !/^[0-9a-f]{64}$/.test(policy.pin)) throw new Error('REFRESH_REQUIRES_PIN')
  const root = await realpath(bundle)
  const dest = out !== undefined ? await destination(root, out) : undefined
  const project = await readProject(file)
  const original = await snapshot(root, project)
  const { graph, tools, team } = original
  const base = { ...policy, pin: undefined }
  const baseTools = join(root, 'tools')
  // Never read command lines, authorization or file paths from a saved MCP config.
  const grants = await prepareSources(
    baseTools,
    { ...project, sources: tools.map((t) => ({ kind: 'catalog', name: t.name })) },
    base,
  )
  const { approved, scope } = await grants()
  if (!same(approved, tools)) throw new Error('REFRESH_SOURCE_CHANGED')
  const initial = await audit(project, graph, team, root, { ...scope(tools), pin: policy.pin })
  const diagnosis = { name: project.name, previous: policy.pin, diagnosis: initial }
  if (initial.ok) return { status: 'healthy', ...diagnosis }
  if (!dest) return { status: 'drift', ...diagnosis }
  const stage = await mkdtemp(join(dest.parent, '.any2mcp-refresh-'))
  try {
    let check = initial,
      current = tools
    const changed = new Set<string>()
    const rounds = []
    while (!check.ok) {
      // Relearn an interrupted read at most once. A wrong business answer alone
      // is not evidence that its producing step is at fault.
      if (
        !check.interrupted.length ||
        check.cases.some((c) => c.status !== 'passed' && !c.interruptedAt)
      )
        throw new Error('REFRESH_REVIEW_RESULT')
      for (const id of check.interrupted) {
        const s = project.sources.find((x) => x.name === id)
        if (!s || s.kind === 'catalog' || changed.has(id))
          throw new Error('REFRESH_NEEDS_NEW_EVIDENCE')
        changed.add(id)
      }
      const sources = project.sources
        .filter((s) => check.interrupted.includes(s.name))
        .map(({ from, ...s }) => s)
      const learn = await prepareSources(
        baseTools,
        { ...project, sources },
        { ...base, only: sources.map((s) => s.name) },
      )
      const replacements = (await learn()).approved
      current = current.map((t) => {
        const update = replacements.find((r) => r.name === t.name)
        if (!update) return t
        if (!compatible(t, update)) throw new Error('REFRESH_INTERFACE_CHANGED')
        if (t.evidence.fingerprint === update.evidence.fingerprint)
          throw new Error('REFRESH_NO_CHANGE')
        return update
      })
      const round = join(stage, 'round-' + rounds.length)
      for (const tool of current) await saveTool(join(round, 'tools'), tool)
      await save(
        join(round, project.name + '.json'),
        team ? draftTeam(project.name + '.json', graph, current) : graph,
      )
      check = await audit(project, graph, team, round, { ...scope(current), pin: undefined })
      rounds.push({
        relearned: sources.map((s) => s.name),
        verification: check.summary,
        interrupted: check.interrupted,
      })
    }
    const diff = reviewCatalogs(tools, current)
    const evidence = {
      ...diagnosis,
      rounds,
      review: diff.review,
      changes: diff.tools.map((t) => ({
        name: t.name,
        status: t.status,
        risks: t.risks,
        fields: t.changes.map((c) => c.field),
      })),
    }
    const pending = join(stage, 'candidate')
    const { report } = await deploy(project, graph, current, scope(current), pending, dest.target, {
      maintenance: evidence,
    })
    if (!same(await snapshot(root, project), original)) throw new Error('REFRESH_SOURCE_CHANGED')
    await publish(pending, dest.target)
    return { status: 'refreshed', ...report }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
