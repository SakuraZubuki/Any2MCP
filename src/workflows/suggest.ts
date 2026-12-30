import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { compatible, fields, intersect, shape, type Scalar, type Shape } from './contracts.js'
import { planWorkflow } from './index.js'

const hint = z
  .strictObject({
    tool: identifier.optional(),
    intent: z
      .string()
      .trim()
      .max(96)
      .regex(/^[a-zA-Z0-9]+(?:[ _-]+[a-zA-Z0-9]+)*$/)
      .optional(),
    from: identifier.optional(),
    as: identifier.optional(),
    output: identifier.optional(),
  })
  .refine((item) => Boolean(item.tool) !== Boolean(item.intent))

const requestSchema = z.strictObject({
  target: identifier,
  inputs: z
    .record(identifier, z.unknown())
    .transform((raw) =>
      Object.fromEntries(
        Object.entries(raw).map(([key, value]) => [
          key,
          typeof value === 'string' ? { type: value } : value,
        ]),
      ),
    )
    .pipe(fields)
    .refine((x) => Object.keys(x).length <= 16),
  via: z
    .array(z.preprocess((value) => (typeof value === 'string' ? { tool: value } : value), hint))
    .max(7)
    .default([]),
  allowWrite: z.boolean().default(false),
  maxSteps: z.int().min(1).max(8).default(5),
})
type Request = z.infer<typeof requestSchema>
type Via = z.infer<typeof hint>
type Op = { name: string; inputs: Shape; outputs: Shape; read: boolean; via?: Via }
type Slot = { op: Op; key: string }
type Source = { op?: Op; key: string; spec: Scalar }
type Link = { source: Source; slot: Slot; reason: string }
type Solution = { links: Link[]; ops: Op[]; cost: number }

function tokens(s: string) {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[ _-]+/)
}

function descriptor(tool: Tool): Op | undefined {
  const read = tool.annotations?.readOnlyHint
  if (
    !identifier.safeParse(tool.name).success ||
    read === undefined ||
    (read && tool.annotations?.destructiveHint)
  )
    return
  try {
    const inputs = shape(tool.inputSchema, tool.name),
      outputs = shape(tool.outputSchema, tool.name)
    if (
      inputs.required.length <= 16 &&
      outputs.required.length > 0 &&
      outputs.required.length <= 16
    )
      return { name: tool.name, inputs, outputs, read }
  } catch {
    // Unsupported shapes outside the requested path need not block a valid plan.
    return
  }
}

async function available(client: Client) {
  const names = new Set<string>()
  const cursors = new Set<string>()
  const ops: Op[] = []
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor }).catch(() => {
      throw new Error('CATALOG_UNAVAILABLE')
    })
    for (const tool of page.tools) {
      if (names.has(tool.name)) throw new Error('DUPLICATE_TOOL')
      names.add(tool.name)
      if (names.size > 512) throw new Error('CATALOG_LIMIT')
      const op = descriptor(tool)
      if (op) ops.push(op)
    }
    cursor = page.nextCursor
    if (cursor !== undefined) {
      if (cursors.size >= 32 || cursors.has(cursor)) throw new Error('INVALID_CATALOG_CURSOR')
      cursors.add(cursor)
    }
  } while (cursor !== undefined)
  return ops.sort((a, b) => a.name.localeCompare(b.name))
}

function anchors(req: Request, ops: Op[]) {
  const target = ops.find((op) => op.name === req.target)
  if (!target) throw new Error('TARGET_NOT_AUTHORIZED_OR_UNSUPPORTED')
  if (req.allowWrite === target.read) throw new Error('WRITE_PERMISSION_MISMATCH')
  const reads = ops.filter((op) => op !== target && op.read)
  const required = req.via.map((via) => {
    const matches = reads.filter((op) =>
      via.tool
        ? op.name === via.tool
        : tokens(via.intent!).every((t) => tokens(op.name).includes(t)),
    )
    if (!matches.length) throw new Error('REQUIRED_READ_NOT_AUTHORIZED_OR_UNSUPPORTED')
    if (matches.length > 1)
      throw new Error(
        'AMBIGUOUS_INTENT: ' +
          matches
            .slice(0, 5)
            .map((op) => op.name)
            .join(', '),
      )
    const op = matches[0]!
    if (
      op.via ||
      (via.from && (!Object.hasOwn(req.inputs, via.from) || op.inputs.required.length !== 1)) ||
      (via.output && (!via.as || !op.outputs.required.includes(via.output))) ||
      (via.as && !via.output && op.outputs.required.length !== 1)
    )
      throw new Error('INVALID_VIA')
    op.via = via
    return op
  })
  return { target, reads, required }
}

