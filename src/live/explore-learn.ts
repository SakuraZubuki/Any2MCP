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
  type Evidence,
  type Profile,
  type Step,
} from './explore-action.js'

type Target = Parameters<typeof board>[1]
type Node = { view: Surface; path: Step[] }
type Candidate = { path: Step[]; control: Control }
type Finding = { before: Surface; after: Surface; action: Evidence }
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
      for (const step of path.slice(0, -1)) view = await perform(b, view, step)
      const last = path.at(-1)!
      const c = view.controls.find((c) => c.key === last.key)
      if (!c || c.disabled) return 'unavailable'
      const after = await perform(b, view, last)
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
        revealed: after.controls
          .filter((x) => !x.disabled && !view.controls.some((v) => v.key === x.key && !v.disabled))
          .map((x) => x.label),
      })
      return { before: view, after, action }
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
function candidates(node: Node, known: Map<string, Evidence>) {
  const active = node.view.controls.filter((c) => !c.disabled)
  const jobs: Candidate[] = []
  const add = (control: Control, path: Step[]) => {
    if (!known.has(control.key)) jobs.push({ control, path })
  }
  // A blank document often hides the effect of a button. Try supplying
  // representative inputs before testing it, then fall back to the bare press.
  const fill: Step[] = []
  for (const c of active) {
    if (c.kind === 'press') continue
    const choices = samples(c)
    const first = choices[0]
    if (first) {
      add(c, [...node.path, first])
      // A choice can expose new controls without changing the rest of a form.
      if (c.kind === 'select')
        for (const alternate of choices.slice(1)) add(c, [...node.path, alternate])
      if (
        (c.kind === 'text' || c.kind === 'number') &&
        (c.value === '' || c.value === undefined) &&
        node.path.length + fill.length < MAX_PATH - 1
      )
        fill.push(first)
    }
  }
  for (const c of active.filter((c) => c.kind === 'press')) {
    if (fill.length) add(c, [...node.path, ...fill, { key: c.key }])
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
  outer: while (queue.length) {
    const node = queue.shift()!
    const jobs = candidates(node, known)
    for (const { path, control: c } of jobs) {
      if (known.has(c.key) && path.at(-1)?.value === undefined) continue
      if (rejected.get(c.key)?.reason === 'blocked') continue
      const id = digest(path)
      if (attempted.has(id)) continue
      if (attempted.size === MAX_PROBES) {
        limited = true
        break outer
      }
      attempted.add(id)
      const [a, b] = await Promise.all([
        trial(browser, target, initial, path),
        trial(browser, target, initial, path),
      ])
      if (typeof a === 'string' || typeof b === 'string' || digest(a.action) !== digest(b.action)) {
        const reason =
          a === 'blocked' || b === 'blocked'
            ? 'blocked'
            : a === b && typeof a === 'string'
              ? a
              : 'unstable'
        if (!known.has(c.key)) rejected.set(c.key, { label: c.label, reason })
        continue
      }
      if (!known.has(c.key)) {
        known.set(c.key, a.action)
        rejected.delete(c.key)
      }
      enqueue(a.before, path.slice(0, -1))
      enqueue(a.after, path)
    }
  }
  return profile.parse({
    resourceDigest: target.resourceDigest,
    initial,
    actions: [...known.values()],
    attempted: attempted.size,
    views: seen.size,
    limited,
    skipped: [...rejected.values()],
  })
}
