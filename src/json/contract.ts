import { z } from 'zod'
import { isDeepStrictEqual } from 'node:util'
import { field, identifier } from '../primitives.js'

export class JsonFailure extends Error {
  constructor(code: string) {
    super('JSON_' + code)
  }
}
const publicKey = (s: string) =>
  !(s in Object.prototype) &&
  s !== 'prototype' &&
  !/(?:pass(?:word|wd|phrase|code)|secret|token|credential|cookie|auth(?:orization)?$|api[_-]?key|private[_-]?key|session|csrf|otp|密码|密钥|令牌)/i.test(
    s,
  )
export const parameter = identifier.refine(publicKey)
export const segment = z
  .string()
  .regex(/^[a-zA-Z_][a-zA-Z_0-9-]{0,62}$/)
  .refine(publicKey)
const pointer = z
  .string()
  .max(512)
  .refine((s) => {
    const parts = s.split('/')
    return (
      parts.shift() === '' &&
      parts.length >= 1 &&
      parts.length <= 8 &&
      parts.every((k) => segment.safeParse(k).success)
    )
  })
const paging = z
  .strictObject({
    page: segment,
    perPage: segment,
    size: z.int().min(1).max(50),
    maxPages: z.int().min(2).max(10),
    pages: pointer,
    total: pointer,
    key: pointer,
  })
  .refine((p) => p.page !== p.perPage && p.pages !== p.total)
export type Paging = z.infer<typeof paging>
const projection = z.strictObject({
  name: parameter,
  pointer,
  kind: z.enum(['string', 'number', 'boolean']),
})
export type Projection = z.infer<typeof projection>
const unique = (values: string[]) => new Set(values).size === values.length
export function inputFields(names: string[]) {
  return names.map((name) => ({ name, min: 1, max: 256 }))
}
export function outputFields(list: boolean, columns: Projection[]) {
  const fields = columns.map((c) => ({ name: c.name, min: 0, max: 4096 }))
  return list
    ? [{ name: 'count', min: 1, max: 3 }, { name: 'rows', min: 2, max: 4096 }, ...fields]
    : fields
}
export const jsonContract = z
  .strictObject({
    provider: z.literal('json'),
    inputs: z.array(field).min(1).max(12),
    query: z.array(segment).min(1).max(12),
    outputs: z.array(field).min(1).max(16),
    columns: z.array(projection).min(1).max(16),
    collection: z.union([z.literal(''), pointer]).optional(),
    pagination: paging.optional(),
    training: z.int().min(2).max(7),
    heldOut: z.literal(1),
  })
  .refine((c) => {
    const list = c.collection !== undefined
    const names = c.inputs.map((i) => i.name)
    return (
      unique(names) &&
      names.every((n) => parameter.safeParse(n).success) &&
      isDeepStrictEqual(c.inputs, inputFields(names)) &&
      c.query.length === names.length &&
      unique(c.query) &&
      unique(c.columns.map((i) => i.pointer)) &&
      unique(c.outputs.map((i) => i.name)) &&
      isDeepStrictEqual(c.outputs, outputFields(list, c.columns)) &&
      (!c.pagination ||
        (list && !c.query.includes(c.pagination.page) && !c.query.includes(c.pagination.perPage)))
    )
  })
export type JsonContract = z.infer<typeof jsonContract>
export const text = z
  .string()
  .min(1)
  .max(256)
  .refine((s) => s === s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s) && Buffer.from(s).toString() === s)
const scalar = z.union([
  z
    .string()
    .max(4096)
    .refine((s) => Buffer.from(s).toString() === s),
  z.boolean(),
  z.number().refine((n) => !Number.isInteger(n) || Number.isSafeInteger(n)),
])
const row = z.record(parameter, scalar)
export type Row = z.infer<typeof row>
export const exampleFile = z.strictObject({
  version: z.literal(1),
  pagination: paging.optional(),
  examples: z
    .array(
      z.strictObject({
        input: z.record(parameter, text),
        query: z.record(segment, text).optional(),
        output: z.union([row, z.array(row).max(100)]),
      }),
    )
    .min(3)
    .max(8),
})
export type Examples = z.infer<typeof exampleFile>['examples']
export function validValue(value: unknown, kind: Projection['kind']): value is Row[string] {
  return typeof value === kind && scalar.safeParse(value).success
}
