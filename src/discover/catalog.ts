import { isDeepStrictEqual as same } from 'node:util'
import type { Capability } from '../capability.js'
import type { WorkflowPeer } from '../workflows/index.js'
import { inputDomain } from '../generate/domains.js'
import { shape, checkValues } from '../workflows/contracts.js'
import type { Edge } from './request.js'
import type { Counters } from './route.js'

// The explorer may use an already learned scalar operation at any depth.
// Run only named tools in a real scoped MCP session. A transport or executor
// failure is not evidence that a competing route is better.
export async function openCatalog(
  client: WorkflowPeer,
  tools: Capability[],
  stats: Counters,
  budget: number,
) {
  const changed = () => new Error('DISCOVER_CATALOG_CHANGED')
  const initial = await client.listTools()
  if (initial.nextCursor !== undefined || initial.tools.length !== tools.length) throw changed()
  const stable = async () => {
    const page = await client.listTools()
    if (page.nextCursor !== undefined || !same(page.tools, initial.tools)) throw changed()
  }
  const entries = new Map<string, (id: number) => Edge[]>()
  for (const cap of tools) {
    const name = cap.name
    const t = initial.tools.find((t) => t.name === name)
    if (
      !t ||
      t.annotations?.readOnlyHint !== true ||
      t.annotations.destructiveHint !== false ||
      t._meta?.['any2mcp.dev/fingerprint'] !== cap.evidence.fingerprint ||
      t._meta?.['any2mcp.dev/provider'] !== cap.contract.provider
    )
      throw changed()
    const input = shape(t.inputSchema, name),
      output = shape(t.outputSchema, name)
    if (
      [input, output].some(
        (s) =>
          s.required.length !== Object.keys(s.properties).length ||
          !s.required.length ||
          s.required.some((k) => s.properties[k]?.type !== 'string'),
      ) ||
      input.required.length !== 1
    )
      throw new Error('DISCOVER_SCALAR_REQUIRED')
    const key = input.required[0]!
    const accepts = inputDomain(cap.contract)
    const cache = new Map<string, Record<string, string>>()
    async function result(value: string) {
      const args = { [key]: value }
      if (!checkValues(input, args) || (accepts && !accepts(key, value))) return
      const cached = cache.get(value)
      if (cached) {
        stats.cacheHits++
        return cached
      }
      if (stats.calls >= budget) throw new Error('DISCOVER_CALL_LIMIT')
      await stable()
      stats.calls++
      const reply = await client.callTool({ name, arguments: args }).catch(() => {
        throw new Error('DISCOVER_EXECUTION')
      })
      const row = reply.structuredContent
      if (
        reply.isError ||
        !row ||
        !checkValues(output, row as Record<string, unknown>) ||
        Object.values(row).some((v) => typeof v !== 'string' || v.length > 4096)
      )
        throw new Error('DISCOVER_EXECUTION')
      cache.set(value, row as Record<string, string>)
      return row as Record<string, string>
    }
    entries.set(name, (id) =>
      output.required.map((column) => ({
        id,
        group: 'catalog:' + name,
        source: { kind: 'catalog', name },
        position: { key, column },
        fingerprint: cap.evidence.fingerprint,
        read: async (value: string) => (await result(value))?.[column],
      })),
    )
  }
  return { entries, stable }
}
