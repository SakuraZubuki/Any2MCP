import { z } from 'zod'
import { isDeepStrictEqual as same } from 'node:util'
import { identifier, localOrigin } from '../primitives.js'
import {
  approvedOperations,
  digest,
  editDepth,
  endpoint,
  lessonExample,
  parseProject,
  readEvidence,
} from './project.js'

// An observation describes a value at a software boundary. Source-specific
// selectors, executable paths, commands and argument bindings are absent.
const reader = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('dataset'), snapshot: digest.optional() }),
  z.strictObject({ kind: z.literal('table'), url: endpoint }),
  z.strictObject({
    kind: z.literal('spec'),
    origin: localOrigin,
    document: z.json(),
    candidates: approvedOperations,
  }),
  z.strictObject({ kind: z.literal('editor'), maxSteps: editDepth }),
  z.strictObject({ kind: z.literal('vim'), maxSteps: editDepth }),
  z.strictObject({ kind: z.literal('filter'), profile: digest.optional() }),
])
const lesson = z.strictObject({
  version: z.literal(1),
  name: identifier,
  routes: z.array(z.array(reader).min(1).max(4)).min(1).max(4),
  examples: z.array(lessonExample).min(4).max(12),
})
const transform = (s: z.infer<typeof reader>) =>
  s.kind === 'filter' || s.kind === 'editor' || s.kind === 'vim'

export function compileLesson(data: unknown) {
  const parsed = lesson.safeParse(data)
  if (!parsed.success) throw new Error('LESSON_INVALID')
  const { routes, examples, name } = parsed.data
  const width = routes[0]!.length
  const training = examples.slice(0, -1)
  if (
    routes.some((r) => r.length !== width) ||
    examples.at(-1)?.via ||
    training.some((e) => (e.via?.length ?? 0) !== width - 1)
  )
    throw new Error('LESSON_BOUNDARIES')
  if (routes.some((r, i) => routes.slice(0, i).some((other) => same(r, other))))
    throw new Error('LESSON_DUPLICATE_ROUTE')
  if (routes.some((r) => r.some(transform)) && training.length > 8)
    throw new Error('LESSON_TRANSFORM_LIMIT')
  const [key] = Object.keys(examples[0]!.input)
  const outputs = Object.keys(examples[0]!.output)
  if (
    !key ||
    Object.keys(examples[0]!.input).length !== 1 ||
    (outputs.length !== 1 && routes.some((r) => transform(r.at(-1)!)))
  )
    throw new Error('LESSON_FIELDS')
  if (routes.length > 1 && routes.some((_, i) => name.toLowerCase() === 'route_' + (i + 1)))
    throw new Error('LESSON_NAME')
  const projects = routes.map((route, i) => {
    let ref = 'input.' + key
    const sources = route.map((stage, j) => {
      const operation = 'step_' + (j + 1) + '_' + stage.kind
      if (name.toLowerCase() === operation) throw new Error('LESSON_NAME')
      const from = [ref]
      ref = operation + '.' + (transform(stage) ? 'text' : 'observed')
      const samples = training.map((e) => {
        const input = j === 0 ? e.input[key] : e.via![j - 1]
        const last = j === width - 1
        const output = last ? e.output : { observed: e.via![j] }
        if (transform(stage)) return { input, output: last ? e.output[outputs[0]!] : e.via![j] }
        return { input: { key: input }, output }
      })
      return {
        ...stage,
        kind: stage.kind === 'spec' ? 'spec-examples' : stage.kind,
        name: operation,
        from,
        examples: samples,
      }
    })
    return parseProject({
      version: 1,
      name: routes.length === 1 ? name : 'route_' + (i + 1),
      sources,
      examples,
      maxSteps: width,
    })
  })
  return {
    projects,
    agreeAs: routes.length === 1 ? undefined : name,
    preview: {
      name,
      input: key,
      outputs,
      observations: { training: training.length - 1, sourceHoldout: 1, taskHoldout: 1 },
      routes: routes.map((r, i) => ({
        task: projects[i]!.name,
        steps: r.map((s) => {
          if (s.kind === 'spec') return { kind: s.kind, origin: s.origin, candidates: s.candidates }
          return s
        }),
      })),
    },
  }
}
export async function readLesson(file: string) {
  return compileLesson(await readEvidence(file))
}
