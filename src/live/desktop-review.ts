import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { VERSION } from '../version.js'
import { desktopApproval, openDesktop, type Candidate } from './desktop.js'
import { describe as contracts } from './manifest.js'
import { priorSettings } from './desktop-settings-proof.js'
import {
  settingContracts,
  settingsProposal,
  type Setting,
  type SettingsProposal,
} from './desktop-settings.js'
import { batchEvidence } from './desktop-batch-proof.js'
import {
  mapWindowPlan,
  retestSuggestions,
  verifyPriorSuggestions,
  windowCandidate,
} from './desktop-suggestions.js'
import { ensureDesktop as check } from './desktop-host.js'
import { findTextRoutes } from './desktop-text-search.js'
import {
  desktopSource,
  hash,
  priorStateEngines,
  type DesktopSource,
  type WindowPlan,
} from './local.js'
import type { LiveApp } from './types.js'

type Action = {
  name: string
  mutates: boolean
  description: string
  inputSchema: Record<string, unknown>
}
type Snapshot = {
  source: DesktopSource
  engine: string
  identity: Record<string, unknown>
  actions: Action[]
}
const candidates = z.array(windowCandidate).max(64)
type Task = { plan: WindowPlan; evidence: ReturnType<typeof batchEvidence> }
type Path = { action: Action; controls: Candidate[]; task?: Task; setting?: Setting }
type Mapped = {
  action: Action
  tools: string[]
  titles: string[]
  task?: Task
  setting?: Setting
  resultTitle?: string
}
type Change = { name: string; reason: string }

export const batchEngines = [
  '0.52.0',
  '0.53.0',
  '0.54.0',
  '0.55.0',
  '0.56.0',
  '0.57.0',
  '0.58.0',
  '0.59.0',
  ...priorStateEngines,
  VERSION,
] as const

function priorTasks({ source, engine, identity: id, actions }: Snapshot): Path[] {
  const { plans } = source.suggestions!
  const batch = id.batch
  check(
    batchEngines.includes(engine) &&
      candidates.safeParse(id.candidates).success &&
      same(source.suggestions, id.suggestions) &&
      Array.isArray(batch) &&
      batch.length === plans.length &&
      typeof id.initial === 'string' &&
      /^[a-f0-9]{64}$/.test(id.initial) &&
      actions.length === plans.length + 1 &&
      actions[0]?.name === 'desktop_read' &&
      !actions[0].mutates,
    'REVIEW_PROOF',
  )
  // Preserve the original property order for the approval over the exact preview.
  const controls = id.candidates as Candidate[]
  verifyPriorSuggestions(source, controls, engine)
  const initial = id.initial
  return plans.map((plan, i) => {
    const action = actions[i + 1]
    check(action?.mutates && action.name === plan.name, 'REVIEW_PROOF')
    return { action, controls, task: { plan, evidence: batchEvidence(plan, batch[i], initial) } }
  })
}

// Recover paths from the pinned samples, never from an external mcp.json,
// an unverified tool list, or the menu items that once failed discovery.
export async function priorPaths({ source: s, engine, identity: id, actions }: Snapshot) {
  const names = s.selected
  check(
    (s.discoverText || s.learnText || s.suggestions || s.settingsApproval) &&
      names &&
      s.approval &&
      s.approval === id.approval &&
      desktopApproval(s, id) === s.approval &&
      typeof id.initial === 'string' &&
      typeof id.bundle === 'string' &&
      id.bundle,
    'REVIEW_PROOF',
  )
  if (s.settingsApproval) {
    const { controls } = priorSettings(engine, s, id)
    check(same(actions, contracts({ tools: settingContracts(controls) })), 'REVIEW_PROOF')
    const inventory = candidates.parse(id.candidates)
    return controls.map((setting, i): Path => {
      const matched = inventory.filter((c) => c.name === setting.name)
      check(matched.length === 1, 'REVIEW_PROOF')
      return { action: actions[i + 1]!, controls: matched, setting }
    })
  }
  if (s.suggestions) return priorTasks({ source: s, engine, identity: id, actions })
  check(engine !== '0.39.0' || s.learnText, 'REVIEW_PROOF')
  const inventory = candidates.parse(id.candidates)
  const chosen = names.map((name) => {
    const matches = inventory.filter((c) => c.name === name)
    const item = matches[0]
    check(
      matches.length === 1 &&
        item &&
        (item.control.kind === 'multiline' ||
          (item.control.kind === 'menu' && s.menus?.includes(item.control.groups?.[0] ?? ''))),
      'REVIEW_PROOF',
    )
    return item
  })
  const field = chosen.findIndex((c) => c.control.kind === 'multiline')
  check(
    field >= 0 &&
      chosen.filter((c) => c.control.kind === 'multiline').length === 1 &&
      (s.discoverText || field === 0),
    'REVIEW_PROOF',
  )
  const { routes } = await findTextRoutes(
    names,
    field,
    !!s.discoverText,
    id.initial,
    async () => {
      throw Error('DESKTOP_REVIEW_PROOF')
    },
    id,
    s.retainedFrom ? 'retained' : engine === '0.39.0' ? 'legacy' : 'search',
  )
  check(
    actions.length === routes.length + 1 &&
      actions.some((a) => a.name === 'desktop_read' && !a.mutates),
    'REVIEW_PROOF',
  )
  return routes.map(({ operation, path }): Path => {
    const action = actions.find((a) => a.name === 'desktop_' + operation)
    check(action?.mutates, 'REVIEW_PROOF')
    return { action, controls: path.map((i) => chosen[i]!) }
  })
}

