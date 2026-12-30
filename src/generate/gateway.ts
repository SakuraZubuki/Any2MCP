import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListToolsResultSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { VERSION } from '../version.js'
import { createServer, type Policy } from '../server.js'
import { transportOptions } from '../client.js'
import { workflowTool } from '../workflows/index.js'
import { bindProjects } from './inspect.js'

// Build the public schemas from validated read-only declarations. Listing
// tasks never starts a task process or evaluates an example.
export async function gateway(root: string, names: string[], policy: Policy, recorded = false) {
  if (names.length < 2 || names.length > 16 || !policy.pin)
    throw new Error('BATCH_REQUIRES_PIN_AND_TASKS')
  const { grants, tasks } = await bindProjects(
    names.map((name) => ({ name, sources: [] })),
    await realpath(root),
    policy,
    recorded,
  )
  const routes = new Map<string, { tool: Tool; options: ReturnType<typeof transportOptions> }>()
  for (const { name, original, directory, pin } of tasks) {
    const { tools, graph, team } = original
    const scope = grants.scope(tools)
    const base = createServer(
      tools,
      scope,
      grants.filters,
      grants.native,
      grants.datasets,
      grants.wasm,
      grants.peers,
    )
    const c = new Client({ name: 'any2mcp-schema', version: VERSION })
    try {
      const [a, b] = InMemoryTransport.createLinkedPair()
      await base.server.connect(a)
      await c.connect(b)
      const raw = await workflowTool(c, name, graph)
      const tool = ListToolsResultSchema.parse({ tools: [raw] }).tools[0]!
      if (!tool.annotations?.readOnlyHint || tool.annotations.destructiveHint !== false)
        throw new Error('BATCH_READ_ONLY')
      const file = join(directory, name + '.json')
      const options = transportOptions(join(directory, 'tools'), {
        ...scope,
        pin,
        ...(team ? { team: file } : { workflow: [file] }),
      })
      routes.set(name, { tool, options })
    } finally {
      await c
        .close()
        .finally(() => base.server.close())
        .finally(base.stop)
    }
  }

  const server = new Server(
    { name: 'any2mcp-batch', version: VERSION },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...routes.values()].map((r) => r.tool),
  }))
  const active = new Map<string, Client>()
  let closing = false
  const stop = async () => {
    closing = true
    await Promise.allSettled([...active.values()].map((c) => c.close()))
  }
  const error = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] })
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const route = routes.get(params.name)
    if (!route) return error('BATCH_UNKNOWN_TASK')
    if (closing || active.size >= 4 || active.has(params.name)) return error('BATCH_BUSY')
    const c = new Client({ name: 'any2mcp-dispatch', version: VERSION })
    active.set(params.name, c)
    try {
      // A fresh worker receives just this task's allowlist and pin. Never
      // interpret command lines or environment variables stored in the bundle.
      await c.connect(new StdioClientTransport({ ...route.options, stderr: 'ignore' }))
      const { tools, nextCursor } = await c.listTools()
      if (nextCursor !== undefined || !same(tools, [route.tool])) return error('BATCH_TASK_CHANGED')
      const result = await c.callTool({ name: params.name, arguments: params.arguments ?? {} })
      if (result.isError || !result.structuredContent) return error('BATCH_TASK_FAILED')
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result.structuredContent) }],
        structuredContent: result.structuredContent,
      }
    } catch {
      return error('BATCH_TASK_UNAVAILABLE')
    } finally {
      await c.close().catch(() => {})
      active.delete(params.name)
    }
  })
  return { server, stop }
}

export async function serveBatch(root: string, names: string[], policy: Policy, recorded = false) {
  const { server, stop } = await gateway(root, names, policy, recorded)
  const close = () => {
    void server.close().finally(stop)
  }
  process.stdin.once('end', close)
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, close)
  await server.connect(new StdioServerTransport())
}