// A generic text slot alone is not evidence that every text filter in a catalog belongs in a graph.
const generic = new Set(['text', 'value', 'result', 'data', 'output', 'input'])
function match(source: Source, slot: Slot) {
  const { op, key } = source,
    target = slot.op
  if (target.via?.from)
    return !op && key === target.via.from ? { reason: 'explicit-input', cost: 0 } : undefined
  if (op?.via?.as)
    return (!op.via.output || op.via.output === key) && op.via.as === slot.key
      ? { reason: 'explicit-output', cost: 0 }
      : undefined
  const field = tokens(slot.key).join('_')
  if (tokens(key).join('_') === field && (!op || op.via || !generic.has(field)))
    return { reason: 'field-name', cost: 0 }
  if (op && !generic.has(field) && generic.has(key) && tokens(op.name).includes(field))
    return { reason: 'tool-name', cost: 2 }
  if (target.via && !op && tokens(target.name).includes(key))
    return { reason: 'input-semantics', cost: 2 }
  if (op?.via || (!op && target.via)) return { reason: 'required-tool-compatible-type', cost: 20 }
}

function endpoint(source: Source) {
  return (source.op?.name ?? '$input') + '.' + source.key
}

// Backward search. Only introduce a read when at least one of its outputs is consumed.
// The current branch is bounded in tools, fields and explored states. No partial winner
// is returned if we cannot rule out competing solutions within that budget.
function search(req: Request, ops: Op[]) {
  const { target, reads, required } = anchors(req, ops)
  const sources: Source[] = Object.entries(req.inputs).map(([key, spec]) => ({ key, spec }))
  for (const op of reads)
    for (const key of op.outputs.required)
      sources.push({ op, key, spec: op.outputs.properties[key]! })
  const slots = (op: Op) => op.inputs.required.map((key) => ({ op, key }))
  let states = 0,
    trials = 0
  let best: Solution[] = []
  const used = new Set<Op>([target])
  const links: Link[] = []
  const consumers = new Map<Source, Scalar[]>()

  function visit(todo: Slot[], cost: number) {
    if (++states > 4096)
      throw new Error('SEARCH_LIMIT: narrow permissions or add explicit via hints')
    if (best[0] && cost > best[0].cost) return
    const missing = required.filter((op) => !used.has(op)).length
    if (used.size + missing > req.maxSteps) return
    const slot = todo[0]
    if (!slot) {
      if (missing || sources.some((source) => !source.op && !consumers.has(source))) return
      if (best[0] && cost < best[0].cost) best = []
      if (best.length < 4) best.push({ links: links.slice(), ops: [...used], cost })
      return
    }
    const spec = slot.op.inputs.properties[slot.key]!
    for (const source of sources) {
      if (++trials > 150000)
        throw new Error('SEARCH_LIMIT: narrow permissions or add explicit via hints')
      const op = source.op
      const fresh = op && !used.has(op)
      if (op === slot.op || (fresh && used.size === req.maxSteps)) continue
      const evidence = match(source, slot)
      if (!evidence) continue
      if (links.some((l) => l.source === source && l.slot.op === slot.op)) continue
      if (op && !fresh && reachable(op, slot.op, links)) continue
      const prior = consumers.get(source) ?? []
      if (!intersect(source.spec, [...prior, spec])) continue
      if (fresh) used.add(op)
      consumers.set(source, [...prior, spec])
      links.push({ source, slot, reason: evidence.reason })
      visit(
        fresh ? [...slots(op), ...todo.slice(1)] : todo.slice(1),
        cost + evidence.cost + (fresh ? 1 : 0),
      )
      links.pop()
      if (prior.length) consumers.set(source, prior)
      else consumers.delete(source)
      if (fresh) used.delete(op)
    }
  }
  visit(slots(target), 0)
  if (!best.length)
    throw new Error('NO_WORKFLOW: check names, interfaces, constraints and maxSteps')
  if (best.length > 1) {
    const alternatives = best.map((s) =>
      s.links.map((l) => endpoint(l.source) + '→' + l.slot.op.name + '.' + l.slot.key),
    )
    const differences = alternatives.map((path) =>
      path.find((edge) => !alternatives.every((other) => other.includes(edge))),
    )
    throw new Error(
      'AMBIGUOUS_WORKFLOW: ' + differences.join(' | ') + '. Specify via with from/as.',
    )
  }
  return {
    solution: best[0]!,
    target,
    stats: {
      eligibleTools: ops.length,
      states,
      trials,
      steps: best[0]!.ops.length,
      cost: best[0]!.cost,
    },
  }
}

