import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { type Browser } from 'playwright-core'
import { z } from 'zod'
import {
  capability,
  identifier,
  loadTools,
  localOrigin,
  strings,
  type Capability,
} from './capability.js'
import { ExecutionFailure, launch, submit } from './browser.js'
import { readApi } from './openapi.js'

export interface Policy {
  allowOrigin: string[]
  allowWrite: string[]
}
export function createServer(tools: Capability[], policy: Policy) {
  const server = new McpServer({ name: 'any2mcp', version: '0.1.0' })
  const origins = new Set(policy.allowOrigin.map((value) => localOrigin.parse(value)))
  const writes = new Set(policy.allowWrite.map((value) => identifier.parse(value)))
  const enabled = tools.map((t) => capability.parse(t)).filter((t) => origins.has(t.origin))
  for (const name of writes) {
    if (!enabled.some((t) => t.contract.provider === 'form' && t.name === name))
      throw new Error('Write permission must refer to a form on an allowed origin')
  }
  let shared: Promise<Browser> | undefined
  let busy = false
  let count = 0
  const stop = async () => {
    await shared?.then((b) => b.close()).catch(() => {})
  }
  for (const tool of enabled) {
    const contract = tool.contract
    const read = contract.provider === 'openapi'
    if (!read && !writes.has(tool.name)) continue
    const outputSchema = read
      ? strings(contract.outputs)
      : z.strictObject({ confirmed: z.string() })
    const inputSchema = strings(contract.inputs)
    server.registerTool(
      tool.name,
      {
        description: read
          ? 'Read ' + tool.path + ' on ' + tool.origin + ' and check the documented JSON response.'
          : 'Submit ' +
            contract.form +
            ' on ' +
            tool.origin +
            '. Check visible confirmation against ' +
            contract.match +
            '. Do not repeat ambiguous writes.',
        inputSchema,
        outputSchema,
        annotations: {
          readOnlyHint: read,
          destructiveHint: !read,
          idempotentHint: read,
          openWorldHint: true,
        },
      },
      async (args) => {
        try {
          const input = inputSchema.parse(args)
          const data = read ? await readApi(tool, input) : await write(tool, input)
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(data) }],
            structuredContent: data,
          }
        } catch (e) {
          const text =
            e instanceof ExecutionFailure
              ? e.message
              : read
                ? 'READ_FAILED: GET did not return the documented response.'
                : 'PRECONDITION_FAILED: unable to prepare browser.'
          return { content: [{ type: 'text' as const, text }], isError: true }
        }
      },
    )
    count++
  }
  if (!count) throw new Error('No tools authorized. Check --allow-origin and --allow-write.')
  async function write(tool: Capability, input: Record<string, string>) {
    if (busy)
      throw new ExecutionFailure('BUSY: a submission is in progress. No second action started.')
    busy = true
    try {
      shared ??= launch().catch((e) => {
        shared = undefined
        throw e
      })
      return await submit(await shared, tool, input)
    } finally {
      busy = false
    }
  }
  return { server, stop }
}

export async function serve(directory: string, policy: Policy) {
  const { server, stop } = createServer(await loadTools(directory), policy)
  const transport = new StdioServerTransport()
  process.stdin.once('end', () => {
    void server.close().finally(stop)
  })
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.once(sig, () => {
      void server.close().finally(stop)
    })
  await server.connect(transport)
}
