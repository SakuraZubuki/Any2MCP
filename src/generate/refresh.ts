import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { saveTool, type Capability } from '../capability.js'
import { publish } from '../publish.js'
import { draftTeam } from '../team/contract.js'
import { reviewCatalogs } from '../maintenance/compare.js'
import { declarationKey, prepareSources, type Grants } from './sources.js'
import { deploy, save } from './deploy.js'
import { audit, lineage } from './audit.js'
import { writeBatch, type Servers } from './batch.js'
import {
  compatible,
  destination,
  inspect,
  snapshot,
  type Inspection,
  type Task,
} from './inspect.js'
import { rebind } from './rebind.js'

type Check = Awaited<ReturnType<typeof audit>>
type Round = { relearned: string[]; verification: Check['summary']; interrupted: string[] }
type State = Task & { initial: Check; check: Check; current: Capability[]; rounds: Round[] }
type Updates = Map<string, Capability>
type Options = Grants & { restore?: boolean; replaceDataset?: string[] }

async function diagnose({ tasks, grants }: Inspection) {
  const states: State[] = []
  for (const task of tasks) {
    const { graph, tools, team } = task.original
    const initial = await audit(task.project, graph, team, task.directory, {
      ...grants.scope(tools),
      pin: task.pin,
    })
    states.push({ ...task, initial, check: initial, current: tools, rounds: [] })
  }
  return states
}

// Only an exact capability revision can be shared across task directories.
// A mismatched result implicates a path but does not prove a particular fault.
function impact(states: State[], updates: Updates) {
  const impacted = new Map<
    string,
    {
      tool: string
      fingerprint: string
      interrupted: string[]
      mismatched: string[]
      snapshot: boolean
    }
  >()
  for (const { name, original, initial, rounds } of states)
    for (const t of original.tools) {
      const fingerprint = t.evidence.fingerprint
      const row = impacted.get(fingerprint) ?? {
        tool: t.name,
        fingerprint,
        interrupted: [],
        mismatched: [],
        snapshot: updates.has(fingerprint),
      }
      if (
        initial.interrupted.includes(t.name) ||
        rounds.some((r) => r.interrupted.includes(t.name))
      )
        row.interrupted.push(name)
      if (initial.cases.some((c) => c.contributors?.includes(t.name))) row.mismatched.push(name)
      if (row.snapshot || row.interrupted.length || row.mismatched.length)
        impacted.set(fingerprint, row)
    }
  return [...impacted.values()].map((item) => ({
    ...item,
    consumers: states.flatMap(({ name, original }) => {
      if (!original.tools.some((t) => t.evidence.fingerprint === item.fingerprint)) return []
      const outputs = Object.keys(original.graph.outputs).filter((field) =>
        lineage(original.graph, [field]).includes(item.tool),
      )
      return [{ name, outputs }]
    }),
  }))
}

function interrupted(states: State[]) {
  const failed = new Set<string>()
  for (const { original, check } of states) {
    if (check.ok) continue
    if (
      !check.interrupted.length ||
      check.cases.some((c) => c.status !== 'passed' && !c.interruptedAt)
    )
      throw new Error('REFRESH_REVIEW_RESULT')
    for (const id of check.interrupted)
      failed.add(original.tools.find((t) => t.name === id)!.evidence.fingerprint)
  }
  return failed
}

async function relearn(states: State[], failed: Set<string>, base: Grants, changes: Updates) {
  const pending = []
  for (const fingerprint of failed) {
    if (changes.has(fingerprint)) throw new Error('REFRESH_NEEDS_NEW_EVIDENCE')
    let declaration: string | undefined
    for (const state of states) {
      const old = state.original.tools.find((t) => t.evidence.fingerprint === fingerprint)
      if (!old) continue
      const source = state.project.sources.find((s) => s.name === old.name)
      if (!source || source.kind === 'catalog') throw new Error('REFRESH_NEEDS_NEW_EVIDENCE')
      const key = declarationKey(source)
      if (declaration !== undefined) {
        if (key !== declaration) throw new Error('REFRESH_CONFLICTING_EVIDENCE')
        continue
      }
      declaration = key
      const { from, ...spec } = source
      const learn = await prepareSources(
        join(state.directory, 'tools'),
        { ...state.project, sources: [spec] },
        { ...base, only: [old.name] },
      )
      pending.push({ old, learn })
    }
  }
  const updates: Updates = new Map()
  for (const { old, learn } of pending) {
    const [fresh] = (await learn()).approved
    if (!fresh || !compatible(old, fresh, base.confirmRpcRebind))
      throw new Error('REFRESH_INTERFACE_CHANGED')
    if (old.evidence.fingerprint === fresh.evidence.fingerprint)
      throw new Error('REFRESH_NO_CHANGE')
    updates.set(old.evidence.fingerprint, fresh)
  }
  return updates
}