// Ignore only the index path. A title collision or a change in role, group
// or identifier cannot be resolved by falling back to the old coordinates.
function exact(previous: Candidate, current: Candidate[]) {
  const matches = current.filter((item) => item.title === previous.title)
  if (matches.length !== 1) return
  const { path: _, ...key } = previous.control
  const { path: __, ...now } = matches[0]!.control
  return same(now, key) ? matches[0] : undefined
}
export function mapPaths(
  paths: Path[],
  identity: Record<string, unknown>,
  rebind: string[] = [],
  previous?: Record<string, unknown>,
  settings?: SettingsProposal | null,
) {
  const current = candidates.parse(identity.candidates)
  const oldTitles = new Set(candidates.parse(previous?.candidates ?? []).map((c) => c.title))
  const removed: string[] = [],
    relocated: string[] = [],
    rebound: string[] = []
  const alternatives: {
    name: string
    previous: string
    candidates: { name: string; title: string }[]
  }[] = []
  const plans: Mapped[] = []
  const changed: Change[] = []
  const requested = new Map<string, string>()
  for (const pair of rebind) {
    const [name, menu, ...extra] = pair.split('=')
    check(
      name &&
        menu &&
        !extra.length &&
        !requested.has(name) &&
        ![...requested.values()].includes(menu),
      'REVIEW_BINDING',
    )
    requested.set(name, menu)
  }
  for (const { action, controls, task, setting } of paths) {
    const { name } = action
    if (setting) {
      check(!rebind.length, 'REVIEW_BINDING')
      const prior = controls[0]!
      const match = exact(prior, current)
      const item = settings?.controls.find((s) => s.name === prior.name)
      if (!current.some((c) => c.title === prior.title)) removed.push(name)
      else if (!match || match.name !== prior.name || !item)
        changed.push({ name, reason: 'control' })
      else if (!same(item, setting)) changed.push({ name, reason: 'setting' })
      else {
        if (!same(match.control.path, prior.control.path)) relocated.push(name)
        plans.push({ action, setting: item, tools: [item.name], titles: [item.title] })
      }
      continue
    }
    if (task) {
      check(!rebind.length, 'REVIEW_BINDING')
      const mapped = mapWindowPlan(task.plan, controls, current)
      if (mapped.status === 'removed') removed.push(name)
      else if (mapped.status === 'changed') changed.push({ name, reason: 'control' })
      else {
        if (mapped.relocated) relocated.push(name)
        plans.push({
          action,
          tools: task.plan.tools,
          titles: mapped.titles,
          resultTitle: mapped.resultTitle,
          task,
        })
      }
      continue
    }
    const last = controls.at(-1)!
    const matched = controls.map((c) => exact(c, current))
    // Only a renamed final menu item in the same branch can be substituted.
    // Document and selection steps must still match without any hint.
    if (
      !matched.at(-1) &&
      matched.slice(0, -1).every(Boolean) &&
      !current.some((c) => c.title === last.title)
    ) {
      const choices = current.filter(
        (c) =>
          c.control.kind === 'menu' &&
          last.control.kind === 'menu' &&
          c.control.role === last.control.role &&
          c.control.identifier === last.control.identifier &&
          same(c.control.groups, last.control.groups) &&
          !oldTitles.has(c.title) &&
          current.filter((item) => item.title === c.title).length === 1,
      )
      if (choices.length)
        alternatives.push({
          name,
          previous: last.title,
          candidates: choices.map(({ name, title }) => ({ name, title })),
        })
      if (requested.has(name)) {
        const choice = choices.find((c) => c.name === requested.get(name))
        check(choice, 'REVIEW_BINDING')
        matched[matched.length - 1] = choice
        rebound.push(name)
        requested.delete(name)
      }
    }
    const steps = matched.filter((c): c is Candidate => !!c)
    if (steps.length !== controls.length) removed.push(name)
    else {
      if (steps.some((c, i) => !same(c.control.path, controls[i]!.control.path)))
        relocated.push(name)
      plans.push({ action, tools: steps.map((c) => c.name), titles: steps.map((c) => c.title) })
    }
  }
  check(requested.size === 0, 'REVIEW_BINDING')
  return { removed, relocated, plans, rebound, alternatives, changed }
}

