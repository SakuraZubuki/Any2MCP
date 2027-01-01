import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { digest } from '../generate/project.js'
import { inspect } from './desktop.js'
import { isBlankEditor } from './desktop-editor-suggest.js'
import { ensureDesktop as check, type DesktopView } from './desktop-host.js'
import {
  learnDocumentStatus,
  statusProof,
  verifyDocumentStatus,
} from './desktop-document-status.js'
import { windowCandidate } from './desktop-suggestions.js'
import { suitableForTrial } from './desktop-task-suggest.js'
import type { TaskBinding } from './desktop-task.js'
import { hash } from './local.js'

export const documentSample = 'A2m Sample'
const twoLines = documentSample + '\nLine 2'
const stamp = (v: DesktopView) => hash(JSON.stringify(v))
const guardSchema = z.strictObject({
  fields: z
    .array(z.strictObject({ name: z.string(), title: z.string() }))
    .min(1)
    .max(4),
  statusLines: z.int().min(1).max(4),
  sample: z.literal(twoLines),
})
export type DocumentGuard = z.infer<typeof guardSchema>

// A second empty field is never an action. Require a complete, unambiguous
// inventory and a status area whose line counter we can test after approval.
export function guardedEditor(view: DesktopView) {
  const { controls, lines } = view
  if (
    view.menus !== undefined ||
    controls.length < 2 ||
    controls.length > 5 ||
    lines.length < 1 ||
    lines.length > 4 ||
    lines.some((s) => !s.trim()) ||
    new Set(controls.map((c) => JSON.stringify(c.path))).size !== controls.length
  )
    return
  const candidates = inspect(view)
  if (candidates.length !== controls.length) return
  const doc = candidates.find((c) => c.control.kind === 'multiline')
  if (!doc || !isBlankEditor(controls[candidates.indexOf(doc)]!)) return
  const fields = []
  for (const [i, candidate] of candidates.entries()) {
    if (candidate === doc) continue
    const c = controls[i]!
    if (
      c.kind !== 'text' ||
      !['TEXT', 'ENTRY'].includes(c.role) ||
      c.disabled ||
      c.value !== '' ||
      c.selected !== undefined ||
      !suitableForTrial(candidate.title, 'read') ||
      !suitableForTrial(c.identifier, 'read')
    )
      return
    fields.push({ name: candidate.name, title: candidate.title })
  }
  return { doc, guard: { fields, statusLines: lines.length, sample: twoLines } }
}

const evidence = z.strictObject({
  guard: guardSchema,
  repeats: z.literal(2),
  second: digest,
  status: statusProof,
})
export const documentTrial = z.strictObject({
  name: z.string(),
  sample: z.literal(documentSample),
  before: digest,
  after: digest,
  changed: z.literal(true),
  revealed: z.tuple([]),
})

// A plain single-field service never grants permission to use a multi-field
// window. Check the proof both offline during composition and on reconnect.
export function documentProof(identity: Record<string, unknown>, name: string) {
  const parsed = z
    .object({
      initial: digest,
      candidates: z.array(windowCandidate).min(2).max(5),
      trials: z.tuple([documentTrial]),
      documentEvidence: evidence,
    })
    .safeParse(identity)
  check(parsed.success && identity.menus === undefined, 'DOCUMENT_PROOF')
  const { initial, candidates, trials, documentEvidence } = parsed.data
  const { guard, second } = documentEvidence
  const view = {
    title: '',
    lines: Array<string>(guard.statusLines).fill('status'),
    controls: candidates.map((c) => ({ ...c.control, disabled: false, value: '' })),
  }
  const editor = guardedEditor(view)
  check(
    editor?.doc.name === name &&
      same(editor.guard, guard) &&
      same(inspect(view), candidates) &&
      trials[0].name === name &&
      initial === trials[0].before &&
      new Set([initial, trials[0].after, second]).size === 3,
    'DOCUMENT_PROOF',
  )
  return { trials, documentEvidence }
}

export async function learnGuardedDocument(
  b: TaskBinding,
  guard: DocumentGuard,
  expected?: Record<string, unknown>,
) {
  const { start } = b
  const name = b.actions[0]!
  const doc = b.locate(start, 0)
  check(doc && b.actions.length === 1 && isBlankEditor(doc), 'DOCUMENT_SCOPE')
  const index = start.controls.indexOf(doc)
  check(
    index >= 0 &&
      (!expected ||
        (expected.initial === stamp(start) && same(expected.candidates, inspect(start)))),
    'DOCUMENT_PROOF',
  )
  const body = doc
  let current = start
  async function observe(after: DesktopView, value: string) {
    const controls = start.controls.slice()
    controls[index] = { ...body, value }
    check(
      after.title === '*' + start.title &&
        after.lines.length === guard.statusLines &&
        after.menus === undefined &&
        same(after.controls, controls) &&
        same(await b.read(), after),
      'DOCUMENT_READBACK',
    )
  }
  async function trialWrite(before: DesktopView, value: string) {
    const target = b.locate(before, 0)
    check(target && same(before, await b.read()), 'DOCUMENT_READBACK')
    const { after, applied } = await b.perform(before, target, value)
    check(applied, 'DOCUMENT_READBACK')
    await observe(after, value)
    return after
  }
  async function sample(blank: DesktopView) {
    check(same(blank, start), 'TRIAL_RESET')
    const first = await trialWrite(blank, documentSample)
    const second = await trialWrite(first, twoLines)
    const status = learnDocumentStatus(first.lines, second.lines)
    return {
      trials: [
        {
          name,
          sample: documentSample,
          before: stamp(blank),
          after: stamp(first),
          changed: true,
          revealed: [],
        },
      ],
      documentEvidence: { guard, repeats: 2, second: stamp(second), status },
    }
  }
  const proof = expected ? documentProof(expected, name) : await sample(start)
  check(same(guard, proof.documentEvidence.guard), 'DOCUMENT_PROOF')
  if (!expected) {
    check(same(proof, await sample(await b.next())), 'TRIAL_CHANGED')
    check(same(start, await b.next()), 'TRIAL_RESET')
  }
  return {
    ...proof,
    verify(view: DesktopView) {
      check(same(view, current), 'DOCUMENT_READBACK')
    },
    async commit(after: DesktopView, value: unknown) {
      check(typeof value === 'string', 'DOCUMENT_READBACK')
      await observe(after, value)
      verifyDocumentStatus(proof.documentEvidence.status, after.lines, value)
      current = after
    },
  }
}
