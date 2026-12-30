import { createHash } from 'node:crypto'
import { checkPin } from '../team/contract.js'
import { VERSION } from '../version.js'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import type { createServer } from '../server.js'
import { runWorkflow, workflowTool, type StepObserver } from './index.js'

export function workflowPin(revision: string, documents: Map<string, unknown>) {
  return createHash('sha256')
    .update(JSON.stringify([revision, [...documents]]))
    .digest('hex')
}

export async function compose(
  internal: ReturnType<typeof createServer>,
  files: string[],
  expected?: string,
  observer?: StepObserver,
) {
  const [outside, inside] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'any2mcp-workflow-client', version: VERSION })
  const server = new Server(
    { name: 'any2mcp-workflows', version: VERSION },
    { capabilities: { tools: {} } },
  )
  const stop = async () => {
    await Promise.allSettled([client.close(), internal.server.close()])
    await internal.stop()
  }
  try {
    await internal.server.connect(inside)
    await client.connect(outside)
    const documents = new Map<string, unknown>()
    const tools: Tool[] = []
    for (const file of files) {
      const name = basename(file, '.json').replaceAll('-', '_')
      if (documents.has(name)) throw new Error('Duplicate workflow name')
      const document: unknown = JSON.parse(await readFile(file, 'utf8'))
      tools.push(await workflowTool(client, name, document))
      documents.set(name, document)
    }
    const pin = workflowPin(internal.revision, documents)
    checkPin(expected, pin)
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (!documents.has(params.name))
        return { isError: true, content: [{ type: 'text', text: 'UNKNOWN_WORKFLOW' }] }
      try {
        const result = await runWorkflow(
          client,
          documents.get(params.name),
          params.arguments ?? {},
          observer,
        )
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'WORKFLOW_FAILED'
        return { isError: true, content: [{ type: 'text', text: message }] }
      }
    })
    return { server, stop, pin }
  } catch (e) {
    await stop()
    throw e
  }
}
