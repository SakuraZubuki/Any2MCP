import { learnDocuments } from './document-proof.js'
import type { Browser } from 'playwright-core'
import { board, digest, requireWeb, WebFailure } from './web-page.js'
import type { Surface, Control } from './surface.js'
import {
  describe,
  evidence,
  MAX_PATH,
  MAX_PROBES,
  perform,
  profile,
  samples,
  settle,
  stateKey,
  valid,
  initialFocus,
  type Evidence,
  type Profile,
  type Step,
} from './explore-action.js'

type Target = Parameters<typeof board>[1]
type Node = { view: Surface; path: Step[] }
type Candidate = { path: Step[]; control: Control; variant?: true }
type Finding = { before: Surface; after: Surface; action: Evidence; opener?: Control }
type Reason = Profile['skipped'][number]['reason']

// Each attempt starts in an independent, disconnected browser context. Never
// execute a second choice in the state left behind by the first candidate.
async function trial(
  browser: Browser,
  target: Target,
  initial: string,
  path: Step[],
): Promise<Finding | Reason> {
  const b = await board(browser, target)
  try {
    let view = await settle(b)
    requireWeb(digest(view) === initial, 'UNSTABLE')
    try {
      let focus = initialFocus(view)
      for (const step of path.slice(0, -1)) {
        const result = await perform(b, view, step, focus)
        view = result.after
        focus = result.focus
      }
      const last = path.at(-1)!
      const c = view.controls.find((c) => c.key === last.key)
      if (!c || c.disabled) return 'unavailable'
      const { after, effect, returned } = await perform(b, view, last, focus)
      // Describe a learned text transformation only when we wrote the
      // original value ourselves. Never use the page's initial document.
      let example
      if (c.kind === 'press')
        for (const input of path.slice(0, -1)) {
          const field = view.controls.find((x) => x.key === input.key && x.kind === 'text')
          const result = after.controls.find((x) => x.key === input.key)?.value
          if (
            field &&
            field.value === input.value &&
            typeof input.value === 'string' &&
            input.value.length <= 128 &&
            typeof result === 'string' &&
            result.length <= 192 &&
            result !== input.value &&
            result.includes('Sample')
          ) {
            example = { before: input.value, after: result }
            break
          }
        }
      const action = evidence.parse({
        ...(example ? { example } : {}),
        control: describe(c),
        path,
        before: digest(view),
        after: digest(after),
        textChanged: view.text !== after.text,
        ...(view.path ? { sourcePage: view.path } : {}),
        ...(c.kind === 'link' ? { arrivedAt: after.path } : {}),
        ...effect,
        revealed: after.controls
          .filter((x) => !x.disabled && !view.controls.some((v) => v.key === x.key && !v.disabled))
          .map((x) => x.label),
      })
      return { before: view, after, action, opener: returned && focus?.origin?.control }
    } catch (e) {
      await b.check()
      if (e instanceof WebFailure && e.message === 'LIVE_WEB_UNVERIFIED') return 'no_effect'
      if (e instanceof WebFailure && e.message === 'LIVE_WEB_DENIED') return 'blocked'
      if (e instanceof WebFailure || (e instanceof Error && e.name === 'TimeoutError'))
        return 'unavailable'
      throw e
    }
  } catch (e) {
    if (e instanceof WebFailure && e.message === 'LIVE_WEB_DENIED') return 'blocked'
    throw e
  } finally {
    await b.close()
  }
}
function needsRow(control: Control, prior: Evidence) {
  return (
    control.family &&
    !prior.secondRow &&
    prior.path.at(-1)!.key !== control.key &&
    digest(describe(control)) === digest(prior.control)
  )
}

