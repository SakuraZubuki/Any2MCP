import { isDeepStrictEqual as equal } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { inspectDocuments, inspectMatches, type DocumentPanel } from './documents.js'
import {
  available,
  perform,
  settle,
  valid,
  type DocumentEvidence,
  type Evidence,
} from './explore-action.js'
import type { Surface } from './surface.js'
import { storageSample, verifyStorage } from './web-data.js'
import { digest, requireWeb, WebFailure, type Board } from './web-page.js'

type Search = NonNullable<DocumentEvidence['search']>

// One bounded transaction in the app. We compare the editor and storage
// both while filtered and after clearing. Never read records from storage.
export async function searchDocuments(
  b: Board,
  before: Surface,
  panel: DocumentPanel,
  field: Evidence,
  query: string,
) {
  const key = field.control.key
  const search = before.controls.find((c) => c.key === key)
  requireWeb(
    search &&
      search.value === '' &&
      available(search, field, before) &&
      valid(field.control, query),
    'DOCUMENT_SEARCH',
  )
  const baseline = await storageSample(b)
  async function type(view: Surface, value: string) {
    await perform(b, view, { key, value })
    // A filter can redraw on a timer. Reobserve after a quiet interval
    // and reject a change to anything but the value of this field.
    await wait(450)
    const now = await settle(b)
    requireWeb(
      equal(
        now.controls,
        before.controls.map((c) => (c.key === key ? { ...c, value } : c)),
      ) &&
        now.title === before.title &&
        !now.dialog &&
        !now.path,
      'DOCUMENT_SEARCH',
    )
    await verifyStorage(b, baseline)
    return now
  }
  const filtered = await type(before, query)
  const matches = await inspectMatches(b, filtered, panel, query)
  requireWeb(
    matches &&
      matches.length <= panel.titles.length &&
      new Set(matches).size === matches.length &&
      matches.every((t) => panel.titles.includes(t)),
    'DOCUMENT_SEARCH',
  )
  const after = await type(filtered, '')
  const restored = await inspectDocuments(b, after)
  requireWeb(
    restored &&
      restored.key === panel.key &&
      restored.active === panel.active &&
      equal(restored.titles, panel.titles) &&
      equal(before, after),
    'DOCUMENT_RESTORE',
  )
  return {
    matches,
    after,
    observation: {
      query,
      matches,
      before: digest(before),
      filtered: digest(filtered),
      restored: digest(after),
    },
  }
}

// Differentiate filtering by the title, the body, both rows and neither.
// These probes follow the existing two-document trial in the same isolated
// copy. A failed filter test must not invalidate verified navigation.
export async function proveSearch(
  b: Board,
  screen: Surface,
  panel: DocumentPanel,
  field: Evidence,
): Promise<Search | undefined> {
  const trials: Search['trials'] = []
  const samples: [string, string[]][] = [
    ['Cedar', ['Cedar']],
    ['18', ['Orchid']],
    ['Sample', panel.titles],
    ['Missing79', []],
  ]
  try {
    for (const [query, expected] of samples) {
      const { observation, after } = await searchDocuments(b, screen, panel, field, query)
      requireWeb(equal([...observation.matches].sort(), [...expected].sort()), 'DOCUMENT_SEARCH')
      trials.push(observation)
      screen = after
    }
    return { key: field.control.key, trials }
  } catch (e) {
    if (e instanceof WebFailure || (e instanceof Error && e.name === 'TimeoutError')) return
    throw e
  }
}
