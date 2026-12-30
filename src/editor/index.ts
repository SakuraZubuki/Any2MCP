import { z } from 'zod'
import { identifier } from '../primitives.js'
import { commands } from './bridge.js'
import { bridgeDigest, installation, session } from './host.js'

const sha = z.string().regex(/^[a-f0-9]{64}$/)
const text = (min: 0 | 1) =>
  z
    .string()
    .min(min)
    .max(4096)
    .refine((s) => !/[\r\0]/.test(s) && Buffer.from(s).toString() === s)
const field = (min: 0 | 1) =>
  z.strictObject({ name: z.literal('text'), min: z.literal(min), max: z.literal(4096) })
const available = z.array(z.boolean()).length(commands.length)
const command = z.enum(commands)
const identity = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  programDigest: sha,
  bridgeDigest: sha,
})
export const editorContract = identity
  .extend({
    provider: z.literal('editor'),
    operation: identifier,
    command,
    available,
    candidates: z.int().min(1).max(commands.length),
    training: z.int().min(2).max(7),
    heldOut: z.literal(1),
    inputs: z.tuple([field(1)]),
    outputs: z.tuple([field(0)]),
  })
  .refine(
    (c) =>
      c.available[commands.indexOf(c.command)] &&
      c.available.filter(Boolean).length === c.candidates,
  )
export type EditorContract = z.infer<typeof editorContract>

export function isEditorIdentity(name: string, contract: EditorContract) {
  return editorContract.safeParse(contract).success && name === contract.operation
}
export function describeEditor(c: EditorContract) {
  return (
    'Run the verified VS Code ' +
    command.parse(c.command) +
    ' action in a temporary test window on unsaved plain text. Use LF line breaks.'
  )
}

const examples = z
  .array(z.strictObject({ input: text(1), output: text(0) }))
  .min(3)
  .max(8)
  .refine(
    (items) =>
      new Set(items.map((s) => s.input)).size === items.length &&
      new Set(items.slice(0, -1).map((s) => s.output)).size >= 2 &&
      items.slice(0, -1).some((s) => s.input !== s.output),
  )
const index = z
  .int()
  .min(0)
  .max(commands.length - 1)
const report = z.strictObject({ available, index, result: text(0) })
const failures = z.strictObject({
  error: z.enum(['EDITOR_CHANGED', 'EDITOR_NO_MATCH', 'EDITOR_AMBIGUOUS', 'EDITOR_DOCUMENT']),
})
function rejectFailure(raw: unknown) {
  const failed = failures.safeParse(raw)
  if (failed.success) throw new Error(failed.data.error)
}
export function checkedSelection(raw: unknown, count: number, expected: string) {
  rejectFailure(raw)
  const checked = report
    .extend({ rounds: z.array(z.array(index).min(1).max(commands.length)).length(count) })
    .safeParse(raw)
  if (!checked.success) throw new Error('EDITOR_RESPONSE')
  const evidence = checked.data
  let prior = evidence.available.flatMap((ok, i) => (ok ? [i] : []))
  for (const round of evidence.rounds) {
    if (round.some((id, i) => !prior.includes(id) || (i > 0 && round[i - 1]! >= id)))
      throw new Error('EDITOR_RESPONSE')
    prior = round
  }
  if (prior.length !== 1 || prior[0] !== evidence.index) throw new Error('EDITOR_AMBIGUOUS')
  if (evidence.result !== expected) throw new Error('EDITOR_HOLDOUT_FAILED')
  return {
    command: commands[evidence.index]!,
    available: evidence.available,
    candidates: evidence.available.filter(Boolean).length,
  }
}

export async function learnEditor(name: string, raw: unknown) {
  const checked = examples.safeParse(raw)
  if (!identifier.safeParse(name).success || !checked.success) throw new Error('EDITOR_EXAMPLES')
  const training = checked.data.slice(0, -1),
    heldOut = checked.data.at(-1)!
  const app = await installation()
  const evidence = await session(app, {
    mode: 'learn',
    version: app.version,
    training,
    holdout: heldOut.input,
  }).catch((e) => {
    throw new Error(
      e instanceof Error && /^EDITOR_[A-Z_]+$/.test(e.message) ? e.message : 'EDITOR_FAILED',
    )
  })
  const selected = checkedSelection(evidence, training.length, heldOut.output)
  const contract = editorContract.parse({
    version: app.version,
    programDigest: app.programDigest,
    bridgeDigest,
    provider: 'editor',
    operation: name,
    ...selected,
    training: training.length,
    heldOut: 1,
    inputs: [{ name: 'text', min: 1, max: 4096 }],
    outputs: [{ name: 'text', min: 0, max: 4096 }],
  })
  return { name, contract }
}

export async function runEditor(
  contract: EditorContract,
  args: Record<string, string>,
): Promise<Record<string, string>> {
  const { ExecutionFailure } = await import('../browser.js')
  const parsed = editorContract.safeParse(contract)
  const request = z.strictObject({ text: text(1) }).safeParse(args)
  if (!parsed.success) throw new ExecutionFailure('EDITOR_CONTRACT')
  if (!request.success) throw new ExecutionFailure('EDITOR_INPUT')
  const c = parsed.data
  const app = await installation().catch(() => null)
  if (
    !app ||
    app.version !== c.version ||
    app.programDigest !== c.programDigest ||
    bridgeDigest !== c.bridgeDigest
  )
    throw new ExecutionFailure('EDITOR_CHANGED')
  try {
    const selected = commands.indexOf(c.command)
    const raw = await session(app, {
      mode: 'run',
      version: c.version,
      index: selected,
      available: c.available,
      input: request.data.text,
    })
    rejectFailure(raw)
    const observed = report.safeParse(raw)
    if (
      !observed.success ||
      observed.data.index !== selected ||
      observed.data.available.some((v, i) => v !== c.available[i])
    )
      throw new Error('EDITOR_RESPONSE')
    return { text: observed.data.result }
  } catch (e) {
    throw new ExecutionFailure(
      e instanceof Error && /^EDITOR_[A-Z_]+$/.test(e.message) ? e.message : 'EDITOR_FAILED',
    )
  }
}
