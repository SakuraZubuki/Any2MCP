import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { digest } from '../generate/project.js'
import { inspect, type Candidate } from './desktop.js'
import { isBlankEditor } from './desktop-editor-suggest.js'
import {
  control,
  ensureDesktop as check,
  type DesktopControl,
  type DesktopView,
} from './desktop-host.js'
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
const draft = 'New Document'
// The draft title strips punctuation and shortens long text. Admit only
// values whose complete projection was verified, with no truncation.
export const draftValue = z
  .string()
  .min(1)
  .max(100)
  .regex(/^(?:[\p{L}\p{Nd}]+(?:[ \n][\p{L}\p{Nd}]+)*|#[0-9a-fA-F]{6})$/u)
  .refine((value) => suitableForTrial(value.replaceAll('\n', ' '), 'read'))
const auxiliary = z.strictObject({
  fields: z
    .array(z.strictObject({ name: z.string(), title: z.string() }))
    .min(1)
    .max(4),
  statusLines: z.int().min(1).max(4),
  sample: z.literal(twoLines),
})
const header = z.strictObject({
  title: z.string().max(96),
  caption: z.union([
    z.literal(draft),
    z.string().regex(/^Untitled(?: Document)?(?: [1-9][0-9]{0,2})?$/),
  ]),
  buttons: z.array(control).min(2).max(12),
})
const guardedHeader = z.strictObject({
  fields: z.tuple([]),
  statusLines: z.literal(1),
  sample: z.literal(twoLines),
  header,
})
export type DocumentGuard =
  (z.infer<typeof auxiliary> & { header?: never }) | z.infer<typeof guardedHeader>
const guardSchema: z.ZodType<DocumentGuard> = z.union([auxiliary, guardedHeader])
const candidatesSchema = z.array(windowCandidate).min(2).max(13)
const windowButton = /^(?:Minimize|Maximize|Restore|Close)$/
const documentButton = /^(?:New|New Document|Open|Save|Save As|Undo|Redo|Find)$/

export function isDraft(guard?: DocumentGuard) {
  return guard?.header?.caption === draft
}

// A blank draft and the passive strip occupy separate siblings of the
// same container. Require the complete button sequence and a single group.
function draftLayout(body: DesktopControl, buttons: DesktopControl[]) {
  const labels = ['New Tab', 'Document Properties', 'Minimize', 'Maximize', 'Close']
  if (buttons.length !== labels.length) return false
  const split = body.path.findIndex((n, i) => buttons[0]!.path[i] !== n)
  const parent = body.path.slice(0, split)
  const chrome = buttons[2]!.path.slice(0, -1)
  function follows(path: number[], previous: number[]) {
    const i = path.findIndex((n, j) => n !== previous[j])
    return i >= 0 && i < previous.length && path[i]! > previous[i]!
  }
  return (
    body.role === 'TEXT' &&
    body.label === 'Document' &&
    same(body.groups, [draft]) &&
    split >= 0 &&
    body.path[split] === 0 &&
    buttons.every(
      (c, i) =>
        c.kind === 'press' &&
        c.disabled &&
        !c.groups &&
        !c.identifier &&
        c.label === labels[i] &&
        (i === 1 ? c.role === 'TOGGLE_BUTTON' && c.value === false : c.role === 'BUTTON') &&
        same(c.path.slice(0, split + 1), [...parent, 1]) &&
        c.path.length > split + 1 &&
        (i < 2 || (same(c.path.slice(0, -1), chrome) && c.path.at(-1) === i - 2)) &&
        (!i || follows(c.path, buttons[i - 1]!.path)),
    )
  )
}

function draftView(h: z.infer<typeof header>, body: DesktopControl, value = ''): DesktopView {
  const caption = value ? value.replace(/^#/, '').replaceAll('\n', ' ') : draft
  return {
    title: caption + h.title.slice(draft.length),
    lines: value ? ['•', caption, 'Draft'] : [draft],
    controls: [{ ...body, groups: [caption], value }, ...h.buttons],
  }
}

// Never resolve a general control by position. Only this one approved
// editor can change its group, and only with an exact whole-window match.
export function draftTarget(
  view: DesktopView,
  original: Candidate['control'],
  guard: DocumentGuard,
) {
  const body = view.controls[0]
  if (
    !guard.header ||
    !isDraft(guard) ||
    !body ||
    typeof body.value !== 'string' ||
    (body.value !== '' && !draftValue.safeParse(body.value).success)
  )
    return
  const blank = { ...original, disabled: false, value: '' }
  if (
    original.kind === 'multiline' &&
    draftLayout(blank, guard.header.buttons) &&
    same(view, draftView(guard.header, blank, body.value))
  )
    return body
}

// Duplicate menu buttons are deliberately absent from inspect(). Keep the
// full passive strip in the guard so every window stamp can be reconstructed.
function rebuildHeader(candidates: Candidate[], raw: unknown) {
  const h = header.safeParse(raw)
  const parsed = candidatesSchema.safeParse(candidates)
  if (!h.success || !parsed.success) return
  const { title, caption, buttons } = h.data
  const grouped = caption === draft
  const prefix = caption + (grouped ? ' (Draft)' : '') + ' - '
  const doc = parsed.data.at(grouped ? 0 : -1)!
  const body = control.safeParse({ ...doc.control, disabled: false, value: '' })
  if (
    !title.startsWith(prefix) ||
    !/^[A-Za-z][A-Za-z0-9]*(?: [A-Za-z][A-Za-z0-9]*){0,2}$/.test(title.slice(prefix.length)) ||
    !suitableForTrial(title) ||
    !body.success ||
    body.data.kind !== 'multiline' ||
    !['TEXT', 'ENTRY'].includes(body.data.role) ||
    body.data.identifier ||
    !body.data.path.length
  )
    return
  const blank = body.data
  const guard: DocumentGuard = { fields: [], statusLines: 1, sample: twoLines, header: h.data }
  if (grouped) {
    if (!draftLayout(blank, buttons)) return
    const view = (value = '') => draftView(h.data, blank, value)
    if (!same(inspect(view()), candidates)) return
    return { doc, guard, view }
  }
  if (
    blank.groups ||
    !isBlankEditor(blank) ||
    !buttons.some((c) => windowButton.test(c.label)) ||
    !buttons.some((c) => documentButton.test(c.label))
  )
    return
  const root = buttons[0]!.path[0]
  if (root === body.data.path[0]) return
  const seen = new Set<string>()
  for (const c of buttons) {
    if (
      c.kind !== 'press' ||
      c.identifier ||
      c.groups ||
      c.path.length < 2 ||
      c.path[0] !== root ||
      buttons.some((other) => other !== c && c.path.every((part, i) => other.path[i] === part))
    )
      return
    if (c.label === 'Menu') {
      if (c.role !== 'TOGGLE_BUTTON' || c.value !== false) return
    } else {
      if (
        !['BUTTON', 'PUSH_BUTTON'].includes(c.role) ||
        !(windowButton.test(c.label) || documentButton.test(c.label)) ||
        seen.has(c.label)
      )
        return
      seen.add(c.label)
    }
  }
  const view = (value = '') => ({
    title: (value ? '*' : '') + title,
    lines: [(value ? '*' : '') + caption],
    controls: [...buttons, { ...blank, value }],
  })
  if (!same(inspect(view()), candidates)) return
  return { doc, guard, view }
}

export function headerGuard(
  candidates: Candidate[],
  header: unknown,
  initial?: string,
): DocumentGuard | undefined {
  const restored = rebuildHeader(candidates, header)
  if (restored && (initial === undefined || stamp(restored.view()) === initial))
    return restored.guard
}

// Only the blank editor is an action. A passive title bar has to mirror the
// draft exactly. Empty auxiliary fields instead require a testable line count.
export function guardedEditor(
  view: DesktopView,
): { doc: Candidate; guard: DocumentGuard } | undefined {
  const { controls, lines } = view
  if (controls.some((c) => c.kind === 'press')) {
    const restored = rebuildHeader(inspect(view), {
      title: view.title,
      caption: lines[0],
      buttons: controls[0]?.kind === 'multiline' ? controls.slice(1) : controls.slice(0, -1),
    })
    if (restored && same(view, restored.view())) return { doc: restored.doc, guard: restored.guard }
    return
  }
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
  status: z.union([statusProof, z.strictObject({ header: z.literal(true) })]),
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
      candidates: candidatesSchema,
      trials: z.tuple([documentTrial]),
      documentEvidence: evidence,
    })
    .safeParse(identity)
  check(parsed.success && identity.menus === undefined, 'DOCUMENT_PROOF')
  const { initial, candidates, trials, documentEvidence } = parsed.data
  const { guard, second, status } = documentEvidence
  check(
    trials[0].name === name &&
      initial === trials[0].before &&
      new Set([initial, trials[0].after, second]).size === 3 &&
      Boolean(guard.header) === Object.hasOwn(status, 'header'),
    'DOCUMENT_PROOF',
  )
  if (guard.header) {
    const restored = rebuildHeader(candidates, guard.header)
    check(
      restored?.doc.name === name &&
        initial === stamp(restored.view()) &&
        trials[0].after === stamp(restored.view(documentSample)) &&
        second === stamp(restored.view(twoLines)),
      'DOCUMENT_PROOF',
    )
    return { trials, documentEvidence }
  }
  const view = {
    title: '',
    lines: Array<string>(guard.statusLines).fill('status'),
    controls: candidates.map((c) => ({ ...c.control, disabled: false, value: '' })),
  }
  const editor = guardedEditor(view)
  check(
    editor?.doc.name === name && same(editor.guard, guard) && same(inspect(view), candidates),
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
  const grouped = isDraft(guard)
  check(
    doc && b.actions.length === 1 && (grouped ? doc === start.controls[0] : isBlankEditor(doc)),
    'DOCUMENT_SCOPE',
  )
  if (guard.header || start.controls.some((c) => c.kind === 'press')) {
    const editor = guardedEditor(start)
    check(editor?.doc.name === name && same(editor.guard, guard), 'DOCUMENT_SCOPE')
  }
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
    if (grouped && guard.header) {
      check(
        draftValue.safeParse(value).success &&
          same(after, draftView(guard.header, body, value)) &&
          same(await b.read(), after),
        'DOCUMENT_READBACK',
      )
      return
    }
    const controls = start.controls.slice()
    controls[index] = { ...body, value }
    check(
      after.title === '*' + start.title &&
        after.lines.length === guard.statusLines &&
        (!guard.header || after.lines[0] === '*' + guard.header.caption) &&
        after.menus === undefined &&
        same(after.controls, controls) &&
        same(await b.read(), after),
      'DOCUMENT_READBACK',
    )
  }
  async function trialWrite(before: DesktopView, value: string) {
    const target = b.locate(before, 0)
    check(
      target &&
        (!guard.header || target === before.controls[index]) &&
        same(before, await b.read()),
      'DOCUMENT_READBACK',
    )
    const { after, applied } = await b.perform(before, target, value)
    check(applied, 'DOCUMENT_READBACK')
    await observe(after, value)
    return after
  }
  async function sample(blank: DesktopView) {
    check(same(blank, start), 'TRIAL_RESET')
    const first = await trialWrite(blank, documentSample)
    const second = await trialWrite(first, twoLines)
    const status = guard.header
      ? { header: true as const }
      : learnDocumentStatus(first.lines, second.lines)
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
      const { status } = proof.documentEvidence
      if (!('header' in status)) verifyDocumentStatus(status, after.lines, value)
      current = after
    },
  }
}
