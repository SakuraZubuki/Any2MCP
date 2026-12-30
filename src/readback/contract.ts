import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { compatible, intersect, shape } from '../workflows/contracts.js'
import { workflowTool } from '../workflows/index.js'

// An inline action goes through the full workflow compiler below. Inspect only
// the wiring needed to keep the journal requestId out of other tools.
const graph = z.looseObject({
  steps: z
    .array(
      z.looseObject({ id: identifier, tool: identifier, args: z.record(identifier, z.unknown()) }),
    )
    .min(1),
  outputs: z.record(identifier, z.string()),
})
const mapping = z
  .record(
    identifier,
    identifier.refine((name) => name !== 'requestId'),
  )
  .refine((obj) => {
    const keys = Object.values(obj)
    return keys.length > 0 && keys.length <= 64 && new Set(keys).size === keys.length
  })
const marker = z.union([z.string().min(1).max(64), z.boolean()])
const definition = z.strictObject({
  version: z.literal(1),
  action: z.union([identifier, graph]),
  observer: identifier,
  lookup: mapping,
  match: mapping,
  presence: z.strictObject({ field: identifier, present: marker, absent: marker }),
})
export async function snapshot(client: Client) {
  // The private, in-process Any2MCP catalog is always one complete page.
  const page = await client.listTools()
  const tools = new Map(page.tools.map((tool) => [tool.name, tool]))
  if (page.nextCursor !== undefined || tools.size !== page.tools.length)
    throw new Error('READBACK_CATALOG')
  return tools
}

function requireContract(condition: unknown): asserts condition {
  if (!condition) throw new Error('READBACK_INVALID_CONTRACT')
}

export async function compile(
  client: Client,
  tools: Map<string, Tool>,
  name: string,
  raw: unknown,
) {
  const parsed = definition.safeParse(raw)
  requireContract(parsed.success && identifier.safeParse(name).success && !tools.has(name))
  const { action, observer, lookup, match, presence } = parsed.data
  const reader = tools.get(observer)
  const writer =
    typeof action === 'string' ? tools.get(action) : await workflowTool(client, name, action)
  requireContract(reader?.annotations?.readOnlyHint === true && !reader.annotations.destructiveHint)
  requireContract(writer?.annotations?.readOnlyHint === false)
  const inputs = shape(writer.inputSchema, 'action')
  const outputs = shape(writer.outputSchema, 'receipt')
  const query = shape(reader.inputSchema, 'lookup')
  const record = shape(reader.outputSchema, 'record')
  const flag = record.properties[presence.field]
  requireContract(
    flag && record.required.includes(presence.field) && !Object.hasOwn(match, presence.field),
  )
  requireContract(
    presence.present !== presence.absent &&
      compatible(flag, presence.present) &&
      compatible(flag, presence.absent),
  )

  const keys = new Set(Object.values(lookup))
  requireContract(query.required.every((key) => Object.hasOwn(lookup, key)))
  for (const [field, source] of Object.entries(lookup)) {
    requireContract(Object.hasOwn(query.properties, field) && Object.values(match).includes(source))
  }
  for (const [field, source] of Object.entries(match)) {
    const from = inputs.properties[source]
    const to = record.properties[field]
    requireContract(from && to && inputs.required.includes(source))
    const key = Object.keys(lookup).find((arg) => lookup[arg] === source)
    requireContract(intersect(from, key ? [query.properties[key]!, to] : [to]))
    // Missing rows must echo the identity and supply no other matched data.
    if (keys.has(source)) requireContract(record.required.includes(field))
    else if (record.required.includes(field)) requireContract(compatible(to, ''))
  }

  const target = typeof action === 'string' ? writer : tools.get(action.steps.at(-1)!.tool)!
  const journal =
    target.inputSchema.required?.includes('requestId') &&
    target.outputSchema?.required?.includes('delivery')
  if (journal && typeof action !== 'string') {
    const last = action.steps.at(-1)!
    requireContract(
      last.args.requestId === 'input.requestId' &&
        action.outputs.delivery === last.id + '.delivery',
    )
    for (const step of action.steps)
      for (const [arg, value] of Object.entries(step.args))
        if (value === 'input.requestId') requireContract(step === last && arg === 'requestId')
  }

  const tool: Tool = {
    name,
    description:
      'Write once only if explicitly absent. Verify through an independent lookup. An observed state does not prove who wrote it. Never repeat an uncertain write automatically.',
    inputSchema: writer.inputSchema,
    outputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['already_present', 'verified', 'observed_without_confirmation'],
        },
        confirmation: {
          type: 'string',
          enum: ['not_called', 'received', 'prior_confirmation', 'unknown'],
        },
      },
      required: ['status', 'confirmation'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  }
  return {
    tool,
    action,
    journal,
    observer,
    presence,
    lookup,
    match,
    keys,
    inputs,
    outputs,
    query,
    record,
  }
}

export type Plan = Awaited<ReturnType<typeof compile>>