async function apply(states: State[], updates: Updates, checked: Inspection, root: string) {
  for (const state of states) {
    const { graph, team, tools } = state.original
    const affected = tools.filter((t) => updates.has(t.evidence.fingerprint)).map((t) => t.name)
    if (!affected.length) continue
    const round = join(root, state.folder)
    const current = state.current.map((t) => updates.get(t.evidence.fingerprint) ?? t)
    const doc = team ? draftTeam(state.name + '.json', graph, current) : graph
    if (!same(doc, JSON.parse(state.original.raw))) throw new Error('REFRESH_HANDOFF_CHANGED')
    for (const tool of current) await saveTool(join(round, 'tools'), tool)
    await save(join(round, state.name + '.json'), doc)
    const check = await audit(state.project, graph, team, round, {
      ...checked.grants.scope(current),
      pin: undefined,
    })
    state.current = current
    state.check = check
    state.rounds.push({
      relearned: affected,
      verification: check.summary,
      interrupted: check.interrupted,
    })
  }
}

function diagnosis({ name, pin, initial }: State) {
  return { name, previous: pin, diagnosis: initial }
}
function evidence(state: State) {
  const diff = reviewCatalogs(state.original.tools, state.current)
  return {
    ...diagnosis(state),
    rounds: state.rounds,
    review: diff.review,
    changes: diff.tools.map((t) => ({
      name: t.name,
      status: t.status,
      risks: t.risks,
      fields: t.changes.map((c) => c.field),
    })),
  }
}

export async function refresh(
  file: string | string[],
  bundle: string,
  policy: Options,
  out?: string,
) {
  const files = Array.isArray(file) ? file : [file]
  const pairs = policy.replaceDataset ?? []
  if ((policy.restore || pairs.length) && !out) throw new Error('REFRESH_REQUIRES_OUTPUT')
  if (policy.restore && pairs.length) throw new Error('REFRESH_RESTORE_CONFLICT')
  const root = await realpath(bundle)
  const dest = out !== undefined ? await destination(root, out) : undefined
  const checked = await inspect(files, root, policy)
  const { batch, pin, base, grants } = checked
  const replacements = await rebind(checked, pairs)
  const states = await diagnose(checked)
  const affected = impact(states, replacements)
  const healthy = states.every((s) => s.initial.ok)
  if (policy.restore && !healthy) throw new Error('REFRESH_RESTORE_FAILED')
  if (!dest || (healthy && !policy.restore && !replacements.size)) {
    const status = healthy ? 'healthy' : 'drift'
    return batch
      ? { status, previous: pin, impact: affected, tasks: states.map(diagnosis) }
      : { status, ...diagnosis(states[0]!) }
  }

  const stage = await mkdtemp(join(dest.parent, '.any2mcp-refresh-'))
  try {
    // Never fix business mismatches by adjusting the expected results.
    // Snapshot rotation and automatic interface repairs are separate approvals.
    if (replacements.size && !healthy) throw new Error('REFRESH_SNAPSHOT_BASELINE')
    const changes: Updates = new Map()
    let failed = interrupted(states)
    while (failed.size || (!changes.size && replacements.size)) {
      const next = replacements.size ? replacements : await relearn(states, failed, base, changes)
      if (!next.size || [...next.keys()].some((id) => changes.has(id)))
        throw new Error('REFRESH_NEEDS_NEW_EVIDENCE')
      await apply(states, next, checked, join(stage, 'round-' + changes.size))
      for (const [id, t] of next) changes.set(id, t)
      failed = interrupted(states)
    }
    const pending = join(stage, 'candidate')
    const reports = []
    const servers: Servers = {}
    for (const state of states) {
      const { folder, project, original, current } = state
      const { report, config } = await deploy(
        project,
        original.graph,
        current,
        grants.scope(current),
        join(pending, folder),
        join(dest.target, folder),
        { maintenance: evidence(state) },
      )
      if (same(current, original.tools) && state.pin !== report.pin)
        throw new Error('REFRESH_REVISION_CHANGED')
      reports.push(report)
      servers['any2mcp_' + state.name] = config
    }
    const status = policy.restore ? 'restored' : 'refreshed'
    const result = batch
      ? await writeBatch(pending, dest.target, base, servers, reports, {
          maintenance: {
            previous: pin,
            action: status,
            impact: impact(states, replacements),
            revisions: [...changes].map(([previous, t]) => ({
              name: t.name,
              previous,
              current: t.evidence.fingerprint,
            })),
          },
        })
      : reports[0]!
    if (policy.restore && result.pin !== pin) throw new Error('REFRESH_REVISION_CHANGED')
    for (const state of states) {
      if (!same(await snapshot(state.directory, state.project), state.original))
        throw new Error('REFRESH_SOURCE_CHANGED')
    }
    if (grants.datasets.size) {
      const { loadDatasets } = await import('../dataset/index.js')
      if (!same(await loadDatasets(base.allowDataset), grants.datasets))
        throw new Error('REFRESH_SOURCE_CHANGED')
    }
    await publish(pending, dest.target)
    return { status, ...result }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
