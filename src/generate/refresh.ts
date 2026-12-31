import { agreementPlan } from './agreement.js'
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
type Options = Grants & {
  restore?: boolean
  replaceDataset?: string[]
  replacePeer?: string[]
  allowColumnReorder?: boolean
}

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
function impact(states: State[], updates: Updates, recorded = false) {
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
      const steps = original.graph.steps.filter((s) => s.tool === t.name).map((s) => s.id)
      const row = impacted.get(fingerprint) ?? {
        tool: t.name,
        fingerprint,
        interrupted: [],
        mismatched: [],
        snapshot: updates.has(fingerprint),
      }
      if (
        steps.some(
          (id) =>
            initial.interrupted.includes(id) || rounds.some((r) => r.interrupted.includes(id)),
        )
      )
        row.interrupted.push(name)
      if (initial.cases.some((c) => steps.some((id) => c.contributors?.includes(id))))
        row.mismatched.push(name)
      if (row.snapshot || row.interrupted.length || row.mismatched.length)
        impacted.set(fingerprint, row)
    }
  return [...impacted.values()].map((item) => ({
    ...item,
    consumers: states.flatMap(({ name, original }) => {
      if (!original.tools.some((t) => t.evidence.fingerprint === item.fingerprint)) return []
      const steps = original.graph.steps.filter((s) => s.tool === item.tool).map((s) => s.id)
      const outputs = Object.keys(original.graph.outputs).filter((field) => {
        const upstream = lineage(original.graph, [field])
        return steps.some((id) => upstream.includes(id))
      })
      return [{ name, outputs, ...(recorded || steps.length > 1 ? { steps } : {}) }]
    }),
  }))
}

function interrupted(states: State[]) {
  const failed = new Set<string>()
  for (const { original, check } of states) {
    if (check.ok) continue
    if (check.cases.some((c) => c.handoffMismatchAt)) throw new Error('REFRESH_HANDOFF_MISMATCH')
    if (
      !check.interrupted.length ||
      check.cases.some((c) => c.status !== 'passed' && !c.interruptedAt)
    )
      throw new Error('REFRESH_REVIEW_RESULT')
    for (const id of check.interrupted) {
      const name = original.graph.steps.find((s) => s.id === id)?.tool
      const match = original.tools.find((t) => t.name === name)
      if (!match) throw new Error('REFRESH_GRAPH')
      failed.add(match.evidence.fingerprint)
    }
  }
  return failed
}

