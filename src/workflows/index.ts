import { isDeepStrictEqual } from 'node:util'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { call } from '../client.js'
import { identifier } from '../primitives.js'
import {
  checkValues,
  compatible,
  fields,
  intersect,
  shape,
  type Scalar,
  type Shape,
} from './contracts.js'

export type WorkflowPeer = Pick<Client, 'listTools' | 'callTool'>
const reference = z
  .string()
  .max(127)
  .refine((ref) => {
    const parts = ref.split('.')
    return parts.length === 2 && parts.every((key) => identifier.safeParse(key).success)
  })
const links = z.record(identifier, reference).refine((x) => Object.keys(x).length <= 64)
const constant = z.strictObject({
  constant: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
})
const argumentsMap = z
  .record(identifier, z.union([reference, constant]))
  .refine((x) => Object.keys(x).length <= 64)
export const workflowDefinition = z.strictObject({
  version: z.literal(1),
  inputs: fields,
  steps: z
    .array(
      z.strictObject({
        id: identifier.refine((id) => id !== 'input'),
        tool: identifier,
        args: argumentsMap,
        write: z.literal(true).optional(),
      }),
    )
    .min(1)
    .max(64),
  outputs: links.refine((x) => Object.keys(x).length > 0),
})
type Step = z.infer<typeof workflowDefinition>['steps'][number]
type Node = { step: Step; tool: Tool; inputs: Shape; outputs: Shape; dependencies: string[] }

async function catalog(client: WorkflowPeer) {
  const tools = new Map<string, Tool>()
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor }).catch(() => {
      throw new Error('CATALOG_UNAVAILABLE')
    })
    for (const tool of page.tools) {
      if (tools.has(tool.name)) throw new Error('DUPLICATE_TOOL')
      tools.set(tool.name, tool)
    }
    cursor = page.nextCursor
    if (cursor !== undefined) {
      if (seen.size >= 64 || seen.has(cursor)) throw new Error('INVALID_CATALOG_CURSOR')
      seen.add(cursor)
    }
  } while (cursor !== undefined)
  return tools
}

function order(nodes: Map<string, Node>) {
  const pending = new Set<string>()
  const done = new Set<string>()
  const sorted: Node[] = []
  function visit(id: string) {
    if (done.has(id)) return
    if (pending.has(id)) throw new Error('DEPENDENCY_CYCLE at ' + id)
    pending.add(id)
    const node = nodes.get(id)!
    for (const dep of node.dependencies) visit(dep)
    pending.delete(id)
    sorted.push(node)
    done.add(id)
  }
  for (const id of nodes.keys()) visit(id)
  return sorted
}

async function compile(client: WorkflowPeer, document: unknown) {
  const parsed = workflowDefinition.safeParse(document)
  // Zod issues and tool/server messages may include input values. Never forward them.
  if (!parsed.success) throw new Error('INVALID_WORKFLOW: check version, inputs, steps and outputs')
  const doc = parsed.data
  const tools = await catalog(client)
  const graph = new Map<string, Node>()
  const inputs: Shape = {
    type: 'object',
    properties: doc.inputs,
    required: Object.keys(doc.inputs),
  }
  const sources = new Map<string, Scalar>()
  const targets = new Map<string, Scalar[]>()
  const used = new Set<string>()
  for (const [key, spec] of Object.entries(doc.inputs)) sources.set('input.' + key, spec)
  for (const step of doc.steps) {
    if (graph.has(step.id)) throw new Error('DUPLICATE_STEP at ' + step.id)
    const tool = tools.get(step.tool)
    if (!tool) throw new Error('TOOL_NOT_AUTHORIZED_OR_MISSING at ' + step.id)
    const expectedReadOnly = step.write !== true
    if (
      tool.annotations?.readOnlyHint !== expectedReadOnly ||
      (expectedReadOnly && tool.annotations?.destructiveHint) ||
      (step.write && step !== doc.steps.at(-1))
    )
      throw new Error('INVALID_WRITE_POLICY at ' + step.id)
    const inputs = shape(tool.inputSchema, step.id)
    const outputs = shape(tool.outputSchema, step.id)
    if (inputs.required.some((name) => !Object.hasOwn(step.args, name)))
      throw new Error('MISSING_ARGUMENT at ' + step.id)
    for (const key of outputs.required) sources.set(step.id + '.' + key, outputs.properties[key]!)
    graph.set(step.id, { step, tool, inputs, outputs, dependencies: [] })
  }

  for (const node of graph.values()) {
    const { step } = node
    const deps = new Set<string>()
    for (const [key, ref] of Object.entries(step.args)) {
      const target = node.inputs.properties[key]
      if (!target) throw new Error('UNKNOWN_ARGUMENT at ' + step.id + '.' + key)
      if (typeof ref !== 'string') {
        if (
          step.write ||
          target.type !== 'string' ||
          !target.enum ||
          !compatible(target, ref.constant)
        )
          throw new Error('INVALID_CONSTANT at ' + step.id + '.' + key)
        continue
      }
      if (!sources.has(ref)) throw new Error('UNKNOWN_SOURCE at ' + step.id + '.' + key)
      const upstream = ref.split('.')[0]!
      if (graph.get(upstream)?.step.write) throw new Error('WRITE_MUST_BE_TERMINAL')
      if (upstream !== 'input') deps.add(upstream)
      used.add(upstream)
      const consumers = targets.get(ref) ?? []
      consumers.push(target)
      targets.set(ref, consumers)
    }
    node.dependencies = [...deps]
  }
  for (const [source, spec] of sources) {
    const consumers = targets.get(source)
    if (source.startsWith('input.') && !consumers) throw new Error('UNUSED_INPUT at ' + source)
    if (!intersect(spec, consumers ?? [])) throw new Error('INCOMPATIBLE_FIELDS at ' + source)
  }
  for (const ref of Object.values(doc.outputs)) {
    if (!sources.has(ref) || ref.startsWith('input.')) throw new Error('INVALID_RESULT')
    used.add(ref.split('.')[0]!)
  }
  const nodes = order(graph)
  for (const { step } of nodes) if (!used.has(step.id)) throw new Error('UNUSED_STEP at ' + step.id)
  return { nodes, inputs, outputs: doc.outputs, targets, sources }
}

