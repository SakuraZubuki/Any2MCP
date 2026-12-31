import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { field, identifier } from '../primitives.js'

export function reserved(value: string) {
  return /(?:auth(?!or(?!ization))|api.?key|access.?key|secret|password|passwd|passcode|cookie|session|credential|token|login|logout|private.?key|bearer)/i.test(
    value,
  )
}

const key = identifier.refine((v) => !reserved(v))
const text = z
  .string()
  .max(4096)
  .refine((s) => !/[\x00-\x1f\x7f]/.test(s) && Buffer.from(s).toString() === s)
const choices = z
  .array(text.min(1).max(64))
  .min(1)
  .max(32)
  .refine((values) => new Set(values).size === values.length)
const scalar = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('string'),
    min: z.int().min(0),
    max: z.int().positive().max(4096),
    choices: choices.optional(),
  }),
  z.strictObject({
    type: z.literal('integer'),
    min: z.int(),
    max: z.int(),
    choices: choices.optional(),
  }),
  z.strictObject({ type: z.literal('boolean'), choices }),
])
export type Scalar = z.infer<typeof scalar>
export function accepts(rule: Scalar, value: string) {
  if (rule.choices && !rule.choices.includes(value)) return false
  if (rule.type === 'boolean') return value === 'true' || value === 'false'
  if (rule.type === 'integer') {
    const n = Number(value)
    return Number.isSafeInteger(n) && String(n) === value && n >= rule.min && n <= rule.max
  }
  return text.safeParse(value).success && [...value].length >= rule.min && value.length <= rule.max
}

// Every dynamic value fills exactly one whole segment. No dots, slashes,
// URL escapes or URL syntax can be introduced by a caller.
export const pathValue = (value: string) => /^[\p{L}\p{N}_-]{1,128}$/u.test(value)
export function segments(route: string) {
  if (route === '/') return []
  if (!route.startsWith('/') || route.length > 256) return null
  const parts = route.slice(1).split('/')
  if (parts.length > 16 || parts[0]?.startsWith('{')) return null
  const slots: string[] = []
  for (const part of parts) {
    if (/^[a-zA-Z0-9_-]+$/.test(part) && !reserved(part)) continue
    const name = part.slice(1, -1)
    if (
      !part.startsWith('{') ||
      !part.endsWith('}') ||
      !key.safeParse(name).success ||
      slots.includes(name)
    )
      return null
    slots.push(name)
  }
  return slots
}

const parameter = z.strictObject({ name: key, in: z.enum(['query', 'path']), rule: scalar })
const projection = z.strictObject({ keys: z.array(key).min(1).max(6), rule: scalar })
export type Parameter = z.infer<typeof parameter>
export type Projection = z.infer<typeof projection>
const io = field.safeExtend({ choices: choices.optional() })
export function asField(name: string, rule: Scalar) {
  const bounds =
    rule.type === 'string'
      ? { min: rule.min, max: rule.max }
      : rule.type === 'boolean'
        ? { min: 4, max: 5 }
        : { min: 1, max: 17 }
  return { name, ...bounds, ...(rule.choices ? { choices: rule.choices } : {}) }
}
function valid(rule: Scalar) {
  if (rule.type !== 'boolean' && rule.min > rule.max) return false
  return !rule.choices || rule.choices.every((v) => accepts(rule, v))
}

export const pointer = (route: string) => '#/paths/' + route.replaceAll('/', '~1') + '/get'
export const source = z.strictObject({
  version: z.string().regex(/^3\.[01]\.\d{1,3}$/),
  documentDigest: z.string().regex(/^[a-f0-9]{64}$/),
  pointer: z.string().max(300),
})
export const maxLookupItems = 256
const lookup = z.strictObject({
  key,
  minItems: z.int().min(1).max(maxLookupItems),
  maxItems: z.int().min(1).max(maxLookupItems),
})
export type Lookup = z.infer<typeof lookup>
export function keyColumn(columns: Projection[], name: string) {
  return columns.find((p) => p.keys.length === 1 && p.keys[0] === name)
}
export function visibleKey(value: string) {
  return value.length > 0 && value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value)
}

// Derive the public shape the same way during import and on every load.
// The full row projection includes the key so its type remains verifiable.
export function signature(parameters: Parameter[], projection: Projection[], lookup?: Lookup) {
  const inputs = parameters.map((p) => asField(p.name, p.rule))
  const outputs = projection.map((p) => asField(p.keys.join('_'), p.rule))
  if (!lookup) return { inputs, outputs }
  const matched = keyColumn(projection, lookup.key)
  if (
    !matched ||
    matched.rule.type === 'boolean' ||
    matched.rule.choices?.some((value) => !visibleKey(value)) ||
    (matched.rule.choices &&
      new Set(matched.rule.choices.map((s) => s.normalize('NFC'))).size < lookup.minItems) ||
    (matched.rule.type === 'integer' &&
      matched.rule.max - matched.rule.min + 1 < lookup.minItems) ||
    parameters.some((p) => p.name.toLowerCase() === 'key') ||
    lookup.minItems > lookup.maxItems
  )
    return
  const filter = asField('key', matched.rule)
  inputs.push({ ...filter, min: Math.max(1, filter.min) })
  return { inputs, outputs: outputs.filter((f) => f.name !== lookup.key) }
}

