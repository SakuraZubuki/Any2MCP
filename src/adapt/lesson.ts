import { resolve, extname } from 'node:path'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import {
  endpoint,
  lessonExample,
  maxUsesPerTool,
  parseProject,
  readEvidence,
  row,
} from '../generate/project.js'
import { isPythonLibrary } from '../python/engine.js'
import { formats } from '../dataset/reader.js'

const pair = z.strictObject({ input: row, output: row })
const examples = z.array(pair).min(3).max(8)
const base = { name: identifier, from: z.array(z.string()).max(64).optional() }
const slot = z.union([
  z.strictObject({ ...base, examples }),
  z
    .strictObject({ ...base, check: pair })
    .transform(({ check, ...rest }) => ({ ...rest, examples: [check] })),
])
const lesson = z.strictObject({
  version: z.literal(1),
  name: identifier.refine((n) => n.toLowerCase() !== 'adapt'),
  sources: z.array(slot).min(1).max(8).optional(),
  examples: z.array(lessonExample).min(3).max(12),
  maxSteps: z.int().optional(),
  maxCalls: z.int().optional(),
  maxUsesPerTool,
})
export type Slot = z.infer<typeof slot>
export type Options = {
  source: string[]
  candidate?: string[]
  confirmRead?: boolean
  previous?: string
}
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('ADAPT_SOURCE')
}
function sources(o: Options) {
  const entries = new Map<string, { address: string; web: boolean; candidates: string[] }>()
  requireValid(o.source.length >= 1 && o.source.length <= 8)
  for (const item of o.source) {
    const i = item.indexOf('=')
    const name = item.slice(0, i),
      value = item.slice(i + 1)
    requireValid(
      i > 0 &&
        identifier.safeParse(name).success &&
        !entries.has(name) &&
        value.length &&
        value.length <= 4096 &&
        !/[\x00-\x1f\x7f]/.test(value),
    )
    const web = endpoint.safeParse(value).success
    if (!web && !isPythonLibrary(value))
      requireValid(
        !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) &&
          [...formats, 'sqlite3', 'db', 'py', 'wasm', 'js', 'cjs'].includes(
            extname(value).slice(1).toLowerCase(),
          ),
      )
    entries.set(name, {
      address: web || isPythonLibrary(value) ? value : resolve(value),
      web,
      candidates: [],
    })
  }
  for (const value of o.candidate ?? []) {
    const [name, method, ...rest] = value.split('.')
    const entry = entries.get(name!)
    if (
      !entry ||
      !method ||
      rest.length ||
      !identifier.safeParse(method).success ||
      entry.web ||
      (!isPythonLibrary(entry.address) &&
        !['.py', '.js', '.cjs'].includes(extname(entry.address))) ||
      entry.candidates.length >= 8 ||
      entry.candidates.includes(method)
    )
      throw new Error('ADAPT_CANDIDATE')
    entry.candidates.push(method)
  }
  if ([...entries.values()].some((e) => e.web) && !o.confirmRead)
    throw new Error('ADAPT_CONFIRM_READ')
  return entries
}
export async function routeLesson(file: string, o: Options) {
  const supplied = sources(o)
  const parsed = lesson.safeParse(await readEvidence(file))
  if (!parsed.success) throw new Error('ADAPT_LESSON')
  const input = parsed.data
  const slots: Slot[] = input.sources ?? [
    {
      name: [...supplied.keys()][0]!,
      examples: input.examples.map(({ input, output }) => ({ input, output })),
    },
  ]
  requireValid(slots.length === supplied.size && slots.every((s) => supplied.has(s.name)))
  const project = parseProject({
    ...input,
    sources: slots.map(({ name, from }) => ({ name, kind: 'catalog', from })),
  })
  const fields = new Set(Object.keys(input.examples[0]!.input).map((k) => 'input.' + k))
  for (const s of slots) {
    if (s.examples.length === 1) {
      const entry = supplied.get(s.name)!
      // A stand-alone check is sufficient only when the chosen program
      // already includes a distinct training corpus for that signature.
      if (
        entry.web ||
        !['.js', '.cjs'].includes(extname(entry.address)) ||
        entry.candidates.length !== 1
      )
        throw new Error('ADAPT_DOCUMENTATION_REQUIRED')
    } else {
      if (!examples.safeParse(s.examples).success) throw new Error('ADAPT_EXAMPLES')
      parseProject({
        version: 1,
        name: input.name,
        examples: s.examples,
        sources: [{ name: s.name, kind: 'catalog' }],
      })
    }
    for (const k of Object.keys(s.examples[0]!.output)) fields.add(s.name + '.' + k)
  }
  for (const s of slots)
    if (
      s.from?.some(
        (f) =>
          !fields.has(f) || ((project.maxUsesPerTool ?? 1) === 1 && f.startsWith(s.name + '.')),
      )
    )
      throw new Error('ADAPT_FLOW')
  return {
    project,
    slots,
    targets: slots.map(({ name }) => {
      const entry = supplied.get(name)!
      return { ...entry, name, candidates: entry.candidates.sort() }
    }),
  }
}
export type Target = Awaited<ReturnType<typeof routeLesson>>['targets'][number]
