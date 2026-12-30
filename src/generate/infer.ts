import { isDeepStrictEqual as same } from 'node:util'
import type { z } from 'zod'
import type { Capability } from '../capability.js'
import { planWorkflow, type workflowDefinition, type WorkflowPeer } from '../workflows/index.js'
import { checkValues, compatible, shape, type Scalar, type Shape } from '../workflows/contracts.js'
import type { Training } from './project.js'

type Graph = z.infer<typeof workflowDefinition>
type Step = Graph['steps'][number]
type Wire = Step['args'][string]
type Columns = Map<string, string[]>
type State = { steps: Step[]; columns: Columns }
type Operation = { name: string; inputs: Shape; outputs: Shape; from?: string[] }

// Enumerate lazily. Distinct references with equal training values must stay
// distinct, including when their underlying calls are served by the same cache.
function* product<T>(
  options: [string, T[]][],
  i = 0,
  row: Record<string, T> = {},
): Generator<Record<string, T>> {
  if (i === 0 && options.some(([, values]) => !values.length)) return
  if (i === options.length) {
    yield { ...row }
    return
  }
  const [name, values] = options[i]!
  for (const value of values) {
    row[name] = value
    yield* product(options, i + 1, row)
  }
}
function assignments(op: Operation, columns: Columns) {
  const choices = op.inputs.required.map((key): [string, Wire[]] => {
    const spec = op.inputs.properties[key]!
    const wires: Wire[] = []
    for (const [ref, values] of columns) {
      if (op.from && !op.from.includes(ref)) continue
      if (values.every((v) => compatible(spec, v))) wires.push(ref)
    }
    if (spec.type === 'string')
      for (const constant of spec.enum ?? [])
        if (/^[A-Za-z0-9_-]{1,64}$/.test(constant) && compatible(spec, constant))
          wires.push({ constant })
    return [key, wires]
  })
  return product(choices)
}
function results(columns: Columns, expected: Columns) {
  return product(
    [...expected].map(([field, goal]): [string, string[]] => [
      field,
      [...columns]
        .filter(([key, data]) => !key.startsWith('input.') && same(data, goal))
        .map(([key]) => key),
    ]),
  )
}
function inputSchema(steps: Step[], ops: Operation[], fields: string[]) {
  const entries = fields.map((key): [string, Scalar] => {
    const specs = steps.flatMap((step) => {
      const op = ops.find((o) => o.name === step.tool)!
      return Object.entries(step.args)
        .filter(([, v]) => v === 'input.' + key)
        .map(([k]) => op.inputs.properties[k]!)
    })
    const minLength = Math.max(
      0,
      ...specs.map((s) => (s.type === 'string' ? (s.minLength ?? 0) : 0)),
    )
    const maxLength = Math.min(
      4096,
      ...specs.map((s) => (s.type === 'string' ? (s.maxLength ?? 4096) : 4096)),
    )
    const options = specs
      .find((s) => s.enum)
      ?.enum?.filter(
        (x): x is string => typeof x === 'string' && specs.every((s) => compatible(s, x)),
      )
    return [key, { type: 'string', minLength, maxLength, ...(options ? { enum: options } : {}) }]
  })
  return Object.fromEntries(entries)
}
function graphKey(steps: Step[]) {
  // Independent branches commute. Sorting their identities avoids counting
  // different topological orders of one graph as different explanations.
  return JSON.stringify([...steps].sort((a, b) => (a.id < b.id ? -1 : 1)))
}
export async function infer(client: WorkflowPeer, p: Training, tools: Capability[]) {
  const initial = await client.listTools()
  const changed = () => new Error('GENERATE_CATALOG_CHANGED')
  if (initial.nextCursor !== undefined || initial.tools.length !== tools.length) throw changed()
  const ops: Operation[] = tools.map((t) => {
    const tool = initial.tools.find((a) => a.name === t.name)
    if (
      !tool ||
      tool.annotations?.readOnlyHint !== true ||
      tool.annotations.destructiveHint !== false ||
      tool._meta?.['any2mcp.dev/fingerprint'] !== t.evidence.fingerprint ||
      tool._meta?.['any2mcp.dev/provider'] !== t.contract.provider
    )
      throw changed()
    return {
      name: t.name,
      inputs: shape(tool.inputSchema, t.name),
      outputs: shape(tool.outputSchema, t.name),
      from: p.sources.find((s) => s.name === t.name)!.from,
    }
  })
  const stable = async () => {
    const page = await client.listTools()
    if (page.nextCursor !== undefined || !same(page.tools, initial.tools)) throw changed()
  }
  const cache = new Map<string, Record<string, string> | null>()
  const stats = { calls: 0, cacheHits: 0, proposals: 0, depth: 0 }
  function tick() {
    if (++stats.proposals > 4096) throw new Error('GENERATE_SEARCH_LIMIT')
  }
  async function run(op: Operation, args: Step['args'], columns: Columns) {
    const result: Columns = new Map(op.outputs.required.map((k) => [op.name + '.' + k, []]))
    for (let i = 0; i < p.training.length; i++) {
      const input = Object.fromEntries(
        Object.entries(args).map(([k, v]) => [
          k,
          typeof v === 'string' ? columns.get(v)![i]! : v.constant,
        ]),
      )
      const key = JSON.stringify([op.name, input])
      let output = cache.get(key)
      if (output === undefined) {
        if (stats.calls >= p.maxCalls) throw new Error('GENERATE_CALL_LIMIT')
        await stable()
        stats.calls++
        const reply = await client.callTool({ name: op.name, arguments: input }).catch(() => {
          throw new Error('GENERATE_TRANSPORT')
        })
        if (reply.isError) output = null
        else {
          const row = reply.structuredContent
          if (
            !row ||
            !checkValues(op.outputs, row as Record<string, unknown>) ||
            Object.values(row).some((v) => typeof v !== 'string')
          )
            throw new Error('GENERATE_INVALID_OUTPUT')
          output = row as Record<string, string>
        }
        cache.set(key, output)
      } else stats.cacheHits++
      if (output === null) return
      for (const field of op.outputs.required)
        result.get(op.name + '.' + field)!.push(output[field]!)
    }
    return new Map([...columns, ...result])
  }
  const inputs = Object.keys(p.training[0]!.input).sort()
  const expected: Columns = new Map(
    Object.keys(p.training[0]!.output)
      .sort()
      .map((k) => [k, p.training.map((e) => e.output[k]!)]),
  )
  const start: Columns = new Map(
    inputs.map((k) => ['input.' + k, p.training.map((e) => e.input[k]!)]),
  )
  let level: State[] = [{ steps: [], columns: start }]
  const limit = Math.min(p.maxSteps, ops.length)
  for (let depth = 1; depth <= limit; depth++) {
    stats.depth = depth
    const next: State[] = []
    const seen = new Set<string>()
    let candidate: Graph | undefined
    for (const state of level)
      for (const op of ops) {
        if (state.steps.some((s) => s.tool === op.name)) continue
        for (const args of assignments(op, state.columns)) {
          tick()
          const steps = [...state.steps, { id: op.name, tool: op.name, args }]
          const key = graphKey(steps)
          if (seen.has(key)) continue
          seen.add(key)
          const refs = steps.flatMap((s) =>
            Object.values(s.args).filter((v): v is string => typeof v === 'string'),
          )
          const coversInputs = inputs.every((k) => refs.includes('input.' + k))
          const leaves = steps.filter((s) => !refs.some((ref) => ref.startsWith(s.id + '.')))
          const canFinish = coversInputs && leaves.length <= expected.size
          if (depth === limit && !canFinish) continue
          const columns = await run(op, args, state.columns)
          if (!columns) continue
          if (depth < limit) next.push({ steps, columns })
          if (!canFinish) continue
          for (const outputs of results(columns, expected)) {
            tick()
            if (
              leaves.some((s) => !Object.values(outputs).some((ref) => ref.startsWith(s.id + '.')))
            )
              continue
            if (candidate)
              throw new Error(
                'GENERATE_AMBIGUOUS: vary the training cases or narrow the approved fields.',
              )
            candidate = { version: 1, inputs: inputSchema(steps, ops, inputs), steps, outputs }
          }
        }
      }
    if (candidate) {
      await stable()
      const plan = await planWorkflow(client, candidate)
      await stable()
      return { workflow: candidate, plan, stats }
    }
    level = next
  }
  throw new Error('GENERATE_NO_MATCH')
}
