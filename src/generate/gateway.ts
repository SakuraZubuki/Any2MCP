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
import { agreementTool } from './agreement.js'
import { checkValues } from '../workflows/contracts.js'
import { bindProjects } from './inspect.js'

// Build the public schemas from validated read-only declarations. Listing
// tasks never starts a task process or evaluates an example.
export async function gateway(
  root: string,
  names: string[],
  policy: Policy,
  recorded = false,
  agreeAs?: string,
) {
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
      grants.images,
      grants.python,
      grants.jsdoc,
      grants.sheet,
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

  const visible = [...routes.values()].map((r) => r.tool)
  const agreed = agreeAs === undefined ? undefined : agreementTool(agreeAs, visible)
  const server = new Server(
    { name: 'any2mcp-batch', version: VERSION },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: agreed ? [agreed] : visible,
  }))
  const active = new Map<string, Client>()
  let closing = false
  const stop = async () => {
    closing = true
    await Promise.allSettled([...active.values()].map((c) => c.close()))
  }
  const error = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] })
  async function dispatch(name: string, args: Record<string, unknown>) {
    const route = routes.get(name)
    if (!route) return error('BATCH_UNKNOWN_TASK')
    if (closing || active.size >= 4 || active.has(name)) return error('BATCH_BUSY')
    const c = new Client({ name: 'any2mcp-dispatch', version: VERSION })
    active.set(name, c)
    try {
      // A fresh worker receives just this task's allowlist and pin. Never
      // interpret command lines or environment variables stored in the bundle.
      await c.connect(new StdioClientTransport({ ...route.options, stderr: 'ignore' }))
      const { tools, nextCursor } = await c.listTools()
      if (nextCursor !== undefined || !same(tools, [route.tool])) return error('BATCH_TASK_CHANGED')
      const result = await c.callTool({ name, arguments: args })
      const output = result.structuredContent
      if (result.isError || !output || typeof output !== 'object' || Array.isArray(output))
        return error('BATCH_TASK_FAILED')
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(output) }],
        structuredContent: output as Record<string, unknown>,
      }
    } catch {
      return error('BATCH_TASK_UNAVAILABLE')
    } finally {
      await c.close().catch(() => {})
      active.delete(name)
    }
  }
  let comparing = false
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const args = params.arguments ?? {}
    if (!agreed) return dispatch(params.name, args)
    if (params.name !== agreed.name) return error('BATCH_UNKNOWN_TASK')
    if (closing || comparing) return error('BATCH_BUSY')
    if (!checkValues(agreed.inputSchema, args)) return error('AGREEMENT_INPUT')
    comparing = true
    try {
      let first: Record<string, unknown> | undefined
      for (const name of names) {
        const result = await dispatch(name, args)
        if (
          !('structuredContent' in result) ||
          !result.structuredContent ||
          !checkValues(agreed.outputSchema, result.structuredContent)
        )
          return error('AGREEMENT_UNAVAILABLE')
        if (first && !same(first, result.structuredContent)) return error('AGREEMENT_MISMATCH')
        first = result.structuredContent
      }
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(first) }],
        structuredContent: first!,
      }
    } finally {
      comparing = false
    }
  })
  return { server, stop }
}

export async function serveBatch(
  root: string,
  names: string[],
  policy: Policy,
  recorded = false,
  agreeAs?: string,
) {
  const { server, stop } = await gateway(root, names, policy, recorded, agreeAs)
  const close = () => {
    void server.close().finally(stop)
  }
  process.stdin.once('end', close)
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, close)
  await server.connect(new StdioServerTransport())
}
