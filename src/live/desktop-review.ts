import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { desktopApproval, openDesktop } from './desktop.js'
import { ensureDesktop as check } from './desktop-host.js'
import { findTextRoutes } from './desktop-text-search.js'
import { desktopSource, hash, type DesktopSource } from './local.js'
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
const candidates = z
  .array(
    z.object({
      name: z.string(),
      title: z.string(),
      control: z.object({
        label: z.string(),
        kind: z.string(),
        identifier: z.string(),
        role: z.string(),
        groups: z.array(z.string()).optional(),
        path: z.array(z.number().int()),
      }),
    }),
  )
  .max(64)
type Candidate = z.infer<typeof candidates>[number]
type Path = { action: Action; controls: Candidate[] }

// Recover paths from the pinned samples, never from an external mcp.json,
// an unverified tool list, or the menu items that once failed discovery.
export async function priorPaths({ source: s, engine, identity: id, actions }: Snapshot) {
  const names = s.selected
  check(
    (s.discoverText || s.learnText) &&
      names &&
      s.approval &&
      s.approval === id.approval &&
      desktopApproval(s, id) === s.approval &&
      typeof id.initial === 'string' &&
      typeof id.bundle === 'string' &&
      id.bundle,
    'REVIEW_PROOF',
  )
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
  const plans: { action: Action; tools: string[]; titles: string[] }[] = []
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
  for (const { action, controls } of paths) {
    const { name } = action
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
  return { removed, relocated, plans, rebound, alternatives }
}

export async function retestEditors(
  before: Snapshot,
  paths: Path[],
  source: DesktopSource,
  options: { pin: string; only?: string[]; approveVisible?: string; rebind?: string[] },
  describe: (app: LiveApp) => Action[],
  open: typeof openDesktop = openDesktop,
) {
  const old = before.source
  check(!!source.linux === !!old.linux && (!old.linux || old.file === source.file), 'REVIEW_APP')
  const preview = await open(source)
  const view = preview.identity
  await preview.close()
  check(view.bundle === before.identity.bundle && typeof view.approval === 'string', 'REVIEW_APP')
  const { removed, relocated, plans, rebound, alternatives } = mapPaths(
    paths,
    view,
    options.rebind,
    before.identity,
  )
  const available = plans.map((p) => p.action.name)
  const digest = (scope: string[]) =>
    hash(
      JSON.stringify([
        options.pin,
        view.approval,
        plans.filter((p) => scope.includes(p.action.name)).map((p) => p.tools),
      ]),
    )
  const selected = options.only ?? available
  const approval = digest(selected)
  check(
    selected.every((n) => available.includes(n)) && rebound.every((n) => selected.includes(n)),
    'REVIEW_SCOPE',
  )
  const skipped = available.filter((n) => !selected.includes(n))
  const changed: { name: string; reason: string }[] = [],
    unchanged: string[] = []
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
    plans: plans.map(({ action, tools, titles }) => ({ name: action.name, tools, titles })),
  }
  if (options.approveVisible === undefined) return { report }
  // A full preview may be narrowed for execution. A restricted preview must
  // never authorize additional operations if the caller omits --only.
  check(
    approval === options.approveVisible || digest(available) === options.approveVisible,
    'APPROVAL',
  )
  const attempts = [],
    textOperations = []
  const actions: Action[] = []
  for (const { action, tools } of plans) {
    const { name } = action
    if (!selected.includes(name)) continue
    // Recheck the exact ordered path in new instances. Never run a full
    // discovery pass here, even when the previous service used discovery.
    const scoped = desktopSource.parse({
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
      if (
        !(e instanceof Error) ||
        !/^DESKTOP_TEXT_(UNVERIFIED|SELECTION|CHANGED|INPUT)$/.test(e.message)
      )
        throw e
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
      if (!actions.length) actions.push(described.find((a) => a.name === 'desktop_read')!)
      actions.push(current)
      unchanged.push(name)
      attempts.push({ tools, outcome: name.slice('desktop_'.length), trials: app.identity.trials })
      textOperations.push(app.identity.textOperation)
    } finally {
      await app.close()
    }
  }
  if (!unchanged.length) return { report }
  const kept = desktopSource.parse({
    ...source,
    approval: view.approval,
    selected: [...new Set(attempts.flatMap((p) => p.tools))].sort(),
    trials: true,
    discoverText: true,
    retainedFrom: options.pin,
  })
  const { trials: _, ...window } = view
  return {
    report,
    kept: {
      source: kept,
      actions,
      identity: { ...window, discovery: { attempts }, textOperations },
    },
  }
}
