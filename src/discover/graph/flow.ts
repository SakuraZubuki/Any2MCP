import { createHash } from 'node:crypto'
import { z } from 'zod'
import { loadTools, type Capability } from '../../capability.js'
import { isWrite } from '../../catalog.js'
import { identifier } from '../../primitives.js'
import { digest, readEvidence } from '../../generate/project.js'
import { parseGraph, type GraphRequest } from './request.js'
import type { Operation } from './operations.js'
import type { Node } from './search.js'

const id = z.int().min(1).max(16)
const rule = z.strictObject({
  from: z.union([id, z.string().regex(/^input\.[a-zA-Z][a-zA-Z0-9_]{0,62}$/)]),
  to: z.union([id, z.string().regex(/^output\.[a-zA-Z][a-zA-Z0-9_]{0,62}$/)]),
  field: z.union([z.int().positive(), z.string().min(1).max(256)]).optional(),
  argument: identifier.optional(),
})
const schema = z.strictObject({
  version: z.literal(1),
  scope: digest,
  rules: z.array(rule).min(1).max(256),
})
type Rule = z.infer<typeof rule>
export type FlowGate = {
  checkScope: (tools: Capability[]) => void
  permits: (from: string, nodes: Node[], to: Operation | string, argument?: string) => boolean
  evidence: () => { scope: string; digest: string; rules: number; filtered: number }
}
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const invalid = (): never => {
  throw new Error('DISCOVER_FLOW_POLICY')
}

// The digest covers source order and external identities, but not lesson
// examples. A new answer must not require re-authorizing an unchanged pool.
function inspect(r: GraphRequest, tools: Capability[]) {
  const sources = r.q.sources.map((source, i) => {
    const number = i + 1
    if (source.kind === 'dataset' && !source.snapshot) throw new Error('DISCOVER_FLOW_SNAPSHOT')
    if (source.kind === 'spec')
      return {
        id: number,
        kind: source.kind,
        origin: source.origin,
        candidates: source.candidates,
        documentDigest: hash(source.document),
      }
    if (source.kind !== 'catalog') return { id: number, ...source }
    const t = tools.find((c) => c.name === source.name)
    if (!t || isWrite(t) || !('outputs' in t.contract)) throw new Error('DISCOVER_CATALOG_SCOPE')
    return {
      id: number,
      ...source,
      provider: t.contract.provider,
      fingerprint: t.evidence.fingerprint,
      origin: t.origin,
      inputs: t.contract.inputs.map((x) => x.name),
      outputs: t.contract.outputs.map((x) => x.name),
    }
  })
  const details = { version: 1, name: r.q.name, inputs: r.inputs, outputs: r.outputs, sources }
  return { ...details, scope: hash(details) }
}
export async function previewDiscovery(file: string, directory: string) {
  const r = parseGraph(await readEvidence(file))
  const tools = r.q.sources.some((s) => s.kind === 'catalog') ? await loadTools(directory) : []
  const view = inspect(r, tools)
  return {
    ...view,
    training: r.training.length,
    sourceHoldout: 1,
    taskHoldout: 1,
    policy: { version: 1, scope: view.scope, rules: [] },
  }
}

function validate(r: Rule, v: ReturnType<typeof inspect>) {
  if (typeof r.from === 'string') {
    if (!v.inputs.includes(r.from.slice(6)) || r.field !== undefined || typeof r.to === 'string')
      invalid()
  } else {
    const s = v.sources[r.from - 1]
    if (!s) return invalid()
    if (r.field !== undefined) {
      if (s.kind === 'catalog' && (typeof r.field !== 'string' || !s.outputs.includes(r.field)))
        invalid()
      if (s.kind === 'spec' && typeof r.field !== 'string') invalid()
      if ((s.kind === 'dataset' || s.kind === 'table') && typeof r.field !== 'number') invalid()
    }
  }
  if (typeof r.to === 'string') {
    if (!v.outputs.includes(r.to.slice(7)) || r.argument !== undefined) invalid()
  } else {
    const s = v.sources[r.to - 1]
    if (!s) return invalid()
    if (
      r.argument !== undefined &&
      (s.kind === 'catalog' ? !s.inputs.includes(r.argument) : r.argument !== 'key')
    )
      invalid()
  }
}

export function sourceId(op: Operation) {
  return op.tool?.id ?? op.lookup![0]!.id
}
export function port(nodes: Node[], ref: string) {
  const [owner, field] = ref.split('.')
  if (owner === 'input') return { from: ref }
  const node = nodes.find((n) => n.id === owner)
  if (!node || !field) return invalid()
  const at = node.op.outputs.indexOf(field)
  if (at < 0) return invalid()
  return { from: sourceId(node.op), field: node.op.lookup?.[at]?.position.column ?? field }
}

// Resolve the external allowlist exactly once. A policy is never accepted
// inside the lesson, and passing a second consent flag cannot weaken it.
export async function openFlow(file: string, request: GraphRequest): Promise<FlowGate> {
  let policy: z.infer<typeof schema>
  try {
    if (typeof file !== 'string' || !file.length) return invalid()
    policy = schema.parse(await readEvidence(file))
  } catch {
    return invalid()
  }
  const { scope, rules } = policy
  const byDestination = new Map<string | number, Rule[]>()
  const distinct = new Set<string>()
  for (const r of rules) {
    const key = JSON.stringify(r)
    if (distinct.has(key)) invalid()
    distinct.add(key)
    const list = byDestination.get(r.to) ?? []
    list.push(r)
    byDestination.set(r.to, list)
  }
  let ready = false,
    filtered = 0,
    checks = 0
  return {
    checkScope(tools) {
      const view = inspect(request, tools)
      if (view.scope !== scope) throw new Error('DISCOVER_FLOW_SCOPE')
      for (const r of rules) validate(r, view)
      ready = true
    },
    permits(ref, nodes, to, argument) {
      if (!ready) return invalid()
      if (++checks > 1_000_000) throw new Error('DISCOVER_SEARCH_LIMIT')
      const dest = typeof to === 'string' ? to : sourceId(to)
      const p = port(nodes, ref)
      const allowed = byDestination
        .get(dest)
        ?.some(
          (r) =>
            r.from === p.from &&
            (r.field === undefined || r.field === p.field) &&
            (r.argument === undefined || r.argument === argument),
        )
      if (!allowed) filtered++
      return !!allowed
    },
    evidence: () => ({ scope, digest: hash(policy), rules: rules.length, filtered, checks }),
  }
}
