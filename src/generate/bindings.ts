import { z } from 'zod'
import type { Capability } from '../capability.js'
import { identifier } from '../primitives.js'
import { parameter } from '../json/contract.js'
import type { workflowDefinition } from '../workflows/index.js'
import { producer } from './occurrences.js'

const reference = z
  .string()
  .max(127)
  .refine((ref) => {
    const parts = ref.split('.')
    return (
      parts.length === 2 &&
      identifier.safeParse(parts[0]).success &&
      parameter.safeParse(parts[1]).success
    )
  })
const references = z
  .array(reference)
  .min(1)
  .max(64)
  .refine((refs) => new Set(refs).size === refs.length)

function dictionary<T extends z.ZodType>(key: z.ZodString, value: T, max: number) {
  return z.preprocess(
    (raw) => (raw && typeof raw === 'object' && Object.hasOwn(raw, '__proto__') ? null : raw),
    z
      .record(key, value)
      .refine((row) => Object.keys(row).length > 0 && Object.keys(row).length <= max),
  )
}
export const bindings = z.strictObject({
  arguments: dictionary(identifier, dictionary(parameter, references, 64), 8),
  outputs: dictionary(parameter, references, 8),
})

type Bindings = z.infer<typeof bindings>
type Graph = z.infer<typeof workflowDefinition>
type Source = { name: string; from?: string[] }
type Signature = { name: string; inputs: string[]; outputs: string[] }
const invalid = () => new Error('GENERATE_INVALID_BINDINGS')
const exact = (row: object, keys: string[]) =>
  Object.keys(row).length === keys.length &&
  new Set(keys).size === keys.length &&
  keys.every((k) => Object.hasOwn(row, k))

// Validate references that can be resolved without reading any source.
// Keep the original lists until the live catalog has checked even references
// that are masked by a source's more restrictive "from".
export function checkBindingFields(
  policy: Bindings,
  sources: Source[],
  sample: { input: object; output: object },
  uses = 1,
) {
  const names = sources.map((s) => s.name)
  if (
    !names.length ||
    !exact(policy.arguments, names) ||
    !exact(policy.outputs, Object.keys(sample.output))
  )
    throw invalid()
  const known = (ref: string) => {
    const [owner, field] = ref.split('.')
    return owner === 'input' ? Object.hasOwn(sample.input, field!) : names.includes(owner!)
  }
  const covered = new Set<string>()
  for (const { name, from } of sources) {
    const valid = (ref: string) => known(ref) && (uses > 1 || !ref.startsWith(name + '.'))
    if (from && !from.every(valid)) throw invalid()
    for (const refs of Object.values(policy.arguments[name]!)) {
      if (!refs.every(valid)) throw invalid()
      const allowed = from ? refs.filter((ref) => from.includes(ref)) : refs
      if (!allowed.length) throw invalid()
      for (const ref of allowed) covered.add(ref)
    }
  }
  if (Object.keys(sample.input).some((field) => !covered.has('input.' + field))) throw invalid()
  for (const refs of Object.values(policy.outputs))
    if (refs.some((ref) => ref.startsWith('input.') || !known(ref))) throw invalid()
}

// Each catalog tool must account for every required slot, even if it will
// later be discarded. A declared field must actually be produced.
function checkSignatures(policy: Bindings, signatures: Signature[]) {
  const fields = new Map(signatures.map((s) => [s.name, s.outputs]))
  for (const { name, inputs } of signatures) {
    const slots = policy.arguments[name]
    if (!slots || !exact(slots, inputs)) throw invalid()
  }
  const lists = [
    ...Object.values(policy.arguments).flatMap((slots) => Object.values(slots)),
    ...Object.values(policy.outputs),
  ]
  for (const refs of lists)
    for (const ref of refs) {
      const [owner, column] = ref.split('.')
      const columns = fields.get(owner!)
      if (columns && !columns.includes(column!)) throw invalid()
    }
}

export function checkBindingCatalog(policy: Bindings, signatures: Signature[], sources: Source[]) {
  if (
    !exact(
      policy.arguments,
      signatures.map((s) => s.name),
    )
  )
    throw invalid()
  checkSignatures(policy, signatures)
  // A declaration can be valid yet have no path to a permitted result.
  // Walk backwards over the intersection with "from" before sampling.
  const needed = new Set(
    Object.values(policy.outputs)
      .flat()
      .map((ref) => ref.split('.')[0]!),
  )
  for (const name of needed) {
    const from = sources.find((s) => s.name === name)!.from
    for (const refs of Object.values(policy.arguments[name]!))
      for (const ref of refs)
        if (!ref.startsWith('input.') && (!from || from.includes(ref)))
          needed.add(ref.split('.')[0]!)
  }
  return needed
}

// A deployed bundle may have discarded candidates. Validate every installed
// signature and the exact references of each invocation in the pinned graph.
export function checkBoundGraph(policy: Bindings, graph: Graph, tools: Capability[]) {
  const signatures = tools.map(({ name, contract }) => {
    if (!('outputs' in contract)) throw invalid()
    return {
      name,
      inputs: contract.inputs.map((f) => f.name),
      outputs: contract.outputs.map((f) => f.name),
    }
  })
  checkSignatures(policy, signatures)
  if (!exact(graph.outputs, Object.keys(policy.outputs))) throw invalid()
  const fields = new Set(Object.keys(graph.inputs).map((key) => 'input.' + key))
  for (const step of graph.steps) {
    const signature = signatures.find((s) => s.name === step.tool)
    if (!signature || !exact(step.args, signature.inputs)) throw invalid()
    for (const [key, ref] of Object.entries(step.args))
      if (
        typeof ref !== 'string' ||
        !fields.has(ref) ||
        !policy.arguments[step.tool]![key]!.includes(producer(ref, graph.steps))
      )
        throw invalid()
    for (const column of signature.outputs) fields.add(step.id + '.' + column)
  }
  for (const [key, ref] of Object.entries(graph.outputs))
    if (!fields.has(ref) || !policy.outputs[key]!.includes(producer(ref, graph.steps)))
      throw invalid()
}
