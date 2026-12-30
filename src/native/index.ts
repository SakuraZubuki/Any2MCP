import { z } from 'zod'
import { identifier } from '../primitives.js'
import { bridgeDigest, snapshot, withPanel, type Call, type NativeSource } from './host.js'
export { loadNativeSources, type NativeSource } from './host.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const path = z.array(z.int().min(0).max(63)).min(1).max(8)
const fields = z.array(path).min(1).max(3)
const targets = z.array(path).min(1).max(4)
const distinct = (items: unknown[]) =>
  new Set(items.map((v) => JSON.stringify(v))).size === items.length
const field = z.strictObject({ name: identifier, min: z.literal(1), max: z.literal(4096) })
const result = { name: 'result', min: 1, max: 4096 } as const
const route = z.strictObject({ fields, button: path, output: path })
const text = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => !v.includes('\0') && Buffer.from(v).toString() === v)
const layout = z
  .strictObject({ layoutDigest: digest, inputs: fields, buttons: targets, outputs: targets })
  .refine((l) => distinct([...l.inputs, ...l.buttons, ...l.outputs]))
type Layout = z.infer<typeof layout>
type Route = z.infer<typeof route>
type Attempt = Omit<Route, 'output'> & { outputs: number[][] }

export const nativeContract = z
  .strictObject({
    provider: z.literal('native'),
    operation: identifier,
    sourceDigest: digest,
    bridgeDigest: digest,
    layoutDigest: digest,
    route,
    candidates: z.int().min(1).max(96),
    training: z.int().min(2).max(6),
    heldOut: z.int().min(1).max(3),
    inputs: z.array(field).min(1).max(3),
    outputs: z.tuple([field.safeExtend({ name: z.literal('result') })]),
  })
  .refine(
    (c) =>
      c.inputs.length === c.route.fields.length &&
      c.inputs.every((v, i) => !i || c.inputs[i - 1]!.name < v.name) &&
      distinct([...c.route.fields, c.route.button, c.route.output]),
  )
export type NativeContract = z.infer<typeof nativeContract>

export function isNativeIdentity(name: string, contract: NativeContract) {
  return nativeContract.safeParse(contract).success && contract.operation === name
}
export function describeNative(c: NativeContract) {
  return (
    'Use the approved AppKit test panel for ' +
    c.operation +
    '. Fill ' +
    c.inputs.map((f) => f.name).join(', ') +
    ', activate the demonstrated button and read one display.'
  )
}

const example = z.strictObject({ input: z.record(identifier, text), expected: text })
const demonstrations = z.strictObject({
  training: z.array(example).min(2).max(6),
  heldOut: z.array(example).min(1).max(3),
})
type Example = z.infer<typeof example>

export function validateExamples(raw: unknown) {
  const parsed = demonstrations.safeParse(raw)
  if (!parsed.success) throw new Error('NATIVE_EXAMPLES')
  const { training, heldOut } = parsed.data
  const keys = Object.keys(training[0]!.input).sort()
  const all = [...training, ...heldOut]
  if (
    keys.length < 1 ||
    keys.length > 3 ||
    all.some((s) => Object.keys(s.input).sort().join(',') !== keys.join(',')) ||
    !distinct(all.map((s) => keys.map((key) => s.input[key]))) ||
    new Set(training.map((s) => s.expected)).size < 2 ||
    keys.some((key) => new Set(training.map((s) => s.input[key])).size < 2)
  )
    throw new Error('NATIVE_EXAMPLES')
  return { training, heldOut, keys }
}

function permutations(paths: number[][]): number[][][] {
  if (!paths.length) return [[]]
  return paths.flatMap((value, i) =>
    permutations(paths.filter((_, j) => i !== j)).map((tail) => [value, ...tail]),
  )
}
function attempts(l: Layout): Attempt[] {
  return permutations(l.inputs).flatMap((fields) =>
    l.buttons.map((button) => ({ fields, button, outputs: l.outputs })),
  )
}
async function activate(call: Call, layoutDigest: string, values: string[], attempts: Attempt[]) {
  const raw = await call({ layoutDigest, values, attempts })
  const parsed = z
    .array(z.array(z.string().max(4096)).min(1).max(4))
    .length(attempts.length)
    .safeParse(raw)
  if (!parsed.success || parsed.data.some((row, i) => row.length !== attempts[i]!.outputs.length))
    throw new Error('NATIVE_RESPONSE')
  return parsed.data
}
async function replay(call: Call, layoutDigest: string, route: Route, values: string[]) {
  const rows = await activate(call, layoutDigest, values, [
    { fields: route.fields, button: route.button, outputs: [route.output] },
  ])
  const observed = text.safeParse(rows[0]![0])
  if (!observed.success) throw new Error('NATIVE_EMPTY_RESULT')
  return observed.data
}

