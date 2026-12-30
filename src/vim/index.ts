import { z } from 'zod'
import { identifier } from '../primitives.js'
import { bridgeDigest, commands, withVim, type Command, type Environment } from './engine.js'

const sha = z.string().regex(/^[a-f0-9]{64}$/)
const text = (min: 0 | 1) =>
  z
    .string()
    .min(min)
    .max(4096)
    .refine((s) => !/[\x00-\x08\x0b-\x1f\x7f]/.test(s) && Buffer.from(s).toString() === s)
const field = (min: 0 | 1) =>
  z.strictObject({ name: z.literal('text'), min: z.literal(min), max: z.literal(4096) })
const samples = z
  .array(z.strictObject({ input: text(1), output: text(0) }))
  .min(3)
  .max(8)
  .refine((all) => {
    const training = all.slice(0, -1)
    return (
      new Set(all.map((s) => s.input)).size === all.length &&
      new Set(training.map((s) => s.output)).size >= 2 &&
      training.some((s) => s.output !== s.input)
    )
  })
const action = z.enum(commands)
export const vimContract = z
  .strictObject({
    provider: z.literal('vim'),
    operation: identifier,
    command: action,
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    programDigest: sha,
    bridgeDigest: sha,
    available: z.array(z.boolean()).length(commands.length),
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
export type VimContract = z.infer<typeof vimContract>

export function isVimIdentity(name: string, c: VimContract) {
  return vimContract.safeParse(c).success && c.operation === name
}
export function describeVim(c: VimContract) {
  return (
    'Apply ' +
    action.parse(c.command) +
    ' in an isolated Vim buffer. Input and output are plain text with LF line breaks.'
  )
}

function failure(err: unknown) {
  return err instanceof Error && /^VIM_[A-Z_]+$/.test(err.message) ? err.message : 'VIM_FAILED'
}

async function select(app: Environment, examples: z.infer<typeof samples>) {
  const training = examples.slice(0, -1)
  let remaining = commands.filter((_, i) => app.available[i])
  const candidates = remaining.length
  for (const { input, output } of training) {
    const kept: Command[] = []
    for (const command of remaining) {
      try {
        if ((await app.apply(command, input)) === output) kept.push(command)
      } catch (e) {
        // A result beyond the public text bound cannot match a validated sample.
        if (failure(e) !== 'VIM_OUTPUT') throw e
      }
    }
    if (!kept.length) throw new Error('VIM_NO_MATCH')
    remaining = kept
  }
  if (remaining.length !== 1) throw new Error('VIM_AMBIGUOUS')
  // The final example is never available to resolve a tie.
  const command = remaining[0]!,
    last = examples.at(-1)!
  if ((await app.apply(command, last.input)) !== last.output) throw new Error('VIM_HOLDOUT_FAILED')
  return { command, candidates, training: training.length, heldOut: 1 }
}

export async function learnVim(name: string, raw: unknown) {
  const examples = samples.safeParse(raw)
  if (!identifier.safeParse(name).success || !examples.success) throw new Error('VIM_EXAMPLES')
  try {
    const contract = await withVim(async (app) => {
      const selected = await select(app, examples.data)
      return vimContract.parse({
        provider: 'vim',
        operation: name,
        version: app.version,
        programDigest: app.programDigest,
        bridgeDigest,
        available: app.available,
        ...selected,
        inputs: [{ name: 'text', min: 1, max: 4096 }],
        outputs: [{ name: 'text', min: 0, max: 4096 }],
      })
    })
    return { name, contract }
  } catch (e) {
    throw new Error(failure(e))
  }
}

export async function runVim(
  contract: VimContract,
  args: Record<string, string>,
): Promise<Record<string, string>> {
  const { ExecutionFailure } = await import('../browser.js')
  const parsed = vimContract.safeParse(contract)
  if (!parsed.success) throw new ExecutionFailure('VIM_CONTRACT')
  const c = parsed.data
  const input = z.strictObject({ text: text(1) }).safeParse(args)
  if (!input.success) throw new ExecutionFailure('VIM_INPUT')
  if (c.bridgeDigest !== bridgeDigest) throw new ExecutionFailure('VIM_CHANGED')
  try {
    const result = await withVim((app) => app.apply(c.command, input.data.text), c)
    return { text: text(0).parse(result) }
  } catch (e) {
    throw new ExecutionFailure(failure(e))
  }
}
