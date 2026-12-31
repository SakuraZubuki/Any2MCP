import { z } from 'zod'
import { identifier, localOrigin } from '../primitives.js'
import { digest, endpoint, approvedOperations, lessonExample } from '../generate/project.js'
import type { Grants } from '../generate/sources.js'
import type { Position } from './edges.js'

const source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('dataset'), snapshot: digest.optional() }),
  z.strictObject({ kind: z.literal('table'), url: endpoint }),
  z.strictObject({
    kind: z.literal('spec'),
    origin: localOrigin,
    document: z.json(),
    candidates: approvedOperations,
  }),
  z.strictObject({ kind: z.literal('catalog'), name: identifier }),
])
export const schema = z.strictObject({
  version: z.literal(1),
  name: identifier.refine((v) => !['input', 'mcp', 'report'].includes(v.toLowerCase())),
  sources: z.array(source).min(1).max(16),
  examples: z.array(lessonExample).min(4).max(12),
  maxSteps: z.int().min(1).max(4).default(4),
  maxCalls: z.int().min(1).max(512).default(128),
  probes: z
    .array(
      z
        .string()
        .min(1)
        .max(256)
        .refine((s) => !/[\p{Cc}\p{Cs}]/u.test(s)),
    )
    .max(32)
    .default([]),
})
export type DiscoveryPolicy = Grants & {
  confirmHandoffs?: boolean
  suggestKeys?: boolean
  flowPolicy?: string
}
export type Request = z.infer<typeof schema>
export type Source = Request['sources'][number]
export type Edge = {
  source: Source
  group: string
  id: number
  position: Position
  fingerprint?: string
  read: (input: string) => string | undefined | Promise<string | undefined>
  keys?: () => Iterable<string>
}
export type Sample = { input: string; output: string; via?: string[] }

export function parseDiscovery(raw: unknown) {
  const result = schema.safeParse(raw)
  if (!result.success) throw new Error('DISCOVER_REQUEST')
  const request = result.data
  const { examples, sources, probes, name, maxSteps } = request
  const field = (side: 'input' | 'output') => {
    const [key] = Object.keys(examples[0]![side])
    if (
      !key ||
      examples.some((e) => Object.keys(e[side]).length !== 1 || !Object.hasOwn(e[side], key))
    )
      throw new Error('DISCOVER_FIELDS')
    return key
  }
  const input = field('input'),
    output = field('output')
  const fields = examples.map((e) => ({
    input: e.input[input]!,
    output: e.output[output]!,
    via: e.via,
  }))
  const training = fields.slice(0, -2)
  const [check, final] = fields.slice(-2)
  if (check!.via || final!.via) throw new Error('DISCOVER_HOLDOUT')
  const keys = [...fields.map((e) => e.input), ...probes]
  if (
    new Set(keys.map((k) => k.normalize('NFC'))).size !== keys.length ||
    new Set(training.map((e) => e.output)).size < 2
  )
    throw new Error('DISCOVER_VARIATION')
  const traces = training.flatMap((e) => (e.via ? [e.via.length] : []))
  if (new Set(traces).size > 1 || (traces[0] ?? 0) >= maxSteps) throw new Error('DISCOVER_HANDOFFS')
  const names = [name, ...sources.flatMap((s) => (s.kind === 'catalog' ? [s.name] : []))].map((s) =>
    s.toLowerCase(),
  )
  if (
    names.some((n) => n === 'input' || /^link_[1-4]$/.test(n)) ||
    new Set(names).size !== names.length
  )
    throw new Error('DISCOVER_NAMES')
  return {
    request,
    input,
    output,
    training,
    check: check!,
    final: final!,
    depth: traces.length ? traces[0]! + 1 : undefined,
  }
}
export type Discovery = ReturnType<typeof parseDiscovery>
