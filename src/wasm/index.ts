import { z } from 'zod'
import { identifier } from '../primitives.js'
import { batch, hash, snapshot, type WasmSource } from './host.js'
export { loadWasmSources, type WasmSource } from './host.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const field = z.strictObject({ name: identifier, min: z.literal(1), max: z.literal(11) })
const integer = z
  .string()
  .max(11)
  .regex(/^(?:0|-?[1-9][0-9]{0,9})$/)
  .refine((s) => Number(s) >= -2147483648 && Number(s) <= 2147483647)
export { integer as wasmInteger }
// Check raw keys before record parsing, which can discard a reserved property.
const fields = z.preprocess(
  (v) =>
    v && typeof v === 'object' && !Object.hasOwn(v, '__proto__') && Object.keys(v).length <= 3
      ? v
      : null,
  z.record(identifier, integer),
)
const example = z.strictObject({ input: fields, expected: integer })
const demonstrations = z.strictObject({
  training: z.array(example).min(2).max(7),
  heldOut: z.array(example).min(1).max(6),
})
type Wiring = { exportName: string; parameters: string[] }
const factorial = (size: number) => (size === 3 ? 6 : size)

export const wasmContract = z
  .strictObject({
    provider: z.literal('wasm'),
    operation: identifier,
    sourceDigest: digest,
    witnessDigest: digest,
    exportName: identifier,
    parameters: z.array(identifier).min(1).max(3),
    candidates: z.int().min(1).max(72),
    training: z.int().min(2).max(7),
    heldOut: z.int().min(1).max(6),
    inputs: z.array(field).min(1).max(3),
    outputs: z.tuple([field.safeExtend({ name: z.literal('result') })]),
  })
  .refine(
    (c) =>
      c.training + c.heldOut <= 8 &&
      c.parameters.length === c.inputs.length &&
      c.candidates % factorial(c.inputs.length) === 0 &&
      c.candidates <= 12 * factorial(c.inputs.length) &&
      c.inputs.every(
        (v, i) => c.parameters.includes(v.name) && (!i || c.inputs[i - 1]!.name < v.name),
      ),
  )
export type WasmContract = z.infer<typeof wasmContract>

export function isWasmIdentity(name: string, c: WasmContract) {
  return wasmContract.safeParse(c).success && c.operation === name
}
export function describeWasm(c: WasmContract) {
  return (
    'Compute ' +
    c.operation +
    ' using the approved WebAssembly export ' +
    c.exportName +
    '(' +
    c.parameters.join(', ') +
    '). Use signed 32-bit decimal integer strings. Arithmetic can wrap.'
  )
}

