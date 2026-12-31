import { z } from 'zod'
import { row } from '../../generate/project.js'
import { schema } from '../request.js'
import { isDeepStrictEqual as same } from 'node:util'

export type Row = Record<string, string>
export type Pairs = { input: Row; output: Row }
const request = schema.extend({
  topology: z.literal('graph').optional(),
  examples: z
    .array(z.strictObject({ input: row, output: row }))
    .min(4)
    .max(12),
  probes: z.array(row).max(32).default([]),
  maxUsesPerTool: z.int().min(1).max(4).default(1),
})

// Single-field requests continue to use the original linear engine unless
// explicitly opted in. Multi-field requests have no implicit step order.
export function needsGraph(raw: unknown) {
  if (!raw || typeof raw !== 'object') return false
  if ('topology' in raw) return true
  if (!('examples' in raw) || !Array.isArray(raw.examples)) return false
  const first = raw.examples[0]
  return [first?.input, first?.output].some(
    (v) => v && typeof v === 'object' && Object.keys(v).length > 1,
  )
}
export function parseGraph(raw: unknown) {
  const parsed = request.safeParse(raw)
  if (!parsed.success) throw new Error('DISCOVER_GRAPH_REQUEST')
  const q = parsed.data
  const { examples, sources, probes } = q
  const names = [q.name, ...sources.flatMap((s) => (s.kind === 'catalog' ? [s.name] : []))].map(
    (n) => n.toLowerCase(),
  )
  if (
    new Set(names).size !== names.length ||
    names.some((n) => n === 'input' || /^link_[1-4]$/.test(n))
  )
    throw new Error('DISCOVER_NAMES')
  const training = examples.slice(0, -2)
  const fields = (side: 'input' | 'output') => {
    const keys = Object.keys(examples[0]![side]).sort()
    if (examples.some((e) => !same(Object.keys(e[side]).sort(), keys)))
      throw new Error('DISCOVER_FIELDS')
    if (keys.some((k) => new Set(training.map((e) => e[side][k])).size < 2))
      throw new Error('DISCOVER_VARIATION')
    return keys
  }
  const inputs = fields('input'),
    outputs = fields('output')
  if (inputs.length > 4 || probes.some((p) => !same(Object.keys(p).sort(), inputs)))
    throw new Error('DISCOVER_FIELDS')
  const identity = (r: Row) => JSON.stringify(inputs.map((k) => r[k]!.normalize('NFC')))
  const seen = new Set<string>()
  for (const r of [...examples.map((e) => e.input), ...probes]) {
    const id = identity(r)
    if (seen.has(id)) throw new Error('DISCOVER_VARIATION')
    seen.add(id)
  }
  return { q, training, inputs, outputs, identity, seen, check: examples.at(-2)! }
}
export type GraphRequest = ReturnType<typeof parseGraph>
