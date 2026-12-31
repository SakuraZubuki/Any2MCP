import { isDeepStrictEqual as same } from 'node:util'
import type { Capability } from '../../capability.js'
import type { inferBundle } from '../../generate/index.js'
import type { CheckSignals } from '../../generate/infer.js'
import { parseProject } from '../../generate/project.js'
import { invocationId, producer } from '../../generate/occurrences.js'
import type { GraphRequest, Row } from './request.js'
import type { Candidate, Node } from './search.js'

const changed = () => new Error('DISCOVER_GRAPH_CHANGED')
function stepName(n: Node, i: number) {
  return n.op.tool?.name ?? 'link_' + (i + 1)
}

// Keep only the outputs used as arguments or public answers. Never serialize
// the training vectors, transient node numbers or candidate cells in a report.
export function describeGraph(c: Candidate) {
  const needs = new Set([
    ...Object.values(c.outputs),
    ...c.nodes.flatMap((n) => Object.values(n.args)),
  ])
  const names = c.nodes.map(stepName)
  const uses = Math.max(...names.map((k) => names.filter((n) => n === k).length))
  const ids = new Map(c.nodes.map((n, i) => [n.id, invocationId(names[i]!, i, uses)]))
  function translate(args: Row) {
    return Object.fromEntries(
      Object.entries(args).map(([key, ref]) => {
        const [owner, field] = ref.split('.')
        return [key, (owner === 'input' ? owner : ids.get(owner!)) + '.' + field]
      }),
    )
  }
  const steps = c.nodes.map((node, i) => {
    const op = node.op
    const step = { id: ids.get(node.id)!, tool: names[i]!, args: translate(node.args) }
    if (op.tool)
      return {
        ...step,
        kind: 'catalog' as const,
        source: op.tool.id,
        fingerprint: op.tool.fingerprint,
      }
    const { position, source, id } = op.lookup![0]!
    if (source.kind === 'catalog') throw changed()
    const fields = op.lookup!.flatMap(({ position: { key, column } }, j) => {
      const alias = op.outputs[j]!
      return needs.has(node.id + '.' + alias) ? [{ alias, key, column }] : []
    })
    if (!fields.length) throw changed()
    return {
      ...step,
      kind: source.kind,
      source: id,
      fields,
      ...(source.kind === 'dataset' ? { snapshot: source.snapshot } : {}),
      ...(source.kind === 'spec' ? { operation: position.operation } : {}),
      ...(source.kind === 'table' ? { table: position.table, schema: position.schema } : {}),
    }
  })
  return { steps, outputs: translate(c.outputs), maxUsesPerTool: uses }
}
type Graph = ReturnType<typeof describeGraph>

function selectedBindings(graph: Graph) {
  const slots: Record<string, Record<string, string[]>> = {}
  for (const step of graph.steps) {
    const inputs = (slots[step.tool] ??= {})
    for (const [key, wire] of Object.entries(step.args)) {
      const refs = (inputs[key] ??= [])
      const ref = producer(wire, graph.steps)
      if (!refs.includes(ref)) refs.push(ref)
    }
  }
  const outputs = Object.fromEntries(
    Object.entries(graph.outputs).map(([key, ref]) => [key, [producer(ref, graph.steps)]]),
  )
  return { arguments: slots, outputs }
}

export function buildProject(
  lesson: GraphRequest,
  c: Candidate,
  checked: Map<string, string>,
  restricted = false,
) {
  const graph = describeGraph(c)
  const all = new Map<string, { kind: 'catalog'; name: string; from: string[] }>()
  const sources: unknown[] = []
  for (const [i, step] of graph.steps.entries()) {
    const node = c.nodes[i]!
    const from = [...new Set(Object.values(step.args).map((ref) => producer(ref, graph.steps)))]
    if (step.kind === 'catalog') {
      const prior = all.get(step.tool)
      if (prior) prior.from = [...new Set([...prior.from, ...from])]
      else {
        const source = { kind: 'catalog' as const, name: step.tool, from }
        all.set(step.tool, source)
        sources.push(source)
      }
      continue
    }
    const base = node.op.lookup![0]!.source
    const ref = node.args.key!
    const training = c.signals.get(ref)!
    const seen = new Map<string, Row>()
    const examples = []
    for (const [j, key] of [...training, checked.get(ref)!].entries()) {
      const check = j === training.length
      const output = Object.fromEntries(
        step.fields.map(({ alias }) => {
          const field = node.id + '.' + alias
          return [alias, check ? checked.get(field)! : c.signals.get(field)![j]!]
        }),
      )
      const normalized = key.normalize('NFC')
      if (seen.has(normalized)) {
        if (check) throw new Error('DISCOVER_FRESH_HOLDOUT_REQUIRED')
        if (!same(seen.get(normalized), output)) throw changed()
        continue
      }
      seen.set(normalized, output)
      examples.push({ input: { key }, output })
    }
    if (examples.length < 3) throw new Error('DISCOVER_BRANCH_VARIATION')
    sources.push({
      ...base,
      kind: base.kind === 'spec' ? 'spec-examples' : base.kind,
      name: step.tool,
      from,
      examples,
    })
  }
  const project = parseProject({
    version: 1,
    name: lesson.q.name,
    sources,
    examples: lesson.q.examples,
    ...(restricted ? { bindings: selectedBindings(graph) } : {}),
    maxSteps: graph.steps.length,
    maxUsesPerTool: graph.maxUsesPerTool,
  })
  return { graph, project }
}

