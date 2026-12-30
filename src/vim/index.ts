import { z } from 'zod'
import { identifier } from '../primitives.js'
import { search, replay, witness } from './search.js'
import { bridgeDigest, commands, withVim, type Environment } from './engine.js'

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
    candidates: z
      .int()
      .min(1)
      .max(commands.length + commands.length ** 2),
    training: z.int().min(2).max(7),
    heldOut: z.literal(1),
    inputs: z.tuple([field(1)]),
    outputs: z.tuple([field(0)]),
    chain: z.strictObject({ second: action, witnessDigest: sha }).optional(),
  })
  .refine((c) => {
    const count = c.available.filter(Boolean).length
    return (
      c.available[commands.indexOf(c.command)] &&
      (!c.chain || c.available[commands.indexOf(c.chain.second)]) &&
      c.candidates === count + (c.chain ? count * count : 0)
    )
  })
export type VimContract = z.infer<typeof vimContract>

export function isVimIdentity(name: string, c: VimContract) {
  return vimContract.safeParse(c).success && c.operation === name
}
export function describeVim(c: VimContract) {
  return (
    'Apply ' +
    action.parse(c.command) +
    (c.chain ? ' then ' + action.parse(c.chain.second) : '') +
    ' in an isolated Vim buffer. Input and output are plain text with LF line breaks.'
  )
}

function failure(err: unknown) {
  return err instanceof Error && /^VIM_[A-Z_]+$/.test(err.message) ? err.message : 'VIM_FAILED'
}

async function select(app: Environment, examples: z.infer<typeof samples>, maxSteps: number) {
  const training = examples.slice(0, -1)
  const selected = await search(app, training, maxSteps)
  // Replay without the search cache. Holdouts never choose a route or resolve ties.
  const last = examples.at(-1)!
  if ((await replay(app, selected, last.input)) !== last.output)
    throw new Error('VIM_HOLDOUT_FAILED')
  const { command, second, candidates } = selected
  return {
    command,
    candidates,
    training: training.length,
    heldOut: 1,
    ...(second ? { chain: { second, witnessDigest: await witness(app, command, second) } } : {}),
  }
}

export async function learnVim(name: string, raw: unknown, maxSteps = 1) {
  if (maxSteps !== 1 && maxSteps !== 2) throw new Error('VIM_STEPS')
  const examples = samples.safeParse(raw)
  if (!identifier.safeParse(name).success || !examples.success) throw new Error('VIM_EXAMPLES')
  try {
    const contract = await withVim(async (app) => {
      const selected = await select(app, examples.data, maxSteps)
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
    const result = await withVim(async (app) => {
      if (c.chain && (await witness(app, c.command, c.chain.second)) !== c.chain.witnessDigest)
        throw new Error('VIM_WITNESS_CHANGED')
      return replay(app, { command: c.command, second: c.chain?.second }, input.data.text)
    }, c)
    return { text: text(0).parse(result) }
  } catch (e) {
    throw new ExecutionFailure(failure(e))
  }
}
