import { isDeepStrictEqual } from 'node:util'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { capability, type Capability, type Field } from '../capability.js'
import { shape, type Shape } from '../workflows/contracts.js'

export type Variant = {
  name: string
  constants: Record<string, string>
  inputs: Shape
  outputs: Shape
}

const mismatch = () => new Error('SYNTHESIS_CATALOG_MISMATCH')

async function inventory(client: Client) {
  const tools = new Map<string, Tool>()
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor })
    for (const tool of page.tools) {
      if (tools.has(tool.name)) throw mismatch()
      tools.set(tool.name, tool)
    }
    cursor = page.nextCursor
    if (cursor !== undefined) {
      if (seen.size >= 64 || seen.has(cursor)) throw mismatch()
      seen.add(cursor)
    }
  } while (cursor !== undefined)
  return tools
}

// Match both published schemas against the locally reviewed fields. In particular,
// never expand an enum supplied only by an MCP listing into candidate operations.
function checkedShape(raw: unknown, expected: (Field & { choices?: string[] })[]) {
  const actual = shape(raw, 'text')
  const properties = Object.fromEntries(
    expected.map((f) => [
      f.name,
      f.choices
        ? { type: 'string', enum: f.choices }
        : { type: 'string', minLength: f.min, maxLength: f.max },
    ]),
  )
  if (
    actual.additionalProperties !== false ||
    !isDeepStrictEqual(
      actual.required,
      expected.map((f) => f.name),
    ) ||
    !isDeepStrictEqual(actual.properties, properties)
  )
    throw mismatch()
  return actual
}

function expand(local: Capability, published: Tool): Variant[] {
  const spec = local.contract
  if (spec.provider !== 'pack' && spec.provider !== 'help' && spec.provider !== 'pandoc') return []
  if (
    published._meta?.['any2mcp.dev/provider'] !== spec.provider ||
    published._meta?.['any2mcp.dev/fingerprint'] !== local.evidence.fingerprint ||
    published.annotations?.readOnlyHint !== true ||
    published.annotations.destructiveHint !== false ||
    published.annotations.idempotentHint !== true
  )
    throw mismatch()
  const inputs = checkedShape(published.inputSchema, spec.inputs)
  const outputs = checkedShape(published.outputSchema, spec.outputs)
  const base = { name: local.name, inputs, outputs }
  if (
    inputs.required[0] !== 'text' ||
    inputs.required.length > 2 ||
    outputs.required.length !== 1 ||
    outputs.required[0] !== 'text'
  )
    throw mismatch()
  const key = inputs.required[1]
  if (!key) return [{ ...base, constants: {} }]
  const option = inputs.properties[key]
  if (
    option?.type !== 'string' ||
    !option.enum ||
    option.enum.length > 16 ||
    !option.enum.every((v) => /^[A-Za-z0-9_-]{1,64}$/.test(v))
  )
    throw mismatch()
  return option.enum.map((value) => ({ ...base, constants: { [key]: value } }))
}

export async function candidates(client: Client, authorized: readonly Capability[]) {
  try {
    const visible = await inventory(client)
    const selected = new Map<string, Tool>()
    const variants: Variant[] = []
    for (const local of [...authorized].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const spec = capability.parse(local)
      if (!['pack', 'help', 'pandoc'].includes(spec.contract.provider)) continue
      const published = visible.get(spec.name)
      if (!published || selected.has(spec.name)) throw mismatch()
      variants.push(...expand(spec, published))
      selected.set(spec.name, structuredClone(published))
    }
    async function recheck() {
      try {
        const current = await inventory(client)
        for (const [name, tool] of selected)
          if (!isDeepStrictEqual(tool, current.get(name))) throw mismatch()
      } catch {
        throw mismatch()
      }
    }
    return { variants, tools: selected.size, recheck }
  } catch {
    // Neither validation issues nor provider errors may echo user inputs.
    throw mismatch()
  }
}
