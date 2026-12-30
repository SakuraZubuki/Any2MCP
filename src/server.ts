import { VERSION } from './version.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { type Browser } from 'playwright-core'
import { z } from 'zod'
import { loadTools, strings, type Capability } from './capability.js'
import { authorizedTools, isWrite, type Policy } from './catalog.js'
export type { Policy } from './catalog.js'
import { describeHelp, runHelp } from './help/index.js'
import { ExecutionFailure, launch, submit } from './browser.js'
import { replayFlow } from './flow.js'
import { describePack, runPack } from './toolpacks/index.js'
import { describeDesktop, runDesktop } from './desktop/index.js'
import { compose } from './workflows/serve.js'
import { convert } from './pandoc.js'
import { readApi } from './openapi.js'

type Arguments = Record<string, string>
type Writer = (tool: Capability, args: Arguments) => Promise<{ confirmed: string }>

// Bind each reviewed declaration to a local implementation. The MCP layer is provider-agnostic.
function bind(tool: Capability, write: Writer) {
  const spec = tool.contract
  switch (spec.provider) {
    case 'help':
      return {
        description: describeHelp(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runHelp(spec, input),
        failure: 'HELP_FAILED: check JSON input, help recipe and installed program.',
      }
    case 'pack':
      return {
        description: describePack(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runPack(spec, input),
        failure: 'PACK_FAILED: check recipe input and installed program.',
      }
    case 'desktop':
      return {
        description: describeDesktop(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runDesktop(spec, input),
        failure: 'DESKTOP_FAILED: check application version and availability.',
      }
    case 'pandoc':
      return {
        description: 'Convert ' + spec.from + ' to plain text with local Pandoc.',
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => convert(spec, input.text!),
        failure: 'CONVERSION_FAILED: check Pandoc version and input.',
      }
    case 'openapi':
      return {
        description:
          'Read ' + tool.path + ' on ' + tool.origin + ' and check the documented JSON response.',
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => readApi(tool, input),
        failure: 'READ_FAILED: GET did not return the documented response.',
      }
    case 'flow':
      return {
        description:
          'Run ' +
          spec.steps.length +
          ' demonstrated steps on ' +
          tool.origin +
          ' and verify ' +
          spec.result.match +
          '. Do not repeat an uncertain action.',
        outputSchema: z.strictObject({ confirmed: z.string() }),
        execute: (input: Arguments) => write(tool, input),
        failure: 'PRECONDITION_FAILED: unable to prepare browser.',
      }
    case 'form':
      return {
        description:
          'Submit ' +
          tool.name +
          ' on ' +
          tool.origin +
          '. Check visible confirmation against ' +
          spec.match +
          '. Do not repeat ambiguous writes.',
        outputSchema: z.strictObject({ confirmed: z.string() }),
        execute: (input: Arguments) => write(tool, input),
        failure: 'PRECONDITION_FAILED: unable to prepare browser.',
      }
  }
}

export function createServer(tools: Capability[], policy: Policy) {
  const server = new McpServer({ name: 'any2mcp', version: VERSION })
  const enabled = authorizedTools(tools, policy)
  let shared: Promise<Browser> | undefined
  let busy = false
  let count = 0
  const stop = async () => {
    await shared?.then((b) => b.close()).catch(() => {})
  }
  for (const tool of enabled) {
    const contract = tool.contract
    const read = !isWrite(tool)
    const { description, outputSchema, execute, failure } = bind(tool, write)
    const inputSchema = strings(contract.inputs)
    server.registerTool(
      tool.name,
      {
        description,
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
          const data = await execute(input)
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(data) }],
            structuredContent: data,
          }
        } catch (e) {
          const text = e instanceof ExecutionFailure ? e.message : failure
          return { content: [{ type: 'text' as const, text }], isError: true }
        }
      },
    )
    count++
  }
  if (!count)
    throw new Error(
      'No tools authorized. Check the --allow-* arguments for the requested providers.',
    )
  async function write(tool: Capability, input: Record<string, string>) {
    if (busy)
      throw new ExecutionFailure('BUSY: a submission is in progress. No second action started.')
    busy = true
    try {
      shared ??= launch().catch((e) => {
        shared = undefined
        throw e
      })
      return await (tool.contract.provider === 'flow' ? replayFlow : submit)(
        await shared,
        tool,
        input,
      )
    } finally {
      busy = false
    }
  }
  return { server, stop }
}

export async function runtimeFor(directory: string, policy: Policy) {
  const internal = createServer(await loadTools(directory), policy)
  return policy.workflow?.length ? compose(internal, policy.workflow) : internal
}

export async function serve(directory: string, policy: Policy) {
  const { server, stop } = await runtimeFor(directory, policy)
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
