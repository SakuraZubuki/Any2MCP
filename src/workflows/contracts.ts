import { z } from 'zod'
import { identifier } from '../primitives.js'

// Keep the supported JSON Schema subset explicit. Do not silently ignore validators.
const metadata = { title: z.string().optional(), description: z.string().optional() }
const scalar = z.discriminatedUnion('type', [
  z.strictObject({
    ...metadata,
    type: z.literal('string'),
    minLength: z.int().nonnegative().optional(),
    maxLength: z.int().nonnegative().optional(),
    enum: z.array(z.string()).min(1).max(512).optional(),
  }),
  z.strictObject({
    ...metadata,
    type: z.enum(['integer', 'number']),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    enum: z.array(z.number()).min(1).max(512).optional(),
  }),
  z.strictObject({
    ...metadata,
    type: z.literal('boolean'),
    enum: z.array(z.boolean()).min(1).max(2).optional(),
  }),
])
export type Scalar = z.infer<typeof scalar>
export const fields = z.record(identifier, scalar).refine((obj) => Object.keys(obj).length <= 64)
const record = z.strictObject({
  ...metadata,
  type: z.literal('object'),
  $schema: z.string().optional(),
  properties: fields,
  required: z.array(identifier).max(64).optional().default([]),
  additionalProperties: z.literal(false).optional(),
})
export type Shape = z.infer<typeof record>

export function compatible(spec: Scalar, value: unknown): boolean {
  if (spec.type === 'string') {
    return (
      typeof value === 'string' &&
      value.length >= (spec.minLength ?? 0) &&
      value.length <= (spec.maxLength ?? Infinity) &&
      (!spec.enum || spec.enum.includes(value))
    )
  }
  if (spec.type === 'boolean')
    return typeof value === 'boolean' && (!spec.enum || spec.enum.includes(value))
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (spec.type === 'number' || Number.isSafeInteger(value)) &&
    value >= (spec.minimum ?? -Infinity) &&
    value <= (spec.maximum ?? Infinity) &&
    (!spec.enum || spec.enum.includes(value))
  )
}

// A source can feed multiple consumers. Require an intersection across all of them,
// then check the concrete value against every consumer immediately upon production.
export function intersect(source: Scalar, targets: Scalar[]) {
  const all = [source, ...targets]
  const allowed = all.every(
    (spec) => spec.type === source.type || (source.type === 'integer' && spec.type === 'number'),
  )
  if (!allowed) return false
  const options = all.find((spec) => spec.enum)?.enum
  if (options) return options.some((x) => all.every((spec) => compatible(spec, x)))
  if (source.type === 'boolean') return true
  let min = -Infinity,
    max = Infinity
  for (const spec of all) {
    if (spec.type === 'string') {
      min = Math.max(min, spec.minLength ?? 0)
      max = Math.min(max, spec.maxLength ?? Infinity)
    } else if (spec.type !== 'boolean') {
      min = Math.max(min, spec.minimum ?? -Infinity)
      max = Math.min(max, spec.maximum ?? Infinity)
    }
  }
  if (source.type === 'integer')
    return (
      Math.max(Math.ceil(min), Number.MIN_SAFE_INTEGER) <=
      Math.min(Math.floor(max), Number.MAX_SAFE_INTEGER)
    )
  return min <= max
}

export function shape(raw: unknown, step: string): Shape {
  const result = record.safeParse(raw)
  if (
    !result.success ||
    new Set(result.data.required).size !== result.data.required.length ||
    !result.data.required.every((key) => Object.hasOwn(result.data.properties, key)) ||
    Object.values(result.data.properties).some((spec) => !intersect(spec, []))
  )
    throw new Error('UNSUPPORTED_SCHEMA at ' + step)
  return result.data
}

export function checkValues(spec: Shape, data: Record<string, unknown>) {
  return (
    data !== null &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    spec.required.every((key) => Object.hasOwn(data, key)) &&
    Object.entries(data).every(
      ([key, value]) =>
        Object.hasOwn(spec.properties, key) && compatible(spec.properties[key]!, value),
    )
  )
}
