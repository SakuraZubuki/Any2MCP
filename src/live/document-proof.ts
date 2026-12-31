import { proveSearch } from './document-search.js'
import type { Browser } from 'playwright-core'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual as equal } from 'node:util'
import { board, digest, requireWeb, WebFailure, type Board } from './web-page.js'
import { inspectDocuments, selectDocument, type DocumentPanel } from './documents.js'
import {
  perform,
  settle,
  type DocumentEvidence,
  type Evidence,
  type Step,
} from './explore-action.js'
import type { Surface } from './surface.js'
import { storageSample, verifyStorage } from './web-data.js'

type Target = Parameters<typeof board>[1]
type PanelKeys = Pick<DocumentEvidence, 'key' | 'titleKey' | 'bodyKey'>

function validPanel(panel: DocumentPanel, expected: PanelKeys) {
  return (
    panel.key === expected.key &&
    panel.titleKey === expected.titleKey &&
    panel.bodyKey === expected.bodyKey
  )
}

// A debounced sidebar can lag behind a freshly changed input. Never infer a
// title from the new field alone, and never repeat an operation during a wait.
export async function readPanel(b: Board, view: Surface, expected?: PanelKeys) {
  if (
    expected &&
    !view.controls.some((c) => c.key === expected.titleKey || c.key === expected.bodyKey)
  )
    return
  const end = Date.now() + 1400
  let current = view
  for (;;) {
    const panel = await inspectDocuments(b, current)
    if (panel) {
      requireWeb(!expected || validPanel(panel, expected), 'DOCUMENT_PANEL')
      return panel
    }
    requireWeb(Date.now() < end, 'DOCUMENT_PANEL')
    await wait(80)
    current = await settle(b)
    requireWeb(equal(view.controls, current.controls), 'DOCUMENT_PANEL')
  }
}

// A preview may be rebuilt after the editor has already accepted the text.
// Take another observation outside the short control-settling interval,
// before locating a different card. An edit is never automatically repeated.
export async function settleBody(b: Board, after: Surface) {
  await wait(700)
  const current = await settle(b)
  requireWeb(equal(after.controls, current.controls), 'DOCUMENT_BODY')
  return current
}

async function probe(
  browser: Browser,
  target: Target,
  initial: string,
  createKey: string,
  known: Map<string, Evidence>,
  trySearch: boolean,
) {
  const b = await board(browser, target)
  try {
    let screen = await settle(b)
    requireWeb(digest(screen) === initial, 'UNSTABLE')
    async function act(key: string, value?: string) {
      screen = (await perform(b, screen, { key, value })).after
    }
    if (!screen.controls.some((c) => c.multiline && !c.disabled)) await act(createKey)
    const first = await inspectDocuments(b, screen)
    requireWeb(first && first.titles.length === 1, 'DOCUMENT_PANEL')
    const { titleKey, bodyKey, key } = first
    requireWeb(
      known.get(titleKey)?.control.kind === 'text' && known.get(bodyKey)?.control.multiline,
      'DOCUMENT_PANEL',
    )
    const samples = [
      ['Orchid', 'Sample 18'],
      ['Cedar', 'Sample 42'],
    ] as const
    const trials: DocumentEvidence['trials'] = []
    let panel = first,
      draft = first.active
    for (const [name, body] of samples) {
      await act(titleKey, name)
      panel = (await readPanel(b, screen, first))!
      requireWeb(panel?.active === name, 'DOCUMENT_PANEL')
      await act(bodyKey, body)
      screen = await settleBody(b, screen)
      if (name === samples[0][0]) {
        await act(createKey)
        panel = (await readPanel(b, screen, first))!
        requireWeb(
          panel?.titles.length === 2 && panel.active !== name && panel.titles.includes(name),
          'DOCUMENT_PANEL',
        )
        draft = panel.active
      }
    }
    panel = (await readPanel(b, screen, first))!
    requireWeb(panel && panel.titles.length === 2, 'DOCUMENT_PANEL')
    for (const [title, body] of samples) {
      const saved = await storageSample(b)
      const before = digest(panel),
        from = panel.active
      const observed = await selectDocument(b, await settle(b), panel, title)
      await verifyStorage(b, saved)
      screen = observed.after
      panel = observed.panel
      requireWeb(
        screen.controls.some((c) => c.key === bodyKey && c.value === body),
        'DOCUMENT_SWITCH',
      )
      trials.push({ from, to: title, before, after: digest(panel), body: digest(body) })
    }
    const filter =
      trySearch &&
      screen.controls.find(
        (c) =>
          c.kind === 'text' &&
          c.key !== titleKey &&
          c.key !== bodyKey &&
          !c.disabled &&
          !c.row &&
          c.value === '',
      )
    const field = filter && known.get(filter.key)
    const search = field ? await proveSearch(b, screen, panel, field) : undefined
    return {
      tried: !!field,
      search,
      navigation: {
        key,
        titleKey,
        bodyKey,
        createKey,
        ...(draft === first.active ? { draft } : {}),
        trials,
      },
    }
  } catch (e) {
    if (e instanceof WebFailure || (e instanceof Error && e.name === 'TimeoutError')) return
    throw e
  } finally {
    await b.close()
  }
}