// Edges here point from a consumer back to the operation on which it depends.
function reachable(source: Op, destination: Op, links: Link[], seen = new Set<Op>()): boolean {
  if (seen.has(source)) return false
  seen.add(source)
  return (
    source === destination ||
    links.some(
      (l) =>
        l.slot.op === source && l.source.op && reachable(l.source.op, destination, links, seen),
    )
  )
}

// Publish the intersection at the graph boundary. A user may simply request
// "track": "string" and still obtain a precise enum from a demonstrated selector.
function narrow(spec: Scalar, consumers: Scalar[]) {
  const all = [spec, ...consumers]
  const values = all.find((s) => s.enum)?.enum?.filter((v) => all.every((s) => compatible(s, v)))
  const common = values ? { enum: values } : {}
  if (spec.type === 'boolean') return { ...spec, ...common }
  const numeric = spec.type !== 'string'
  const lower = numeric ? 'minimum' : 'minLength',
    upper = numeric ? 'maximum' : 'maxLength'
  const lows = all
    .flatMap((s) => (s.type === 'boolean' ? [] : [s.type === 'string' ? s.minLength : s.minimum]))
    .filter((x) => x !== undefined)
  const highs = all
    .flatMap((s) => (s.type === 'boolean' ? [] : [s.type === 'string' ? s.maxLength : s.maximum]))
    .filter((x) => x !== undefined)
  return {
    ...spec,
    ...common,
    ...(lows.length ? { [lower]: Math.max(...lows) } : {}),
    ...(highs.length ? { [upper]: Math.min(...highs) } : {}),
  }
}

function render(req: Request, solution: Solution, target: Op) {
  const ordered: Op[] = []
  function add(op: Op) {
    if (ordered.includes(op)) return
    for (const link of solution.links)
      if (link.slot.op === op && link.source.op) add(link.source.op)
    ordered.push(op)
  }
  add(target)
  let fallback = 'stage'
  while (ordered.some((op) => op.name === fallback)) fallback += '_'
  const id = (op: Op) => (op.name === 'input' ? fallback : op.name)
  const steps = ordered.map((op) => ({
    id: id(op),
    tool: op.name,
    args: Object.fromEntries(
      solution.links
        .filter((l) => l.slot.op === op)
        .map(({ slot, source }) => [
          slot.key,
          (source.op ? id(source.op) : 'input') + '.' + source.key,
        ]),
    ),
    ...(!op.read ? { write: true } : {}),
  }))
  const outputs = Object.fromEntries(target.outputs.required.map((k) => [k, id(target) + '.' + k]))
  const inputs = Object.fromEntries(
    Object.entries(req.inputs).map(([key, spec]) => {
      const consumers = solution.links
        .filter((l) => !l.source.op && l.source.key === key)
        .map((l) => l.slot.op.inputs.properties[l.slot.key]!)
      return [key, narrow(spec, consumers)]
    }),
  )
  return { version: 1, inputs, steps, outputs }
}

export async function suggestWorkflow(client: Client, request: unknown) {
  const parsed = requestSchema.safeParse(request)
  if (!parsed.success) throw new Error('INVALID_SUGGESTION_REQUEST')
  const req = parsed.data
  const { solution, target, stats } = search(req, await available(client))
  const workflow = render(req, solution, target)
  const plan = await planWorkflow(client, workflow)
  const explanation = solution.links.map(({ slot, reason }) => {
    const step = workflow.steps.find((s) => s.tool === slot.op.name)!
    return { from: step.args[slot.key]!, to: step.id + '.' + slot.key, reason }
  })
  return { workflow, plan, explanation, search: stats }
}
