import { z } from 'zod'
import type { Capability, Field } from '../capability.js'
import { isWrite } from '../catalog.js'
import { row } from '../generate/project.js'
import { parameter } from '../json/contract.js'
import { identifier } from '../primitives.js'
import { compatible, type Scalar } from '../workflows/contracts.js'
import { workflowDefinition } from '../workflows/index.js'

export type Row = Record<string, string>
export type TraceStep = { tool: string; input: Row; output: Row }
export type Trace = { input: Row; steps: TraceStep[]; output: Row }
type Graph = z.infer<typeof workflowDefinition>
type Port = Field & { choices?: string[] }
type Binding = { target: string; source: string }
export type TraceDiagnostic = { target: string; candidates: string[] }

export const stepRow = z
  .record(
    parameter,
    z
      .string()
      .max(4096)
      .refine((value) => !value.includes('\0') && Buffer.from(value).toString() === value),
  )
  .refine((value) => Object.keys(value).length <= 64)
const traceShape = z.strictObject({
  input: row,
  output: row,
  steps: z.array(z.strictObject({ tool: identifier, input: stepRow, output: stepRow })),
})
const keys = (value: Row) => Object.keys(value).sort()
function scalar(f: Port): Scalar {
  return {
    type: 'string',
    minLength: f.min,
    maxLength: f.max,
    ...(f.choices ? { enum: f.choices } : {}),
  }
}
function fits(values: Row, ports: Port[]) {
  return (
    Object.keys(values).length === ports.length &&
    ports.every((f) => Object.hasOwn(values, f.name) && compatible(scalar(f), values[f.name]))
  )
}

// Infer the public domain from every direct consumer, not from the handful
// of strings observed in the lessons. An enum may be narrowed, never widened.
function publicField(ports: Port[]): Scalar {
  if (!ports.length) throw new Error('TRACE_UNUSED_INPUT')
  const options = ports
    .find((f) => f.choices)
    ?.choices?.filter((choice) => ports.every((f) => compatible(scalar(f), choice)))
  return {
    type: 'string',
    minLength: Math.max(...ports.map((f) => f.min)),
    maxLength: Math.min(...ports.map((f) => f.max)),
    ...(options ? { enum: options } : {}),
  }
}

function validate(traces: Trace[], tools: Capability[]) {
  if (!Array.isArray(traces) || traces.length < 2) throw new Error('TRACE_NEED_EXAMPLES')
  if (traces.length > 11 || traces.some((t) => t?.steps?.length > 8)) throw new Error('TRACE_LIMIT')
  if (!z.array(traceShape).safeParse(traces).success) throw new Error('TRACE_FIELDS')
  const first = traces[0]!
  const seen = new Set<string>()
  for (const t of traces) {
    if (
      !t.steps.length ||
      t.steps.length !== first.steps.length ||
      t.steps.some((s, i) => s.tool !== first.steps[i]!.tool)
    )
      throw new Error('TRACE_SEQUENCE')
    const key = JSON.stringify(keys(t.input).map((k) => [k, t.input[k]]))
    if (seen.has(key)) throw new Error('TRACE_DUPLICATE_INPUT')
    seen.add(key)
  }
  for (const side of ['input', 'output'] as const) {
    const fields = keys(first[side])
    if (traces.some((t) => keys(t[side]).join() !== fields.join())) throw new Error('TRACE_FIELDS')
    if (fields.some((k) => traces.every((t) => t[side][k] === first[side][k])))
      throw new Error('TRACE_VARY_TRAINING')
  }
  return first.steps.map(({ tool }, i) => {
    const matches = tools.filter((t) => t.name === tool)
    if (matches.length !== 1) throw new Error('TRACE_SCOPE')
    const selected = matches[0]!
    const contract = selected.contract
    if (isWrite(selected) || !('outputs' in contract)) throw new Error('TRACE_WRITE_FORBIDDEN')
    for (const t of traces) {
      const step = t.steps[i]!
      if (!fits(step.input, contract.inputs)) throw new Error('TRACE_ARGUMENTS')
      if (!fits(step.output, contract.outputs)) throw new Error('TRACE_RESULT')
    }
    return contract
  })
}

// Each column contains one field in demonstration order. An edge must explain
// the whole vector, including rows where an accidental equality disappears.
export function inferTrace(traces: Trace[], tools: Capability[]) {
  const contracts = validate(traces, tools)
  const first = traces[0]!
  const columns = new Map<string, string[]>()
  const consumers = new Map<string, Port[]>()
  const used = new Set<string>()
  const bindings: Binding[] = []
  for (const key of keys(first.input)) {
    const source = 'input.' + key
    columns.set(
      source,
      traces.map((t) => t.input[key]!),
    )
    consumers.set(source, [])
  }
  function select(target: string, values: string[], port?: Port) {
    const candidates: string[] = []
    for (const [source, column] of columns) {
      if (!port && consumers.has(source)) continue
      if (values.every((v, i) => v === column[i])) candidates.push(source)
    }
    const fixed = values.every((v) => v === values[0])
    if (fixed && port?.choices?.includes(values[0]!) && /^[A-Za-z0-9_-]{1,64}$/.test(values[0]!))
      candidates.push('constant')
    if (!candidates.length) throw new Error('TRACE_UNMATCHED')
    if (candidates.length !== 1) {
      const diagnostic: TraceDiagnostic = { target, candidates }
      throw Object.assign(new Error('TRACE_AMBIGUOUS'), { diagnostic })
    }
    const source = candidates[0]!
    // With no variation, a copied result and a separately typed fixed value
    // would look identical. Wait for a varying example before inferring a link.
    if (fixed && source !== 'constant') throw new Error('TRACE_VARY_TRAINING')
    bindings.push({ target, source })
    if (port && consumers.has(source)) consumers.get(source)!.push(port)
    else if (source !== 'constant') used.add(source.split('.')[0]!)
    return source
  }

  const steps: Graph['steps'] = []
  for (const [i, contract] of contracts.entries()) {
    const id = 'step' + (i + 1)
    const args: Graph['steps'][number]['args'] = {}
    for (const port of contract.inputs) {
      const values = traces.map((t) => t.steps[i]!.input[port.name]!)
      const source = select(id + '.' + port.name, values, port)
      args[port.name] = source === 'constant' ? { constant: values[0]! } : source
    }
    steps.push({ id, tool: first.steps[i]!.tool, args })
    // Publish only after all its arguments have been bound. The same tool
    // may run more than once, but each occurrence has a distinct source ID.
    for (const field of contract.outputs)
      columns.set(
        id + '.' + field.name,
        traces.map((t) => t.steps[i]!.output[field.name]!),
      )
  }
  const outputs = Object.fromEntries(
    keys(first.output).map((key) => [
      key,
      select(
        'output.' + key,
        traces.map((t) => t.output[key]!),
      ),
    ]),
  )
  if (steps.some((s) => !used.has(s.id))) throw new Error('TRACE_UNUSED_STEP')
  const inputs = Object.fromEntries(
    keys(first.input).map((key) => [key, publicField(consumers.get('input.' + key)!)]),
  )
  const graph = workflowDefinition.safeParse({ version: 1, inputs, steps, outputs })
  if (!graph.success) throw new Error('TRACE_INVALID_GRAPH')
  return {
    workflow: graph.data,
    evidence: { training: traces.length, steps: steps.length, bindings },
  }
}
