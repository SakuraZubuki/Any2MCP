import { bindings, checkBindingFields } from './bindings.js'
import { checkDirections, conversions } from './conversions.js'
import { parseJson } from '../strict-json.js'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { identifier, localOrigin, pathName } from '../primitives.js'
import { parameter } from '../json/contract.js'

export const endpoint = z
  .string()
  .max(320)
  .refine((value) => {
    try {
      const { origin, pathname } = new URL(value)
      return (
        origin + pathname === value &&
        localOrigin.safeParse(origin).success &&
        pathName.safeParse(pathname).success
      )
    } catch {
      return false
    }
  })
const base = {
  name: identifier.refine((v) => v !== 'input'),
  // An optional data-flow boundary. An empty list permits only zero-argument or fixed-enum calls.
  from: z
    .array(
      z
        .string()
        .max(127)
        .refine((v) => {
          const parts = v.split('.')
          return parts.length === 2 && parts.every((p) => identifier.safeParse(p).success)
        }),
    )
    .max(64)
    .optional(),
}
export const digest = z.string().regex(/^[0-9a-f]{64}$/)
export const editDepth = z.union([z.literal(1), z.literal(2)]).optional()
export const approvedOperations = z
  .array(identifier)
  .min(1)
  .max(8)
  .refine((a) => new Set(a).size === a.length)
const source = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('dataset'),
    snapshot: digest.optional(),
    examples: z.json(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('filter'),
    profile: digest.optional(),
    examples: z.json(),
  }),
  z.strictObject({ ...base, kind: z.literal('editor'), maxSteps: editDepth, examples: z.json() }),
  z.strictObject({ ...base, kind: z.literal('vim'), maxSteps: editDepth, examples: z.json() }),
  z.strictObject({
    ...base,
    kind: z.literal('spec-examples'),
    origin: localOrigin,
    document: z.json(),
    candidates: approvedOperations,
    examples: z.json(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('python'),
    snapshot: digest,
    candidates: approvedOperations,
    examples: z.json(),
  }),
  z.strictObject({ ...base, kind: z.literal('catalog') }),
  z.strictObject({ ...base, kind: z.literal('wizard'), url: endpoint, examples: z.json() }),
  z.strictObject({ ...base, kind: z.literal('widget'), url: endpoint, examples: z.json() }),
  z.strictObject({ ...base, kind: z.literal('table'), url: endpoint, examples: z.json() }),
  z.strictObject({ ...base, kind: z.literal('json'), url: endpoint, examples: z.json() }),
  z.strictObject({
    ...base,
    kind: z.literal('rpc'),
    url: endpoint,
    document: z.json(),
    operation: identifier,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('graphql'),
    url: endpoint,
    sdl: z.string().min(1).max(131072),
    operation: identifier,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('spec'),
    origin: localOrigin,
    lookupKey: identifier.optional(),
    document: z.json(),
    operation: identifier,
  }),
])
export const maxCandidates = 256
const textValue = z
  .string()
  .max(4096)
  .refine((s) => !s.includes('\0') && Buffer.from(s).toString() === s)
export const row = z
  .record(parameter, textValue)
  .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 8)
// Each string is an observed handoff. The tool name and field are deliberately absent.
export const lessonExample = z.strictObject({
  input: row,
  output: row,
  via: z
    .array(textValue)
    .min(1)
    .max(3)
    .optional()
    .describe(
      'One observed value passed to the next operation per transition. Training only. Never include on the last example.',
    ),
})
export const maxUsesPerTool = z
  .int()
  .min(1)
  .max(4)
  .optional()
  .describe(
    'Maximum invocations of each approved read-only operation in the learned workflow. Defaults to 1. Set to 2 for paired lookups. maxSteps still bounds the whole workflow.',
  )
const project = z.strictObject({
  version: z.literal(1),
  name: identifier.refine((v) => !['mcp', 'report', 'input'].includes(v.toLowerCase())),
  sources: z.union([
    z.array(source).min(1).max(8),
    z.literal('granted').transform((): z.infer<typeof source>[] => []),
  ]),
  examples: z.array(lessonExample).min(3).max(12),
  conversions,
  bindings: bindings.optional(),
  maxUsesPerTool,
  maxSteps: z.int().min(1).max(4).default(3),
  maxCalls: z.int().min(1).max(512).default(128),
})
export type Project = z.infer<typeof project>
export type Training = Omit<Project, 'examples'> & { training: Project['examples'] }

export function parseProject(value: unknown): Project {
  const parsed = project.safeParse(value)
  if (!parsed.success) throw new Error('GENERATE_INVALID_PROJECT')
  const p = parsed.data
  const traces = p.examples.flatMap((example) => (example.via ? [example.via] : []))
  if (traces.length) {
    const count = traces[0]!.length
    if (
      p.examples.at(-1)?.via ||
      traces.length < 2 ||
      traces.some((values) => values.length !== count) ||
      count >= p.maxSteps ||
      (p.sources.length && p.sources.length * (p.maxUsesPerTool ?? 1) <= count) ||
      traces[0]!.some((_, i) => new Set(traces.map((values) => values[i])).size < 2)
    )
      throw new Error('GENERATE_INVALID_HANDOFFS')
  }
  if (p.conversions) checkDirections(p.conversions, traces[0]?.length ?? 0)
  const names = [p.name, ...p.sources.map((s) => s.name)]
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length)
    throw new Error('GENERATE_DUPLICATE_NAME')
  for (const side of ['input', 'output'] as const) {
    const keys = Object.keys(p.examples[0]![side]).sort()
    if (p.examples.some((e) => Object.keys(e[side]).sort().join() !== keys.join()))
      throw new Error('GENERATE_FIELDS')
    if (keys.some((k) => new Set(p.examples.slice(0, -1).map((e) => e[side][k])).size < 2))
      throw new Error('GENERATE_VARY_TRAINING')
    if (
      side === 'input' &&
      new Set(p.examples.map((e) => JSON.stringify(keys.map((k) => e.input[k])))).size !==
        p.examples.length
    )
      throw new Error('GENERATE_DUPLICATE_INPUT')
  }
  if (p.bindings) checkBindingFields(p.bindings, p.sources, p.examples[0]!, p.maxUsesPerTool)
  return p
}
export async function readEvidence(file: string) {
  let raw
  try {
    const bytes = await readFile(file)
    if (bytes.length > 2 * 1024 * 1024) throw new Error()
    raw = parseJson(bytes)
  } catch {
    throw new Error('GENERATE_INVALID_PROJECT_FILE')
  }
  return raw
}
export async function readProject(file: string) {
  return parseProject(await readEvidence(file))
}
export function projectSuite(p: Project) {
  return {
    version: 1,
    cases: p.examples.map(({ input, output }, i) => ({
      name: 'example_' + (i + 1),
      tool: p.name,
      input,
      expected: output,
    })),
  }
}
