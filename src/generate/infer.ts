import { bindings, checkBindingCatalog, checkBindingFields } from './bindings.js'
import { isDeepStrictEqual as same } from 'node:util'
import type { z } from 'zod'
import type { Capability } from '../capability.js'
import { planWorkflow, type workflowDefinition, type WorkflowPeer } from '../workflows/index.js'
import { checkValues, compatible, shape, type Scalar, type Shape } from '../workflows/contracts.js'
import type { Training } from './project.js'
import { matchesDirection, unitQuestions } from './conversions.js'
import { invocationId, producer, structuralKey } from './occurrences.js'
import { inputDomain, outputDomain } from './domains.js'

type Bindings = NonNullable<Training['bindings']>
type Graph = z.infer<typeof workflowDefinition>
type Step = Graph['steps'][number]
type Wire = Step['args'][string]
type Columns = Map<string, string[]>
export type CheckSignals = (
  workflow: Graph,
  columns: ReadonlyMap<string, readonly string[]>,
) => void
type State = { steps: Step[]; columns: Columns; handoff?: string[] }
type Operation = {
  name: string
  inputs: Shape
  outputs: Shape
  domain: ReturnType<typeof inputDomain>
  emits: ReturnType<typeof outputDomain>
  from?: string[]
}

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
function assignments(
  op: Operation,
  columns: Columns,
  steps: Step[],
  stats: { prunedEdges: number },
  policy?: Bindings,
) {
  // Check each wire once before constructing a multi-argument product. Never
  // count domain-invalid combinations against the graph proposal budget.
  const domain = op.inputs.required.length > 1 ? op.domain : undefined
  const choices = op.inputs.required.map((key): [string, Wire[]] => {
    const spec = op.inputs.properties[key]!
    const wires: Wire[] = []
    for (const [ref, values] of columns) {
      if (op.from || policy) {
        const source = producer(ref, steps)
        if (op.from && !op.from.includes(source)) continue
        if (policy && !policy.arguments[op.name]![key]!.includes(source)) continue
      }
      if (!values.every((v) => compatible(spec, v))) continue
      if (domain && !values.every((v) => domain(key, v))) stats.prunedEdges++
      else wires.push(ref)
    }
    if (!policy && spec.type === 'string')
      for (const constant of spec.enum ?? []) {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(constant) || !compatible(spec, constant)) continue
        if (domain && !domain(key, constant)) stats.prunedEdges++
        else wires.push({ constant })
      }
    return [key, wires]
  })
  return product(choices)
}
function results(columns: Columns, expected: Columns, steps: Step[], policy?: Bindings) {
  return product(
    [...expected].map(([field, goal]): [string, string[]] => [
      field,
      [...columns]
        .filter(
          ([key, data]) =>
            !key.startsWith('input.') &&
            (!policy || policy.outputs[field]!.includes(producer(key, steps))) &&
            same(data, goal),
        )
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
type Row = Training['training'][number]['input']

// The ordinary path still aborts on the second explanation. Only an explicit
// challenge searches the remainder of that same shortest level.
async function search(client: WorkflowPeer, p: Training, tools: Capability[], enumerate: boolean) {
  // infer and compareShortest can also be called directly. Snapshot the
  // constraints before yielding to the peer, and never interpret malformed
  // policy data as an omitted allowlist.
  let policy: Bindings | undefined
  const sources = p.sources.map(({ name, from }) => ({ name, from: from?.slice() }))
  if (p.bindings !== undefined) {
    const parsed = bindings.safeParse(p.bindings)
    if (!parsed.success) throw new Error('GENERATE_INVALID_BINDINGS')
    policy = parsed.data
    checkBindingFields(policy, sources, p.training[0]!, p.maxUsesPerTool)
  }
  const page = await client.listTools()
  const initial = policy ? structuredClone(page) : page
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
      domain: inputDomain(t.contract),
      emits: outputDomain(t.contract),
      from: sources.find((s) => s.name === t.name)?.from,
    }
  })
  const needed =
    policy &&
    checkBindingCatalog(
      policy,
      ops.map(({ name, inputs, outputs }) => {
        if (inputs.required.length !== Object.keys(inputs.properties).length)
          throw new Error('GENERATE_INVALID_BINDINGS')
        return { name, inputs: inputs.required, outputs: outputs.required }
      }),
      sources,
    )
  const stable = async () => {
    const page = await client.listTools()
    if (page.nextCursor !== undefined || !same(page.tools, initial.tools)) throw changed()
  }
  const cache = new Map<string, Record<string, string> | null>()
  const traced = p.training.filter((e) => e.via)
  const links = traced[0]?.via?.length ?? 0
  const required = new Map(p.conversions?.map((c) => [c.step, c]))
  const eligible = new Map<number, Set<string>>()
  for (const [step, direction] of required) {
    const available = tools.filter((t) => matchesDirection(t.contract, direction))
    if (!available.length) throw new Error('GENERATE_CONVERSION_UNAVAILABLE')
    eligible.set(step, new Set(available.map((t) => t.name)))
  }
  const observations = links ? { links, demonstrations: traced.length, rejected: 0 } : undefined
  const uses = p.maxUsesPerTool ?? 1
  const graphKey = structuralKey()
  const stats = {
    ...(uses === 1 ? {} : { maxUsesPerTool: uses }),
    ...(observations ? { observations } : {}),
    poolSize: ops.length,
    ...(required.size ? { constrainedSteps: [...required.keys()].sort() } : {}),
    prunedByInput: 0,
    prunedEdges: 0,
    prunedByOutput: 0,
    calls: 0,
    cacheHits: 0,
    proposals: 0,
    depth: 0,
  }
  function tick() {
    if (++stats.proposals > 4096) throw new Error('GENERATE_SEARCH_LIMIT')
  }
  async function run(
    op: Operation,
    id: string,
    args: Step['args'],
    columns: Columns,
    size = p.training.length,
    observedAt?: number,
    finalTraceStep = false,
  ) {
    // One impossible argument in any training row rules out this wiring.
    // Check before the first call. This also applies to single-row probes.
    if (op.domain) {
      for (const [key, ref] of Object.entries(args)) {
        const values = typeof ref === 'string' ? columns.get(ref)! : [ref.constant]
        if (!values.every((value) => op.domain!(key, value))) {
          stats.prunedByInput++
          return
        }
      }
    }
    // An observed transition has to be the same output field on all
    // demonstrations. Abort before sending further samples when no field fits.
    let matching = op.outputs.required
    const result: Columns = new Map(op.outputs.required.map((k) => [id + '.' + k, []]))
    for (let i = 0; i < size; i++) {
      const input = Object.fromEntries(
        Object.entries(args).map(([k, v]) => [
          k,
          typeof v === 'string' ? columns.get(v)![i]! : v.constant,
        ]),
      )
      // Probe values and intermediate results may fall outside the domain
      // of a graph that accepted all the training rows.
      if (!checkValues(op.inputs, input)) return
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
      if (observedAt !== undefined) {
        const seen = p.training[i]!.via?.[observedAt]
        if (seen !== undefined) {
          matching = matching.filter((k) => output![k] === seen)
          if (!matching.length) {
            observations!.rejected++
            return
          }
        }
      }
      // The final operation is a leaf. At least one of its fields must
      // supply a declared result. No continuation can repair a mismatch.
      if (
        finalTraceStep &&
        !Object.values(p.training[i]!.output).some((v) => Object.values(output!).includes(v))
      ) {
        observations!.rejected++
        return
      }
      for (const field of op.outputs.required) result.get(id + '.' + field)!.push(output[field]!)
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
  async function evaluate(graph: Graph, input: Row) {
    let columns: Columns = new Map(inputs.map((k) => ['input.' + k, [input[k]!]]))
    for (const step of graph.steps) {
      const op = ops.find((o) => o.name === step.tool)!
      const next = await run(op, step.id, step.args, columns, 1)
      if (!next) return null
      columns = next
    }
    return Object.fromEntries(
      Object.entries(graph.outputs).map(([name, ref]) => [name, columns.get(ref)![0]!]),
    )
  }
  let level: State[] = [{ steps: [], columns: start }]
  const limit = links || required.size ? links + 1 : Math.min(p.maxSteps, ops.length * uses)
  if (limit > p.maxSteps || limit > ops.length * uses) throw new Error('GENERATE_NO_MATCH')
  for (let depth = 1; depth <= limit; depth++) {
    stats.depth = depth
    const allowed = eligible.get(depth)
    const next: State[] = []
    const seen = new Set<string>()
    const graphs: Graph[] = []
    let winningColumns: Columns | undefined
    for (const state of level)
      for (const op of ops) {
        if ((needed && !needed.has(op.name)) || (allowed && !allowed.has(op.name))) continue
        if (state.steps.filter((s) => s.tool === op.name).length >= uses) continue
        // A traced step must emit the observed value. The last traced
        // operation must supply at least one public output in each row.
        // Never apply this to an unobserved intermediate or a held-out row.
        const emits = op.emits
        if (
          emits &&
          links &&
          (depth <= links
            ? traced.some((row) => !emits(row.via![depth - 1]!))
            : depth === limit && p.training.some((row) => !Object.values(row.output).some(emits)))
        ) {
          stats.prunedByOutput++
          continue
        }
        const id = invocationId(op.name, state.steps.length, uses)
        for (const args of assignments(op, state.columns, state.steps, stats, policy)) {
          tick()
          if (
            state.handoff &&
            !Object.values(args).some((v) => typeof v === 'string' && state.handoff!.includes(v))
          )
            continue
          const steps = [...state.steps, { id, tool: op.name, args }]
          const key = graphKey(steps)
          if (key === undefined || seen.has(key)) continue
          seen.add(key)
          const refs = steps.flatMap((s) =>
            Object.values(s.args).filter((v): v is string => typeof v === 'string'),
          )
          const coversInputs = inputs.every((k) => refs.includes('input.' + k))
          const leaves = steps.filter((s) => !refs.some((ref) => ref.startsWith(s.id + '.')))
          // At the final depth there is no remaining consumer. Do not call
          // a leaf that is ineligible for every declared public output.
          const canFinish =
            coversInputs &&
            leaves.length <= expected.size &&
            (!policy ||
              leaves.every((leaf) =>
                Object.values(policy.outputs).some((refs) =>
                  refs.some((ref) => ref.startsWith(leaf.tool + '.')),
                ),
              ))
          if (depth === limit && !canFinish) continue
          const traceStep = depth <= links ? depth - 1 : undefined
          const columns = await run(
            op,
            id,
            args,
            state.columns,
            p.training.length,
            traceStep,
            links > 0 && depth === limit,
          )
          if (!columns) continue
          if (traceStep !== undefined) {
            const handoff = op.outputs.required
              .map((k) => id + '.' + k)
              .filter((key) =>
                p.training.every((r, i) => !r.via || columns.get(key)![i] === r.via[traceStep]),
              )
            if (handoff.length) next.push({ steps, columns, handoff })
            continue
          }
          if (depth < limit) next.push({ steps, columns })
          if (!canFinish) continue
          for (const outputs of results(columns, expected, steps, policy)) {
            tick()
            if (
              leaves.some((s) => !Object.values(outputs).some((ref) => ref.startsWith(s.id + '.')))
            )
              continue
            if (!enumerate && graphs.length)
              throw new Error(
                'GENERATE_AMBIGUOUS: vary the training cases or narrow the approved fields.',
              )
            if (graphs.length >= 64) throw new Error('CHALLENGE_CANDIDATE_LIMIT')
            if (!enumerate) winningColumns = columns
            graphs.push({ version: 1, inputs: inputSchema(steps, ops, inputs), steps, outputs })
          }
        }
      }
    if (graphs.length) {
      await stable()
      return { graphs, stats, evaluate, stable, winningColumns }
    }
    level = next
  }
  throw new Error('GENERATE_NO_MATCH')
}

export async function infer(
  client: WorkflowPeer,
  p: Training,
  tools: Capability[],
  check?: CheckSignals,
) {
  const { graphs, stats, stable, winningColumns } = await search(client, p, tools, false)
  const workflow = graphs[0]!
  check?.(workflow, winningColumns!)
  const plan = await planWorkflow(client, workflow)
  await stable()
  return { workflow, plan, stats }
}

// Internal only. Keep predictions in this process and never attach them to a
// challenge report. Training and probes share the exact same cache and budget.
export async function compareShortest(
  client: WorkflowPeer,
  p: Training,
  tools: Capability[],
  probes: Row[],
) {
  const { graphs, stats, evaluate, stable } = await search(client, p, tools, true)
  const trainingCalls = stats.calls
  for (const graph of graphs) await planWorkflow(client, graph)
  await stable()
  const predictions: (Row[] | null)[] = []
  if (graphs.length > 1) {
    for (const input of probes) {
      const rows: Row[] = []
      // A missing, rejected or failed read is never a vote against a graph.
      if (
        graphs.every((g) =>
          Object.entries(g.inputs).every(([key, spec]) => compatible(spec, input[key])),
        )
      ) {
        for (const graph of graphs) {
          const row = await evaluate(graph, input)
          if (!row) break
          rows.push(row)
        }
      }
      predictions.push(rows.length === graphs.length ? rows : null)
    }
  }
  await stable()
  return {
    candidates: graphs.length,
    unitQuestions: unitQuestions(graphs, tools, p.training.find((e) => e.via)?.via?.length ?? 0),
    stats: {
      ...stats,
      training: p.training.length,
      heldOut: 1,
      trainingCalls,
      probeCalls: stats.calls - trainingCalls,
    },
    predictions,
  }
}