async function relearn(states: State[], failed: Set<string>, base: Grants, changes: Updates) {
  const pending = []
  const widgets = new Map<string, Capability>()
  for (const fingerprint of failed) {
    if (changes.has(fingerprint)) throw new Error('REFRESH_NEEDS_NEW_EVIDENCE')
    let declaration: string | undefined
    for (const state of states) {
      const old = state.original.tools.find((t) => t.evidence.fingerprint === fingerprint)
      if (!old) continue
      if (base.recorded && old.contract.provider === 'widget') {
        if (!base.confirmWidget) throw new Error('REFRESH_CONFIRM_WIDGET')
        widgets.set(fingerprint, old)
        continue
      }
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
  for (const [id, old] of widgets) {
    const { relocateWidget } = await import('../show/relocate.js')
    const fresh = await relocateWidget(old)
    if (!compatible(old, fresh) || id === fresh.evidence.fingerprint)
      throw new Error('REFRESH_INTERFACE_CHANGED')
    updates.set(id, fresh)
  }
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
    checked.grants.authorize(
      current,
      current.map((t) => t.name),
    )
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
  const peers = policy.replacePeer ?? []
  if ((policy.restore || pairs.length || peers.length) && !out)
    throw new Error('REFRESH_REQUIRES_OUTPUT')
  if (policy.restore && (pairs.length || peers.length)) throw new Error('REFRESH_RESTORE_CONFLICT')
  if (policy.allowColumnReorder && !pairs.length) throw new Error('REFRESH_SNAPSHOT_PAIR')
  const root = await realpath(bundle)
  const dest = out !== undefined ? await destination(root, out) : undefined
  const checked = await inspect(files, root, policy)
  const { batch, pin, base, grants, recorded } = checked
  const plan = agreementPlan(
    policy.lesson && dest ? checked.lessonAgreement : policy.agreeAs,
    checked.tasks.map((t) => t.project),
  )
  if (plan && !dest) throw new Error('AGREEMENT_REQUIRES_OUTPUT')
  const replacements = await rebind(checked, pairs, policy.allowColumnReorder)
  const reviewed = peers.length ? await import('./rebind-peer.js') : undefined
  if (reviewed) {
    const next = await reviewed.rebindPeers(checked, peers)
    if (!next.size) throw new Error('REFRESH_PEER_SCOPE')
    for (const [id, t] of next) replacements.set(id, t)
  }
  const states = await diagnose(checked)
  const affected = impact(states, replacements, recorded)
  const healthy = states.every((s) => s.initial.ok)
  if (policy.restore && !healthy) throw new Error('REFRESH_RESTORE_FAILED')
  if (!dest || (healthy && !policy.restore && !replacements.size)) {
    const status = healthy ? 'healthy' : 'drift'
    return batch
      ? { status, previous: pin, impact: affected, tasks: states.map(diagnosis) }
      : { status, ...diagnosis(states[0]!), ...(recorded ? { impact: affected } : {}) }
  }

  const stage = await mkdtemp(join(dest.parent, '.any2mcp-refresh-'))
  try {
    // Never fix business mismatches by adjusting the expected results.
    // Snapshot rotation and automatic interface repairs are separate approvals.
    if (replacements.size && !healthy)
      throw new Error(peers.length ? 'REFRESH_PEER_BASELINE' : 'REFRESH_SNAPSHOT_BASELINE')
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
      const history = evidence(state)
      const { report, config } = await deploy(
        project,
        original.graph,
        current,
        grants.scope(current),
        join(pending, folder),
        join(dest.target, folder),
        {
          maintenance: {
            ...history,
            ...(recorded ? { recorded: true, impact: impact([state], replacements, true) } : {}),
          },
        },
      )
      if (same(current, original.tools) && state.pin !== report.pin)
        throw new Error('REFRESH_REVISION_CHANGED')
      reports.push(report)
      servers['any2mcp_' + state.name] = config
    }
    const status = policy.restore ? 'restored' : 'refreshed'
    const result = batch
      ? await writeBatch(
          pending,
          dest.target,
          base,
          servers,
          reports,
          {
            maintenance: {
              previous: pin,
              action: status,
              impact: impact(states, replacements, recorded),
              revisions: [...changes].map(([previous, t]) => ({
                name: t.name,
                previous,
                current: t.evidence.fingerprint,
              })),
            },
          },
          recorded,
          plan,
        )
      : reports[0]!
    if (policy.restore && result.pin !== pin) throw new Error('REFRESH_REVISION_CHANGED')
    for (const state of states) {
      if (!same(await snapshot(state.directory, state.project, recorded), state.original))
        throw new Error('REFRESH_SOURCE_CHANGED')
    }
    if (grants.datasets.size) {
      const { loadDatasets } = await import('../dataset/index.js')
      if (!same(await loadDatasets(base.allowDataset), grants.datasets))
        throw new Error('REFRESH_SOURCE_CHANGED')
    }
    if (grants.sheet.size) {
      const { loadSheetSources } = await import('../sheet/index.js')
      if (!same(await loadSheetSources(base.allowSheet), grants.sheet))
        throw new Error('REFRESH_SOURCE_CHANGED')
    }
    if (grants.jsdoc.size) {
      const { loadJsdocSources } = await import('../jsdoc/engine.js')
      if (!same(await loadJsdocSources(base.allowJsdoc), grants.jsdoc))
        throw new Error('REFRESH_SOURCE_CHANGED')
    }
    if (grants.python.size) {
      const { loadPythonSources } = await import('../python/index.js')
      if (!same(await loadPythonSources(base.allowPython ?? []), grants.python))
        throw new Error('REFRESH_SOURCE_CHANGED')
    }
    if (grants.images.size) {
      const { loadCollections } = await import('../raster/collection.js')
      if (!same(await loadCollections(base.allowImages ?? []), grants.images))
        throw new Error('REFRESH_SOURCE_CHANGED')
    }
    if (grants.peers.size) {
      const { loadPeerSources } = await import('../peer/index.js')
      if (!same(await loadPeerSources(base.allowPeer), grants.peers))
        throw new Error('REFRESH_SOURCE_CHANGED')
    }
    if (reviewed) await reviewed.verifyPeerReviews(checked)
    await publish(pending, dest.target)
    return { status, ...result }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