// Project a verified graph into one public tool. Internal tools stay behind the in-memory connection.
export async function workflowTool(
  client: WorkflowPeer,
  name: string,
  document: unknown,
): Promise<Tool> {
  const { nodes, inputs, outputs, sources } = await compile(client, document)
  const write = nodes.some((node) => node.step.write)
  const final = Object.fromEntries(
    Object.entries(outputs).map(([key, ref]) => [key, sources.get(ref)!]),
  )
  return {
    name: identifier.parse(name),
    description:
      'Run ' +
      nodes.map((n) => n.tool.name).join(' → ') +
      (write ? '. This workflow performs a write. Do not repeat an uncertain result.' : '.'),
    inputSchema: { ...inputs, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: final,
      required: Object.keys(final),
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: !write,
      idempotentHint: !write,
      destructiveHint: write,
      openWorldHint: true,
    },
  }
}

/** Read the authorized tool catalog only. Return identifiers, links and effects, never data. */
export async function planWorkflow(client: WorkflowPeer, document: unknown) {
  const { nodes, inputs, outputs } = await compile(client, document)
  return {
    inputs: inputs.required,
    steps: nodes.map(({ step, dependencies }) => ({
      id: step.id,
      tool: step.tool,
      effect: step.write ? 'write' : 'read',
      dependsOn: dependencies,
      args: Object.fromEntries(
        Object.entries(step.args).map(([key, value]) => [
          key,
          typeof value === 'string' ? value : { constant: true },
        ]),
      ),
    })),
    outputs,
  }
}

// Diagnostic callbacks only receive step identifiers. Optional, local audit
// checkpoints provide expected handoffs. Actual values never leave the executor.
export type Checkpoint = { expected: string; references: Set<string>; failed?: boolean }
export type StepObserver = ((id: string, event: 'started' | 'completed') => void) & {
  checkpoints?: Map<string, Checkpoint>
}
export async function runWorkflow(
  client: WorkflowPeer,
  document: unknown,
  input: Record<string, unknown>,
  observer?: StepObserver,
): Promise<Record<string, unknown>> {
  const plan = await compile(client, document)
  const values = new Map<string, unknown>()
  function publish(key: string, result: Record<string, unknown>) {
    for (const [field, value] of Object.entries(result)) {
      const ref = key + '.' + field
      const consumers = plan.targets.get(ref) ?? []
      if (!consumers.every((spec) => compatible(spec, value)))
        throw new Error('INCOMPATIBLE_VALUE at ' + ref)
      values.set(ref, value)
    }
  }
  if (!checkValues(plan.inputs, input)) throw new Error('INVALID_INPUT')
  publish('input', input)
  // Topological serial execution means a failed read cannot race a dependent write.
  for (const [position, { step, tool, inputs, outputs }] of plan.nodes.entries()) {
    observer?.(step.id, 'started')
    const args = Object.fromEntries(
      Object.entries(step.args).map(([key, ref]) => [
        key,
        typeof ref === 'string' ? values.get(ref) : ref.constant,
      ]),
    )
    if (!checkValues(inputs, args)) throw new Error('INVALID_ARGUMENT at ' + step.id)
    if (
      (position > 0 || step.write) &&
      !isDeepStrictEqual((await catalog(client)).get(step.tool), tool)
    )
      throw new Error('CATALOG_CHANGED before ' + step.id)
    let result: Record<string, unknown>
    try {
      result = await call(client, step.tool, args)
      if (!checkValues(outputs, result)) throw new Error()
    } catch {
      if (step.write)
        throw new Error('OUTCOME_UNKNOWN at ' + step.id + '. Verify the target before any retry.')
      throw new Error('READ_FAILED at ' + step.id)
    }
    publish(step.id, result)
    const checkpoint = observer?.checkpoints?.get(step.id)
    if (checkpoint) {
      // The same outgoing reference must explain *all* witnessed rows.
      for (const ref of checkpoint.references)
        if (values.get(ref) !== checkpoint.expected) checkpoint.references.delete(ref)
      if (!checkpoint.references.size) {
        checkpoint.failed = true
        throw new Error('HANDOFF_MISMATCH')
      }
    }
    observer?.(step.id, 'completed')
  }
  return Object.fromEntries(
    Object.entries(plan.outputs).map(([key, ref]) => [key, values.get(ref)]),
  )
}
