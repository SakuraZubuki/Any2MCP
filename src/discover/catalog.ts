import { isDeepStrictEqual as same } from 'node:util'
import type { Capability } from '../capability.js'
import { isWrite } from '../catalog.js'
import type { WorkflowPeer } from '../workflows/index.js'
import { inputDomain } from '../generate/domains.js'
import { shape, checkValues } from '../workflows/contracts.js'
import type { Edge } from './request.js'
import type { Counters } from './route.js'

type Row = Record<string, string>
export type PoolTool = {
  id: number
  name: string
  fingerprint: string
  inputs: string[]
  outputs: string[]
  accepts: (args: Row) => boolean
  run: (args: Row) => Promise<Row>
}

// A scoped catalog is pinned for one search. A transport or executor failure
// must never make another candidate look like a unique match.
export async function openPoolCatalog(
  client: WorkflowPeer,
  tools: Capability[],
  stats: Counters,
  budget: number,
  scalar = false,
) {
  if (!Number.isSafeInteger(budget) || budget < 0) throw new Error('DISCOVER_CALL_LIMIT')
  const changed = () => new Error('DISCOVER_CATALOG_CHANGED')
  const list = async () => {
    try {
      const page = await client.listTools()
      if (page.nextCursor !== undefined || page.tools.length !== tools.length) throw changed()
      return page.tools
    } catch {
      throw changed()
    }
  }
  const initial = structuredClone(await list())
  const stable = async () => {
    if (!same(await list(), initial)) throw changed()
  }
  const pool = new Map<string, (id: number) => PoolTool>()
  for (const cap of tools) {
    const {
      name,
      evidence: { fingerprint },
    } = cap
    const t = initial.find((t) => t.name === name)
    if (
      isWrite(cap) ||
      pool.has(name) ||
      !t ||
      t.annotations?.readOnlyHint !== true ||
      t.annotations.destructiveHint !== false ||
      t._meta?.['any2mcp.dev/fingerprint'] !== fingerprint ||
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
      (scalar
        ? input.required.length !== 1
        : input.required.length > 4 || output.required.length > 8)
    )
      throw new Error(scalar ? 'DISCOVER_SCALAR_REQUIRED' : 'DISCOVER_POOL_SCHEMA')
    const domain = inputDomain(cap.contract)
    const accepts = (args: Row) =>
      checkValues(input, args) &&
      Object.keys(args).length === input.required.length &&
      (!domain || input.required.every((k) => domain(k, args[k]!)))

    // Cache entire validated rows, including concurrent evaluations of the
    // same ordered tuple. The budget belongs to the shared session.
    const cache = new Map<string, Promise<Row>>()
    async function execute(args: Row): Promise<Row> {
      await stable()
      if (stats.calls >= budget) throw new Error('DISCOVER_CALL_LIMIT')
      stats.calls++
      try {
        const reply = await client.callTool({ name, arguments: args })
        const row = reply.structuredContent as Row | undefined
        if (
          reply.isError ||
          !row ||
          !checkValues(output, row) ||
          Object.values(row).some((v) => typeof v !== 'string' || v.length > 4096)
        )
          throw new Error()
        return { ...row }
      } catch {
        throw new Error('DISCOVER_EXECUTION')
      }
    }
    async function run(args: Row): Promise<Row> {
      // Snapshot before awaiting a schema check. Never use caller-supplied
      // field ordering to identify an invocation.
      if (Array.isArray(args)) throw new Error('DISCOVER_ARGUMENTS')
      const values = { ...args }
      if (!accepts(values)) throw new Error('DISCOVER_ARGUMENTS')
      const key = JSON.stringify(input.required.map((k) => values[k]))
      const hit = cache.get(key)
      if (hit) {
        stats.cacheHits++
        return { ...(await hit) }
      }
      if (stats.calls >= budget) throw new Error('DISCOVER_CALL_LIMIT')
      const pending = execute(values)
      cache.set(key, pending)
      try {
        return { ...(await pending) }
      } catch (error) {
        cache.delete(key)
        throw error
      }
    }
    pool.set(name, (id) => ({
      id,
      name,
      fingerprint,
      inputs: [...input.required],
      outputs: [...output.required],
      accepts,
      run,
    }))
  }
  return { pool, stable }
}

// Keep the original scalar interface and share each evaluation across its
// projected output columns.
export async function openCatalog(
  client: WorkflowPeer,
  tools: Capability[],
  stats: Counters,
  budget: number,
) {
  const { pool, stable } = await openPoolCatalog(client, tools, stats, budget, true)
  const entries = new Map<string, (id: number) => Edge[]>()
  for (const [name, makeTool] of pool) {
    entries.set(name, (id) => {
      const tool = makeTool(id)
      const key = tool.inputs[0]!
      return tool.outputs.map((column) => ({
        id,
        group: 'catalog:' + name,
        source: { kind: 'catalog', name },
        position: { key, column },
        fingerprint: tool.fingerprint,
        read: async (value: string) => {
          const args = { [key]: value }
          if (tool.accepts(args)) return (await tool.run(args))[column]
        },
      }))
    })
  }
  return { entries, stable }
}