// A list may be empty on first load. When submitting a form creates a
// record, replay the form with different synthetic text in fresh copies.
// No button on the new record is assumed to have worked on the first.
function variant(path: Step[], finding: Finding): Step[] | undefined {
  const { before, after, action } = finding
  if (action.control.row || action.control.kind !== 'press') return
  const titles = after.controls.flatMap((c) =>
    c.row && !before.controls.some((p) => p.row === c.row) ? [c.row] : [],
  )
  if (!titles.length) return
  let changed = false
  const other = path.map((step) => {
    const c = before.controls.find((x) => x.key === step.key)
    if (
      c?.kind !== 'text' ||
      c.row ||
      typeof step.value !== 'string' ||
      !step.value ||
      !titles.some((t) => t.toLowerCase().includes(String(step.value).toLowerCase()))
    )
      return step
    const value = 'Violet'.padEnd(step.value.length, '2').slice(0, step.value.length)
    if (value === step.value || !valid(describe(c), value)) return step
    changed = true
    return { key: step.key, value }
  })
  // Keep the first item on screen for the second observation. This
  // distinguishes "delete this row" from "always delete the first row".
  return changed && path.length * 2 < MAX_PATH ? [...path, ...other] : undefined
}
function candidates(node: Node, known: Map<string, Evidence>) {
  const active = node.view.controls.filter((c) => !c.disabled)
  const jobs: Candidate[] = []
  const add = (control: Control, path: Step[]) => {
    const prior = known.get(control.family ?? control.key)
    if (!prior || needsRow(control, prior)) jobs.push({ control, path })
  }
  // A blank document often hides the effect of a button. Try supplying
  // representative inputs before testing it, then fall back to the bare press.
  const fill: Step[] = []
  for (const c of active) {
    if (c.kind === 'link') {
      add(c, [...node.path, { key: c.key }])
      continue
    }
    if (c.kind === 'press') continue
    const choices = samples(c)
    const first = choices[0]
    if (first) {
      add(c, [...node.path, first])
      // A choice can expose new controls without changing the rest of a form.
      if (c.kind === 'select')
        for (const alternate of choices.slice(1)) add(c, [...node.path, alternate])
      if (
        !c.row &&
        (node.view.dialog
          ? c.kind === 'text' || c.kind === 'number' || (!fill.length && c.kind === 'select')
          : ((c.kind === 'text' || c.kind === 'number') &&
              (c.value === '' || c.value === undefined)) ||
            (c.kind === 'select' && !c.options?.includes(String(c.value)))) &&
        node.path.length + fill.length < MAX_PATH - 1
      )
        fill.push(first)
    }
  }
  for (const c of active.filter((c) => c.kind === 'press')) {
    if (fill.length && !c.row) add(c, [...node.path, ...fill, { key: c.key }])
    add(c, [...node.path, { key: c.key }])
  }
  // Combined inputs can enable a previously disabled control, even when
  // neither individual probe has changed the set of accessible actions.
  if (fill.length > 1) {
    const c = active.find((c) => c.key === fill.at(-1)?.key)!
    jobs.push({ control: c, path: [...node.path, ...fill] })
  }
  return jobs
}
export async function learn(
  browser: Browser,
  target: Target,
  start: Surface,
  edit: boolean,
): Promise<Profile> {
  const initial = digest(start)
  const known = new Map<string, Evidence>()
  const seen = new Set([stateKey(start)])
  const queue: Node[] = edit ? [{ view: start, path: [] }] : []
  const rejected = new Map<string, Profile['skipped'][number]>()
  const attempted = new Set<string>()
  let limited = false
  function enqueue(view: Surface, path: Step[]) {
    const signature = stateKey(view)
    if (seen.has(signature)) return
    if (path.length >= MAX_PATH) {
      limited = true
      return
    }
    seen.add(signature)
    queue.push({ view, path })
  }
  async function repeat(path: Step[]) {
    const id = digest(path)
    if (attempted.has(id)) return 'unavailable' as const
    if (path.length > MAX_PATH || attempted.size === MAX_PROBES) {
      limited = true
      return 'unavailable' as const
    }
    attempted.add(id)
    const [a, b] = await Promise.all([
      trial(browser, target, initial, path),
      trial(browser, target, initial, path),
    ])
    if (typeof a !== 'string' && typeof b !== 'string' && digest(a.action) === digest(b.action))
      return a
    if (a === 'blocked' || b === 'blocked') return 'blocked' as const
    return a === b && typeof a === 'string' ? a : ('unstable' as const)
  }
  outer: while (queue.length) {
    const node = queue.shift()!
    const jobs = candidates(node, known)
    for (const { path, control: c, variant: alternate } of jobs) {
      const key = c.family ?? c.key
      const prior = known.get(key)
      if (prior && !alternate && (c.row ? !needsRow(c, prior) : path.at(-1)?.value === undefined))
        continue
      if (rejected.get(key)?.reason === 'blocked') continue
      if (attempted.has(digest(path))) continue
      if (attempted.size === MAX_PROBES) {
        limited = true
        break outer
      }
      const a = await repeat(path)
      if (typeof a === 'string') {
        if (!prior) rejected.set(key, { label: c.label, reason: a })
        continue
      }
      if (digest(a.action.control) !== digest(describe(c))) continue
      // A handler may open the right record but always save to the first.
      // Verify closing a modified dialog separately on another learned row.
      const opener = a.opener?.family && known.get(a.opener.family)
      if (!prior && opener && opener.secondRow) {
        const index = path.map((s) => s.key).lastIndexOf(a.opener!.key)
        const alternate =
          opener.path.at(-1)!.key === a.opener!.key ? opener.secondRow.path : opener.path
        const other = await repeat([...alternate, ...path.slice(index + 1)])
        if (
          typeof other === 'string' ||
          !other.opener ||
          other.opener.key === a.opener!.key ||
          other.action.dialogKey !== a.action.dialogKey ||
          other.action.dialogEffect !== a.action.dialogEffect ||
          digest(other.action.control) !== digest(a.action.control)
        ) {
          // Do not fall back to evidence from closing a pristine form.
          rejected.set(key, { label: c.label, reason: 'blocked' })
          continue
        }
        const { control, ...observation } = other.action
        a.action.secondDialog = observation
      }
      if (!prior) {
        known.set(key, a.action)
        rejected.delete(key)
        const second = variant(path, a)
        if (second) jobs.push({ control: c, path: second, variant: true })
      } else if (
        needsRow(c, prior) &&
        a.action.otherRows &&
        a.action.rowEffect === prior.rowEffect &&
        a.action.dialogEffect === prior.dialogEffect &&
        a.action.dialogKey === prior.dialogKey
      ) {
        const { control, ...observation } = a.action
        prior.secondRow = observation
      }
      enqueue(a.before, path.slice(0, -1))
      enqueue(a.after, path)
    }
  }
  const sidebar =
    edit && !limited && attempted.size < MAX_PROBES
      ? await learnDocuments(browser, target, start, known, attempted.size + 1 < MAX_PROBES)
      : undefined
  if (sidebar && !sidebar.evidence)
    rejected.set('documents', { label: 'Open document', reason: 'unavailable' })
  if (sidebar?.tried && !sidebar.evidence?.search)
    rejected.set('document-search', { label: 'Search documents', reason: 'unavailable' })
  return profile.parse({
    ...(sidebar?.evidence ? { documents: sidebar.evidence } : {}),
    resourceDigest: target.resourceDigest,
    initial,
    actions: [...known.values()],
    attempted: attempted.size + Number(!!sidebar) + Number(!!sidebar?.tried),
    views: seen.size,
    limited,
    skipped: [...rejected.values()],
  })
}