// Compare computation trees rather than incidental topological order. Every
// operand slot and the exact output selector of every dependency matter.
type Wiring = { steps: { tool: string; id: string; args: Record<string, unknown> }[]; outputs: Row }
export function expressions(graph: Wiring, visit?: (id: string, term: string) => void) {
  const nodes = new Map<string, unknown>()
  const reference = (ref: unknown): unknown => {
    if (typeof ref !== 'string') throw changed()
    const [owner, field] = ref.split('.')
    if (!owner || !field) throw changed()
    if (owner === 'input') return ['input', field]
    if (!nodes.has(owner)) throw changed()
    return [nodes.get(owner), field]
  }
  const links = (args: Record<string, unknown>) =>
    Object.keys(args)
      .sort()
      .map((k) => [k, reference(args[k])])
  for (const step of graph.steps) {
    if (nodes.has(step.id)) throw changed()
    const term = [step.tool, links(step.args)]
    nodes.set(step.id, term)
    visit?.(step.id, JSON.stringify(term))
  }
  return {
    nodes: [...nodes.values()].map((n) => JSON.stringify(n)).sort(),
    outputs: links(graph.outputs),
  }
}
// Correlate fresh MCP values with what discovery saw, even if independent
// calls were scheduled differently. Keep examples out of deployment evidence.
export function compareSignals(
  c: Candidate,
  graph: Graph,
  checked: Map<string, string>,
): CheckSignals {
  const needed = new Set([
    ...Object.values(c.outputs),
    ...c.nodes.flatMap((n) => Object.values(n.args)),
  ])
  const original = new Map<string, string>()
  expressions(graph, (id, term) => original.set(id, term))
  return (workflow, columns) => {
    const fresh = new Map<string, string>()
    expressions(workflow, (id, term) => fresh.set(term, id))
    for (const [i, node] of c.nodes.entries()) {
      const id = fresh.get(original.get(graph.steps[i]!.id)!)
      if (!id) throw changed()
      for (const [ref, training] of node.signals) {
        if (!needed.has(ref)) continue
        const field = ref.slice(node.id.length)
        if (!same(columns.get(id + field), [...training, checked.get(ref)])) throw changed()
      }
    }
  }
}
function selectedCorrectly(step: Graph['steps'][number], node: Node, cap: Capability) {
  if (step.kind === 'catalog') return cap.evidence.fingerprint === step.fingerprint
  const src = node.op.lookup![0]!.source
  const c = cap.contract
  if (
    !same(c.provider, step.kind) ||
    !('outputs' in c) ||
    !same(
      c.outputs.map((o) => o.name),
      step.fields.map((o) => o.alias),
    )
  )
    return false
  const key = step.fields[0]!.key
  const cols = step.fields.map((f) => f.column)
  if (src.kind === 'dataset' && c.provider === 'dataset')
    return c.sourceDigest === src.snapshot && c.keyColumn === key && same(c.selected, cols)
  if (src.kind === 'table' && c.provider === 'table')
    return (
      cap.origin + cap.path === src.url &&
      c.projection?.schemaDigest === step.schema &&
      same(
        c.projection?.positions,
        [key, ...cols].map((n) => Number(n) - 1),
      )
    )
  if (src.kind === 'spec' && c.provider === 'spec')
    return (
      cap.origin === src.origin &&
      c.operation === step.operation &&
      c.lookup?.key === key &&
      same(
        c.examples?.bindings,
        step.fields.map(({ column, alias }) => ({ alias, column })),
      )
    )
  return false
}
// Re-learning can select a different operation with equivalent samples.
// Verify the prepared declarations *before* allowing any fresh MCP handoff.
export function checkIdentities(chosen: Candidate, graph: Graph, selected: Capability[]) {
  if (new Set(graph.steps.map((s) => s.tool)).size !== selected.length) throw changed()
  for (const [i, step] of graph.steps.entries()) {
    const cap = selected.find((t) => t.name === step.tool)
    if (!cap || !selectedCorrectly(step, chosen.nodes[i]!, cap)) throw changed()
  }
}
export function verifyGraph(
  chosen: Candidate,
  graph: Graph,
  { workflow, selected }: Awaited<ReturnType<typeof inferBundle>>,
) {
  if (!same(expressions(graph), expressions(workflow))) throw changed()
  checkIdentities(chosen, graph, selected)
}
