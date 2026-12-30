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
export const specContract = z
  .strictObject({
    provider: z.literal('spec'),
    source,
    operation: key,
    route: z.string().max(256),
    parameters: z.array(parameter).min(1).max(16),
    projection: z.array(projection).min(1).max(16),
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
    const outputs = c.projection.map((p) => asField(p.keys.join('_'), p.rule))
    if (new Set(outputs.map((f) => f.name)).size !== outputs.length) return false
    for (const item of c.projection)
      if (
        !valid(item.rule) ||
        c.projection.some(
          (other) => item !== other && item.keys.every((k, i) => other.keys[i] === k),
        )
      )
        return false
    return (
      isDeepStrictEqual(
        c.inputs,
        c.parameters.map((p) => asField(p.name, p.rule)),
      ) && isDeepStrictEqual(c.outputs, outputs)
    )
  }, 'Invalid local specification binding')
export type SpecContract = z.infer<typeof specContract>
export function isSpecIdentity(name: string, path: string, c: SpecContract) {
  return name === c.operation && path === '/' + name && specContract.safeParse(c).success
}
