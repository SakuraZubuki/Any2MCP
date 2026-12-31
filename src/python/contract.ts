import { z } from 'zod'
import { identifier, field } from '../primitives.js'
import type { Kind, Answer, Method, PythonSource } from './engine.js'
import { createHash } from 'node:crypto'

export const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
export const digest = z.string().regex(/^[a-f0-9]{64}$/)
const kind = z.enum(['str', 'int', 'float', 'bool'])
const integer = /^(?:0|-?[1-9]\d{0,5})$/
const decimal = /^-?(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/
export const text = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => v.length <= 4096 && !v.includes('\0') && Buffer.from(v).toString('utf8') === v)
export function accepts(type: Kind, value: string) {
  if (!text.safeParse(value).success) return false
  switch (type) {
    case 'str':
      return true
    case 'bool':
      return value === 'true' || value === 'false'
    case 'int':
      return integer.test(value)
    case 'float':
      return decimal.test(value) && !Object.is(Number(value), -0)
  }
}
export function bound(type: Kind) {
  return type === 'str' ? 4096 : type === 'bool' ? 5 : type === 'int' ? 7 : 14
}
export function list<T>(values: T[]) {
  return new Set(values).size === values.length
}
export const approvedMethods = z.array(identifier).min(1).max(8).refine(list)
const param = z.strictObject({ alias: identifier, name: identifier, type: kind })
export const hint = z.strictObject({ alias: identifier, name: identifier })
const selected = z.strictObject({
  alias: identifier,
  key: z.union([identifier, z.string().regex(/^[0-7]$/)]),
  type: kind,
})
export type Projection = z.infer<typeof selected>
export type Parameter = z.infer<typeof param>
export type Hint = z.infer<typeof hint>
export const pythonContract = z
  .strictObject({
    provider: z.literal('python'),
    operation: identifier,
    sourceDigest: digest,
    programDigest: digest,
    bridgeDigest: digest,
    version: z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/),
    source: z.enum([
      'module',
      'stdlib:calendar',
      'stdlib:colorsys',
      'stdlib:math',
      'stdlib:unicodedata',
    ]),
    reviewed: approvedMethods,
    signaturesDigest: digest,
    examplesDigest: digest,
    hints: z.array(hint).max(3),
    method: identifier,
    line: z.int().min(0).max(65536),
    parameters: z.array(param).min(1).max(3),
    result: z.enum(['scalar', 'tuple', 'record']),
    schemaDigest: digest,
    fields: z.array(selected).min(1).max(4),
    candidates: z.int().min(1).max(48),
    probes: z.int().min(2).max(528),
    training: z.int().min(2).max(11),
    heldOut: z.literal(1),
    replayed: z.literal(1),
    inputs: z.array(field).min(1).max(3),
    outputs: z.array(field).min(1).max(4),
  })
  .refine((c) => {
    const p = c.parameters,
      f = c.fields
    return (
      c.reviewed.includes(c.method) &&
      (c.source === 'module') === c.line > 0 &&
      list(p.map((a) => a.alias)) &&
      list(p.map((a) => a.name)) &&
      list(f.map((a) => a.alias)) &&
      list(f.map((a) => a.key)) &&
      list(c.hints.map((h) => h.alias)) &&
      c.hints.every((h) => p.some((a) => a.name === h.name && a.alias === h.alias)) &&
      c.inputs.length === p.length &&
      c.outputs.length === f.length &&
      c.inputs.every(
        (a, i) =>
          a.min === 1 &&
          a.max === bound(p.find((t) => t.alias === a.name)?.type ?? 'str') &&
          p.some((t) => t.alias === a.name) &&
          (i === 0 || a.name > c.inputs[i - 1]!.name),
      ) &&
      f.every(
        (a, i) =>
          a.alias === c.outputs[i]!.name &&
          c.outputs[i]!.min === 1 &&
          c.outputs[i]!.max === 4096 &&
          (i === 0 || a.alias > f[i - 1]!.alias) &&
          (c.result === 'scalar'
            ? a.key === 'value'
            : c.result === 'tuple'
              ? /^[0-7]$/.test(a.key)
              : identifier.safeParse(a.key).success),
      ) &&
      c.probes >= c.training &&
      c.probes <= c.candidates * c.training &&
      c.candidates <= c.reviewed.length * [1, 1, 2, 6][p.length]!
    )
  })
export type PythonContract = z.infer<typeof pythonContract>
export const isPythonIdentity = (name: string, c: PythonContract) => name === c.operation
export const location = (source: PythonSource) =>
  source.file.startsWith('stdlib:') ? source.file : 'module'
export function signatures(methods: Method[]) {
  return hash(methods.map((m) => [m.name, m.line, m.parameters.map((p) => [p.name, p.type])]))
}
export function schema(result: Answer) {
  return hash([
    result.kind,
    result.fields.map((f) => [f.key, f.type]).sort(([a], [b]) => (a! < b! ? -1 : 1)),
  ])
}
export function supports(source: PythonSource, c: PythonContract) {
  if (
    source.sourceDigest !== c.sourceDigest ||
    source.programDigest !== c.programDigest ||
    source.bridgeDigest !== c.bridgeDigest ||
    source.version !== c.version ||
    location(source) !== c.source
  )
    return false
  const methods = c.reviewed.map((name) => source.methods.find((m) => m.name === name))
  if (methods.some((m) => !m) || signatures(methods as Method[]) !== c.signaturesDigest)
    return false
  const method = methods.find((m) => m?.name === c.method)
  return (
    !!method &&
    method.line === c.line &&
    method.parameters.length === c.parameters.length &&
    method.parameters.every(
      (p, i) => p.name === c.parameters[i]!.name && p.type === c.parameters[i]!.type,
    )
  )
}
