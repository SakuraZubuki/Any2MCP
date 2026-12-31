import { createHash } from 'node:crypto'
import { z } from 'zod'
import { identifier, field } from '../primitives.js'
import type { Value } from './parse.js'

export const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export const fingerprint = (value: unknown) => hash(JSON.stringify(value))
export const digest = z.string().regex(/^[a-f0-9]{64}$/)
const kind = z.enum(['string', 'number', 'boolean'])
export type Kind = z.infer<typeof kind>
export const typeOf = (v: Value) => typeof v as Kind
export const value = z.union([
  z
    .string()
    .min(1)
    .refine((s) => s.length <= 1024 && !s.includes('\0') && Buffer.from(s).toString() === s),
  z.boolean(),
  z
    .number()
    .min(-100000)
    .max(100000)
    .refine((v) => !Object.is(v, -0) && /^-?(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(String(v))),
])
export function decode(kind: Kind, s: string) {
  const v = kind === 'boolean' ? s === 'true' : kind === 'number' ? Number(s) : s
  return String(v) === s && value.safeParse(v).success ? v : undefined
}
export function attribute(name: string, type: Kind) {
  return { name, min: 1, max: type === 'string' ? 1024 : type === 'boolean' ? 5 : 14 }
}
const same = (a: z.infer<typeof field>, b: z.infer<typeof field>) =>
  a.name === b.name && a.min === b.min && a.max === b.max
export const maxRows = 32
const lines = z.array(z.int().min(1).max(1048576)).min(2).max(maxRows)
export const jsdocContract = z
  .strictObject({
    provider: z.literal('jsdoc'),
    sourceDigest: digest,
    engineDigest: digest,
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    method: identifier,
    group: digest,
    types: z.array(kind).min(1).max(3),
    result: kind,
    lines,
    answerLines: lines,
    training: z.int().min(2).max(maxRows),
    heldOut: z.int().min(1).max(3),
    checksDigest: digest,
    inputs: z.array(field).min(1).max(3),
    outputs: z.tuple([field]),
  })
  .refine(
    (c) =>
      c.lines.length === c.training &&
      c.answerLines.length === c.training &&
      c.lines.every(
        (n, i) =>
          (!i || n > c.answerLines[i - 1]!) && c.answerLines[i]! >= n && c.answerLines[i]! <= n + 1,
      ) &&
      c.types.length === c.inputs.length &&
      c.inputs.every((f, i) => same(f, attribute('arg' + (i + 1), c.types[i]!))) &&
      same(c.outputs[0], attribute('result', c.result)),
  )
export type JsdocContract = z.infer<typeof jsdocContract>