// Example-based bindings never keep observed keys, values or copies of rows.
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const exampleTarget = (origin: string, route: string) =>
  hash(['spec-target-v1', origin, route])
function publicField(value: string) {
  const compact = value.replace(/[^A-Za-z0-9]/g, '')
  return (
    !reserved(compact) &&
    !/passphrase|email|phone|mobile|address|passport|creditcard|bankaccount|accountnumber|cardnumber|socialsecurity|birthdate|dateofbirth|nationalid|username|fullname|firstname|lastname|^(?:ssn|pin|otp|pwd|iban|dob)$/i.test(
      compact,
    )
  )
}
export const exampleName = key.refine(publicField)
export const exampleAlias = exampleName.refine((v) => v.toLowerCase() !== 'key')
export const exampleOperations = z
  .array(exampleName)
  .min(1)
  .max(8)
  .refine((names) => new Set(names.map((n) => n.toLowerCase())).size === names.length)
const evidence = z.strictObject({
  name: exampleName,
  candidates: exampleOperations,
  bindings: z
    .array(z.strictObject({ column: exampleName, alias: exampleAlias }))
    .min(1)
    .max(15),
  training: z.int().min(2).max(11),
  heldOut: z.literal(1),
  targetDigest: digest,
  binding: digest,
})
type Evidence = z.infer<typeof evidence>
type Declared = {
  source: z.infer<typeof source>
  operation: string
  route: string
  projection: Projection[]
  parameters: Parameter[]
  lookup?: Lookup
}
export function exampleSource(c: Declared) {
  return (
    !!c.lookup &&
    !c.parameters.length &&
    publicField(c.route) &&
    c.projection.every((p) => p.keys.every(publicField) && publicField(p.keys.join('_')))
  )
}
export function exampleBinding(c: Declared, e: Omit<Evidence, 'binding'>) {
  return hash([
    'spec-examples-v1',
    c.source,
    c.operation,
    c.route,
    c.projection,
    c.lookup,
    e.name,
    e.candidates,
    e.bindings.map((b) => [b.column, b.alias]),
    e.training,
    e.heldOut,
    e.targetDigest,
  ])
}
type Output = ReturnType<typeof asField>
export function mappedOutputs(outputs: Output[], bindings: Evidence['bindings']) {
  const aliases = new Set<string>()
  const columns = new Set<string>()
  const result: Output[] = []
  for (const { column, alias } of bindings) {
    const field = outputs.find((f) => f.name === column)
    if (!field || columns.has(column) || aliases.has(alias.toLowerCase())) return
    columns.add(column)
    aliases.add(alias.toLowerCase())
    result.push({ ...field, name: alias })
  }
  return result
}

export const specContract = z
  .strictObject({
    provider: z.literal('spec'),
    source,
    operation: key,
    route: z.string().max(256),
    parameters: z.array(parameter).max(16),
    projection: z.array(projection).min(1).max(16),
    lookup: lookup.optional(),
    examples: evidence.optional(),
    inputs: z.array(io).min(1).max(16),
    outputs: z.array(io).min(1).max(16),
  })
  .refine((c) => {
    const slots = segments(c.route)
    if (
      c.source.pointer !== pointer(c.route) ||
      !slots ||
      new Set(c.parameters.map((p) => p.name)).size !== c.parameters.length ||
      slots.length !== c.parameters.filter((p) => p.in === 'path').length
    )
      return false
    for (const p of c.parameters) {
      if (!valid(p.rule) || slots.includes(p.name) !== (p.in === 'path')) return false
      if (p.in === 'path' && p.rule.choices && !p.rule.choices.every(pathValue)) return false
      if (p.in === 'path' && p.rule.type === 'string' && (p.rule.min < 1 || p.rule.max > 128))
        return false
    }
    if (new Set(c.projection.map((p) => p.keys.join('_'))).size !== c.projection.length)
      return false
    for (const item of c.projection)
      if (
        !valid(item.rule) ||
        c.projection.some(
          (other) => item !== other && item.keys.every((k, i) => other.keys[i] === k),
        )
      )
        return false
    const fields = signature(c.parameters, c.projection, c.lookup)
    if (!fields || !isDeepStrictEqual(c.inputs, fields.inputs)) return false
    const e = c.examples
    if (!e) return isDeepStrictEqual(c.outputs, fields.outputs)
    return (
      exampleSource(c) &&
      e.candidates.includes(c.operation) &&
      e.binding === exampleBinding(c, e) &&
      isDeepStrictEqual(c.outputs, mappedOutputs(fields.outputs, e.bindings))
    )
  }, 'Invalid local specification binding')
export type SpecContract = z.infer<typeof specContract>
export function isSpecIdentity(name: string, path: string, c: SpecContract, origin?: string) {
  const spec = specContract.safeParse(c)
  if (!spec.success || path !== '/' + name) return false
  const e = spec.data.examples
  return e
    ? name === e.name && (origin === undefined || e.targetDigest === exampleTarget(origin, c.route))
    : name === c.operation
}