// Reserve one paired navigation probe (at most eight actions) and, when
// available, one paired search probe with four type/restore pairs.
export async function learnDocuments(
  browser: Browser,
  target: Target,
  start: Surface,
  known: Map<string, Evidence>,
  trySearch: boolean,
) {
  const actions = [...known.values()]
  if (
    start.path ||
    start.dialog ||
    !actions.some((a) => a.control.multiline) ||
    !actions.some((a) => a.control.kind === 'text' && !a.control.multiline)
  )
    return
  const create = actions.filter(
    ({ control: c, revealed }) =>
      c.kind === 'press' &&
      !c.row &&
      !c.submit &&
      start.controls.some((x) => x.key === c.key && !x.disabled) &&
      (revealed.length >= 2 || /\b(new|add|create|insert)\b|新增|新建|添加|创建/iu.test(c.label)),
  )
  if (create.length !== 1) return
  const run = () => probe(browser, target, digest(start), create[0]!.control.key, known, trySearch)
  const [a, b] = await Promise.all([run(), run()])
  const tried = !!(a?.tried || b?.tried)
  if (!a || !b || !equal(a.navigation, b.navigation)) return { tried }
  const search = equal(a.search, b.search) ? a.search : undefined
  return { tried, evidence: { ...a.navigation, ...(search ? { search } : {}) } }
}

export function rejectedEdit(
  e: DocumentEvidence,
  panel: DocumentPanel | undefined,
  key: string,
  document: unknown,
  value: Step['value'],
) {
  if (key === e.createKey) {
    if (panel && (panel.titles.length >= 32 || (e.draft && panel.titles.includes(e.draft))))
      return 'Name the existing draft first or check the list size.'
    return
  }
  if (!panel || ((document !== undefined || panel.titles.length > 1) && document !== panel.active))
    return 'Use the exact active document title. Open the requested document first.'
  if (
    key === e.titleKey &&
    (typeof value !== 'string' ||
      !value ||
      value !== value.trim() ||
      value.length > 120 ||
      /[\\/]/.test(value) ||
      value === '.' ||
      value === '..' ||
      /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value) ||
      panel.titles.some((t) => t !== panel.active && t.normalize('NFC') === value.normalize('NFC')))
  )
    return 'Use a distinct, non-empty document title of up to 120 characters.'
}

export function verifyEdit(
  e: DocumentEvidence,
  prior: DocumentPanel | undefined,
  next: DocumentPanel | undefined,
  key: string,
  value: Step['value'],
  remove: boolean,
) {
  const titles = prior?.titles ?? []
  let expected: string[]
  if (key === e.createKey) {
    requireWeb(
      next && !titles.includes(next.active) && (!e.draft || next.active === e.draft),
      'DOCUMENT_CREATE',
    )
    expected = [...titles, next.active]
  } else {
    requireWeb(prior, 'DOCUMENT_PANEL')
    const others = titles.filter((t) => t !== prior.active)
    if (remove) expected = others
    else {
      const active = key === e.titleKey ? String(value) : prior.active
      requireWeb(next?.active === active, 'DOCUMENT_TARGET')
      expected = [...others, active]
    }
  }
  requireWeb(equal(expected.sort(), [...(next?.titles ?? [])].sort()), 'DOCUMENT_TARGET')
}