function validateExamples(raw: unknown) {
  const parsed = demonstrations.safeParse(raw)
  if (!parsed.success) throw new Error('WASM_EXAMPLES')
  const { training, heldOut } = parsed.data
  const all = [...training, ...heldOut]
  const keys = Object.keys(training[0]!.input).sort()
  if (
    all.length > 8 ||
    keys.length < 1 ||
    keys.length > 3 ||
    all.some((s) => Object.keys(s.input).sort().join(',') !== keys.join(',')) ||
    new Set(all.map((s) => keys.map((k) => s.input[k]).join(','))).size !== all.length ||
    keys.some((k) => new Set(training.map((s) => s.input[k])).size < 2) ||
    new Set(training.map((s) => s.expected)).size < 2
  )
    throw new Error('WASM_EXAMPLES')
  return { training, heldOut, keys }
}
function permutations(keys: string[]): string[][] {
  if (!keys.length) return [[]]
  return keys.flatMap((key) =>
    permutations(keys.filter((k) => k !== key)).map((tail) => [key, ...tail]),
  )
}
function requests(plan: Wiring, rows: Record<string, string>[]) {
  return rows.map((input) => ({
    name: plan.exportName,
    args: plan.parameters.map((k) => Number(input[k])),
  }))
}
function probes(keys: string[]) {
  return [
    [23, 7, 2],
    [13, 41, 5],
  ].map((row) => Object.fromEntries(keys.map((k, i) => [k, String(row[i])])))
}
function witness(plan: Wiring, values: (number | null)[]) {
  if (values.some((v) => v === null)) throw new Error('WASM_PROBE_FAILED')
  return hash(JSON.stringify([plan.exportName, plan.parameters, values]))
}
export async function learnWasm(
  file: string,
  name: string,
  examples: unknown,
  expectedDigest?: string,
) {
  if (!identifier.safeParse(name).success) throw new Error('WASM_NAME')
  const { training, heldOut, keys } = validateExamples(examples)
  const source = await snapshot(file)
  if (expectedDigest !== undefined && source.sourceDigest !== expectedDigest)
    throw new Error('WASM_CHANGED')
  const orders = permutations(keys)
  const plans = source.functions
    .filter((f) => f.arity === keys.length)
    .flatMap((f) => orders.map((parameters) => ({ exportName: f.name, parameters })))
  if (!plans.length) throw new Error('WASM_NO_MATCH')
  const rows = training.map((s) => s.input)
  const results = await batch(
    source,
    plans.flatMap((p) => requests(p, rows)),
  )
  const selected = plans.filter((_, i) =>
    training.every((s, j) => results[i * rows.length + j] === Number(s.expected)),
  )
  if (!selected.length) throw new Error('WASM_NO_MATCH')
  if (selected.length !== 1) throw new Error('WASM_AMBIGUOUS')
  // A fresh worker sees only the unique training match and receives no expected answers.
  const plan = selected[0]!
  const checked = await batch(
    source,
    requests(plan, [...heldOut.map((s) => s.input), ...probes(keys)]),
  )
  if (heldOut.some((s, i) => checked[i] !== Number(s.expected)))
    throw new Error('WASM_HOLDOUT_FAILED')
  const contract = wasmContract.parse({
    provider: 'wasm',
    operation: name,
    sourceDigest: source.sourceDigest,
    witnessDigest: witness(plan, checked.slice(heldOut.length)),
    ...plan,
    candidates: plans.length,
    training: training.length,
    heldOut: heldOut.length,
    inputs: keys.map((name) => ({ name, min: 1, max: 11 })),
    outputs: [{ name: 'result', min: 1, max: 11 }],
  })
  return { name, contract }
}

export async function runWasm(
  contract: WasmContract,
  args: Record<string, string>,
  sources: ReadonlyMap<string, WasmSource>,
): Promise<Record<string, string>> {
  const { ExecutionFailure } = await import('../browser.js')
  const spec = wasmContract.safeParse(contract)
  if (!spec.success) throw new ExecutionFailure('WASM_CONTRACT')
  const c = spec.data
  const grant = sources.get(c.sourceDigest)
  if (!grant || grant.sourceDigest !== c.sourceDigest)
    throw new ExecutionFailure('WASM_NOT_APPROVED')
  const keys = c.inputs.map((f) => f.name)
  const input = z.strictObject(Object.fromEntries(keys.map((k) => [k, integer]))).safeParse(args)
  if (!input.success) throw new ExecutionFailure('WASM_INPUT')
  const source = await snapshot(grant.file).catch(() => null)
  if (!source || source.sourceDigest !== c.sourceDigest) throw new ExecutionFailure('WASM_CHANGED')
  const eligible = source.functions.filter((f) => f.arity === keys.length)
  if (
    !eligible.some((f) => f.name === c.exportName) ||
    eligible.length * factorial(keys.length) !== c.candidates
  )
    throw new ExecutionFailure('WASM_CONTRACT')
  try {
    const checked = await batch(source, requests(c, probes(keys)))
    if (witness(c, checked) !== c.witnessDigest) throw new Error('WASM_WITNESS')
    const [value] = await batch(source, requests(c, [input.data]))
    if (value == null) throw new Error('WASM_TRAP')
    return { result: String(value) }
  } catch (e) {
    throw new ExecutionFailure(
      e instanceof Error && /^WASM_[A-Z_]+$/.test(e.message) ? e.message : 'WASM_FAILED',
    )
  }
}
