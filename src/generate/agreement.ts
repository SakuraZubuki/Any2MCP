import { isDeepStrictEqual as same } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { identifier } from '../primitives.js'
import { compatible, shape, type Shape } from '../workflows/contracts.js'
import { verifySuite } from '../verification/index.js'
import { projectSuite, type Project } from './project.js'
import type { Policy } from '../catalog.js'
import { VERSION } from '../version.js'

export type Agreement = { name: string; suite: ReturnType<typeof projectSuite> }

function validate(name: string, tasks: string[]) {
  if (
    tasks.length < 2 ||
    tasks.length > 4 ||
    !identifier.safeParse(name).success ||
    tasks.some((t) => t.toLowerCase() === name.toLowerCase())
  )
    throw new Error('AGREEMENT_NAME_OR_SIZE')
}

// Each provider may have different private training evidence (including via),
// but the task examples and the independent holdout must be exactly the same.
export function agreementPlan(
  name: string | undefined,
  projects: Project[],
): Agreement | undefined {
  if (name === undefined) return
  validate(
    name,
    projects.map((p) => p.name),
  )
  const suites = projects.map((p) => projectSuite({ ...p, name }))
  if (suites.some((s) => !same(s, suites[0]))) throw new Error('AGREEMENT_EXAMPLES')
  return { name, suite: suites[0]! }
}

function common(shapes: Shape[]) {
  const required = [...shapes[0]!.required].sort()
  if (
    !required.length ||
    shapes.some(
      (s) =>
        !same([...s.required].sort(), required) ||
        !same(Object.keys(s.properties).sort(), required),
    )
  )
    throw new Error('AGREEMENT_FIELDS')
  const properties = Object.fromEntries(
    required.map((k) => {
      const fields = shapes.map((s) => s.properties[k]!)
      let minLength = 0,
        maxLength = Number.MAX_SAFE_INTEGER
      for (const field of fields) {
        if (field.type !== 'string') throw new Error('AGREEMENT_FIELDS')
        minLength = Math.max(minLength, field.minLength ?? 0)
        maxLength = Math.min(maxLength, field.maxLength ?? Number.MAX_SAFE_INTEGER)
      }
      const choices = fields
        .find((f) => f.enum)
        ?.enum?.filter(
          (v): v is string => typeof v === 'string' && fields.every((f) => compatible(f, v)),
        )
      if (minLength > maxLength || choices?.length === 0) throw new Error('AGREEMENT_DOMAIN')
      return [
        k,
        { type: 'string' as const, minLength, maxLength, ...(choices ? { enum: choices } : {}) },
      ]
    }),
  )
  return { type: 'object' as const, additionalProperties: false as const, required, properties }
}

export function agreementTool(name: string, tasks: Tool[]) {
  validate(
    name,
    tasks.map((t) => t.name),
  )
  if (
    tasks.some(
      (t) => t.annotations?.readOnlyHint !== true || t.annotations.destructiveHint !== false,
    )
  )
    throw new Error('BATCH_READ_ONLY')
  return {
    name,
    description:
      'Send the same input to all ' +
      tasks.length +
      ' approved read-only tasks. Return the result only if every field agrees exactly.',
    inputSchema: common(tasks.map((t) => shape(t.inputSchema, t.name))),
    outputSchema: common(tasks.map((t) => shape(t.outputSchema, t.name))),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  } satisfies Tool
}

// Use the same dispatcher and fresh pinned task processes as production.
// Do not consume launch instructions, responses or expected values from reports.
export async function verifyAgreement(
  root: string,
  names: string[],
  policy: Policy,
  recorded: boolean,
  plan: Agreement,
) {
  const { gateway } = await import('./gateway.js')
  const { server, stop } = await gateway(root, names, policy, recorded, plan.name)
  const client = new Client({ name: 'any2mcp-agreement', version: VERSION })
  const [a, b] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(a)
    await client.connect(b)
    const check = await verifySuite(client, plan.suite)
    if (!check.ok) throw new Error('AGREEMENT_REPLAY_FAILED')
    return { name: plan.name, tasks: names, comparison: 'exact', verification: check.summary }
  } finally {
    await client
      .close()
      .finally(() => server.close())
      .finally(stop)
  }
}