export async function retestDesktop(
  before: Snapshot,
  paths: Path[],
  source: DesktopSource,
  options: { pin: string; only?: string[]; approveVisible?: string; rebind?: string[] },
  describe: (app: LiveApp) => Action[],
  open: typeof openDesktop = openDesktop,
) {
  const old = before.source
  check(!!source.linux === !!old.linux && (!old.linux || old.file === source.file), 'REVIEW_APP')
  const preview = old.settingsApproval
    ? await open(source, undefined, undefined, { settings: true, selected: old.selected })
    : await open(source)
  const view = preview.identity
  await preview.close()
  check(view.bundle === before.identity.bundle && typeof view.approval === 'string', 'REVIEW_APP')
  const { removed, relocated, plans, rebound, alternatives, changed } = mapPaths(
    paths,
    view,
    options.rebind,
    before.identity,
    preview.preview && 'settingsProposal' in preview.preview
      ? preview.preview.settingsProposal
      : undefined,
  )
  const available = plans.map((p) => p.action.name)
  const digest = (scope: string[]) =>
    hash(
      JSON.stringify([
        options.pin,
        view.approval,
        plans
          .filter((p) => scope.includes(p.action.name))
          .map((p) =>
            p.setting
              ? [VERSION, 'settings', p.setting]
              : p.task
                ? [VERSION, p.task.plan]
                : p.tools,
          ),
      ]),
    )
  const selected = options.only ?? available
  const approval = digest(selected)
  check(
    selected.every((n) => available.includes(n)) && rebound.every((n) => selected.includes(n)),
    'REVIEW_SCOPE',
  )
  const skipped = available.filter((n) => !selected.includes(n))
  const unchanged: string[] = []
  const report = {
    phase: options.approveVisible === undefined ? 'preview' : 'retested',
    previousPin: options.pin,
    previousEngine: before.engine,
    sourceDigest: source.digest,
    sourceChanged: source.digest !== old.digest || source.file !== old.file,
    bridgeChanged: before.identity.bridgeDigest !== view.bridgeDigest,
    approval,
    available,
    removed,
    relocated,
    alternatives,
    rebound,
    skipped,
    changed,
    unchanged,
    plans: plans.map(({ action, tools, titles, task, setting, resultTitle }) => ({
      name: action.name,
      tools,
      titles,
      ...(task && { kind: task.plan.kind }),
      ...(setting && { kind: 'setting', setting }),
      ...(task?.plan.result && { result: task.plan.result, resultTitle }),
    })),
  }
  if (options.approveVisible === undefined) return { report }
  // A full preview may be narrowed for execution. A restricted preview must
  // never authorize additional operations if the caller omits --only.
  check(
    approval === options.approveVisible || digest(available) === options.approveVisible,
    'APPROVAL',
  )
  const approvalId = view.approval
  if (old.settingsApproval) {
    const approved = plans.filter((p) => selected.includes(p.action.name))
    if (!approved.length) return { report }
    // Re-derive the reduced proposal from this review. Neither a window
    // digest nor an approval for a wider set is sent to the native bridge.
    const proposal = settingsProposal(
      approvalId,
      approved.map((p) => p.setting!),
    )
    const app = await open(source, undefined, undefined, {
      settings: true,
      approval: proposal.approval,
      selected: proposal.controls.map((s) => s.name),
      previousPin: options.pin,
    })
    try {
      const actions = describe(app)
      const { identity, source: kept } = app
      check(
        kept.retainedFrom === options.pin &&
          kept.approval === approvalId &&
          identity.approval === approvalId &&
          identity.initial === view.initial &&
          same(priorSettings(VERSION, kept, identity), proposal) &&
          same(actions, [before.actions[0], ...approved.map((p) => p.action)]),
        'REVIEW_PROOF',
      )
      unchanged.push(...approved.map((p) => p.action.name))
      return { report, kept: { source: kept, actions, identity } }
    } finally {
      await app.close()
    }
  }
  function batchSource(retained: WindowPlan[]) {
    return desktopSource.parse({
      ...source,
      approval: approvalId,
      trials: true,
      retainedFrom: options.pin,
      selected: [...new Set(retained.flatMap((p) => p.tools))],
      suggestions: retestSuggestions(
        approvalId,
        view.candidates as Candidate[],
        source.menus ?? [],
        retained,
      ),
    })
  }
  const retained: WindowPlan[] = []
  const batch: unknown[] = []
  const attempts = [],
    textOperations = []
  const actions: Action[] = []
  for (const { action, tools, task } of plans) {
    const { name } = action
    if (!selected.includes(name)) continue
    // Recheck the exact ordered path in new instances. Never run a full
    // discovery pass here, even when the previous service used discovery.
    const scoped = task
      ? batchSource([task.plan])
      : desktopSource.parse({
          ...source,
          approval: view.approval,
          selected: tools,
          trials: true,
          learnText: true,
        })
    let app: LiveApp
    try {
      app = await open(scoped)
    } catch (e) {
      // A failed calibration can remove one operation. An app, window,
      // approval or reset failure invalidates the entire review.
      const mismatch = task
        ? /^DESKTOP_(BATCH_UNVERIFIED|FORM_UNVERIFIED|EFFECT_(UNVERIFIED|AMBIGUOUS|SELECTION)|TASK_(VALUE|NO_MATCH|AMBIGUOUS|RESULT|OUTPUT|ECHO|REPEAT|RELATION))$/
        : /^DESKTOP_TEXT_(UNVERIFIED|SELECTION|CHANGED|INPUT)$/
      if (!(e instanceof Error) || !mismatch.test(e.message)) throw e
      changed.push({ name, reason: e.message })
      continue
    }
    try {
      const described = describe(app)
      const current = described.find((t) => t.name === name)
      if (!current || !same(current, action)) {
        changed.push({ name, reason: current ? 'contract' : 'effect' })
        continue
      }
      const reader = described.find((a) => a.name === 'desktop_read' && !a.mutates)
      check(reader, 'REVIEW_PROOF')
      if (task) {
        const proof = app.identity.batch
        check(
          described.length === 2 &&
            same(reader, before.actions[0]) &&
            app.identity.approval === approvalId &&
            app.identity.initial === view.initial &&
            typeof view.initial === 'string' &&
            Array.isArray(proof) &&
            proof.length === 1,
          'REVIEW_PROOF',
        )
        if (!same(task.evidence, batchEvidence(task.plan, proof[0], view.initial))) {
          changed.push({ name, reason: 'effect' })
          continue
        }
        retained.push(task.plan)
        batch.push(proof[0])
      } else {
        attempts.push({
          tools,
          outcome: name.slice('desktop_'.length),
          trials: app.identity.trials,
        })
        textOperations.push(app.identity.textOperation)
      }
      if (!actions.length) actions.push(reader)
      actions.push(current)
      unchanged.push(name)
    } finally {
      await app.close()
    }
  }
  if (!unchanged.length) return { report }
  const { trials: _, ...window } = view
  if (retained.length) {
    const kept = batchSource(retained)
    return {
      report,
      kept: {
        source: kept,
        actions,
        identity: { ...window, suggestions: kept.suggestions, batch },
      },
    }
  }
  const kept = desktopSource.parse({
    ...source,
    approval: view.approval,
    selected: [...new Set(attempts.flatMap((p) => p.tools))].sort(),
    trials: true,
    discoverText: true,
    retainedFrom: options.pin,
  })
  return {
    report,
    kept: {
      source: kept,
      actions,
      identity: { ...window, discovery: { attempts }, textOperations },
    },
  }
}
