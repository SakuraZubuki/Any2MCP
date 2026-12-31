import { isDeepStrictEqual as same } from 'node:util'
import type { Capability } from '../capability.js'
import { parseProject } from '../generate/project.js'
import type { inferBundle } from '../generate/index.js'
import type { Discovery, Edge } from './request.js'

function resultField(edge: Edge) {
  return edge.source.kind === 'catalog' ? String(edge.position.column) : 'picked'
}
function operation(edge: Edge, i: number) {
  return edge.source.kind === 'catalog' ? edge.source.name : 'link_' + (i + 1)
}
// The selected links are still hypotheses. Relearn each operation from
// scratch with the normal adapters, then require the exact selected identity.
export function projectFor(lesson: Discovery, path: Edge[], vectors: string[][], check: string[]) {
  const { request, input } = lesson
  const observations = vectors.map((column, i) => [...column, check[i]!])
  let ref = 'input.' + input
  const sources = path.map((edge, i) => {
    const { source } = edge
    const name = operation(edge, i)
    const from = [ref]
    ref = name + '.' + resultField(edge)
    if (source.kind === 'catalog') return { ...source, from }
    const examples = observations[i]!.map((key, j) => ({
      input: { key },
      output: { picked: observations[i + 1]![j]! },
    }))
    return {
      ...source,
      name,
      from,
      examples,
      kind: source.kind === 'spec' ? 'spec-examples' : source.kind,
    }
  })
  const examples = request.examples.map(({ input, output }, i) => ({
    input,
    output,
    ...(path.length > 1 && i < request.examples.length - 1
      ? { via: observations.slice(1, -1).map((col) => col[i]!) }
      : {}),
  }))
  return parseProject({ version: 1, name: request.name, sources, examples, maxSteps: path.length })
}
function pinned(edge: Edge, cap: Capability) {
  const { source, position: p } = edge
  const c = cap.contract
  if (source.kind === 'catalog') return cap.evidence.fingerprint === edge.fingerprint
  if (source.kind === 'dataset' && c.provider === 'dataset')
    return (
      c.sourceDigest === source.snapshot && c.keyColumn === p.key && same(c.selected, [p.column])
    )
  if (source.kind === 'table' && c.provider === 'table')
    return (
      cap.origin + cap.path === source.url &&
      c.projection?.schemaDigest === p.schema &&
      same(c.projection?.positions, [Number(p.key) - 1, Number(p.column) - 1])
    )
  if (source.kind === 'spec' && c.provider === 'spec')
    return (
      cap.origin === source.origin &&
      c.operation === p.operation &&
      c.lookup?.key === p.key &&
      same(c.examples?.bindings, [{ alias: 'picked', column: p.column }])
    )
  return false
}
export function checkRoute(
  lesson: Discovery,
  path: Edge[],
  { selected, workflow }: Awaited<ReturnType<typeof inferBundle>>,
) {
  const changed = () => new Error('DISCOVER_ROUTE_CHANGED')
  if (selected.length !== path.length || workflow.steps.length !== path.length) throw changed()
  let ref = 'input.' + lesson.input
  for (const [i, edge] of path.entries()) {
    const step = workflow.steps[i]!
    const name = operation(edge, i)
    const cap = selected.find((c) => c.name === name)
    const arg = edge.source.kind === 'catalog' ? String(edge.position.key) : 'key'
    if (
      !cap ||
      !pinned(edge, cap) ||
      step.id !== name ||
      step.tool !== name ||
      !same(step.args, { [arg]: ref })
    )
      throw changed()
    ref = name + '.' + resultField(edge)
  }
  if (!same(workflow.outputs, { [lesson.output]: ref })) throw changed()
}