async function infer(call: Call, samples: ReturnType<typeof validateExamples>) {
  const initial = layout.safeParse(await call({}))
  if (!initial.success || initial.data.inputs.length !== samples.keys.length)
    throw new Error('NATIVE_LAYOUT')
  const { layoutDigest, outputs } = initial.data
  const plans = attempts(initial.data)
  const candidates = plans.length * outputs.length
  const values = (item: Example) => samples.keys.map((k) => item.input[k]!)
  let remaining = plans
  for (const sample of samples.training) {
    const observed = await activate(call, layoutDigest, values(sample), remaining)
    remaining = remaining
      .map((attempt, i) => ({
        ...attempt,
        outputs: attempt.outputs.filter((_, j) => observed[i]![j] === sample.expected),
      }))
      .filter((p) => p.outputs.length)
    if (!remaining.length) throw new Error('NATIVE_NO_MATCH')
  }
  if (remaining.length !== 1 || remaining[0]!.outputs.length !== 1)
    throw new Error('NATIVE_AMBIGUOUS')
  const { fields, button, outputs: selectedOutputs } = remaining[0]!
  const selected = { fields, button, output: selectedOutputs[0]! }
  // Holdouts are never consulted to resolve ties. A fresh process sees one route and no answers.
  for (const sample of samples.heldOut) {
    if ((await replay(call, layoutDigest, selected, values(sample))) !== sample.expected)
      throw new Error('NATIVE_HOLDOUT_FAILED')
  }
  return { route: selected, layoutDigest, candidates }
}

export async function learnNative(file: string, name: string, examples: unknown) {
  if (!identifier.safeParse(name).success) throw new Error('NATIVE_NAME')
  const samples = validateExamples(examples)
  const { source, sourceDigest } = await snapshot(file)
  const evidence = await withPanel(source, (call) => infer(call, samples))
  const contract = nativeContract.parse({
    provider: 'native',
    operation: name,
    sourceDigest,
    bridgeDigest,
    ...evidence,
    training: samples.training.length,
    heldOut: samples.heldOut.length,
    inputs: samples.keys.map((name) => ({ name, min: 1, max: 4096 })),
    outputs: [result],
  })
  return { name, contract }
}

export async function runNative(
  contract: NativeContract,
  args: Record<string, string>,
  sources: ReadonlyMap<string, NativeSource>,
): Promise<Record<string, string>> {
  const { ExecutionFailure } = await import('../browser.js')
  const spec = nativeContract.safeParse(contract)
  if (!spec.success) throw new ExecutionFailure('NATIVE_CONTRACT')
  const c = spec.data
  const grant = sources.get(c.sourceDigest)
  if (!grant || grant.sourceDigest !== c.sourceDigest)
    throw new ExecutionFailure('NATIVE_NOT_APPROVED')
  const input = z
    .strictObject(Object.fromEntries(c.inputs.map((f) => [f.name, text])))
    .safeParse(args)
  if (!input.success) throw new ExecutionFailure('NATIVE_INPUT')
  const current = await snapshot(grant.file).catch(() => null)
  if (!current || current.sourceDigest !== c.sourceDigest || c.bridgeDigest !== bridgeDigest)
    throw new ExecutionFailure('NATIVE_CHANGED')
  try {
    const values = c.inputs.map((f) => input.data[f.name]!)
    const result = await withPanel(current.source, (call) =>
      replay(call, c.layoutDigest, c.route, values),
    )
    return { result }
  } catch (e) {
    const code =
      e instanceof Error && /^NATIVE_[A-Z_]+$/.test(e.message) ? e.message : 'NATIVE_FAILED'
    throw new ExecutionFailure(code)
  }
}
