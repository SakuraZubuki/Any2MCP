import type { WorkflowPeer } from './workflows/index.js'
import { VERSION } from './version.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { identifier } from './capability.js'
import type { Policy } from './server.js'

export function transportOptions(
  directory: string,
  policy: Policy,
  tasks?:
    | string[]
    | { studio: string }
    | { teacher: string; keepExamples?: boolean }
    | { recorded: string[] },
) {
  if (policy.writeJournal !== undefined && !policy.writeJournal.trim())
    throw new Error('Expected a journal directory')
  const env: Record<string, string> = {}
  if (process.env.ANY2MCP_BROWSER === 'chromium') env.ANY2MCP_BROWSER = 'chromium'
  if (
    (policy.allowOffice || policy.allowCalc || policy.allowSheet?.length) &&
    process.env.ANY2MCP_SOFFICE
  )
    env.ANY2MCP_SOFFICE = process.env.ANY2MCP_SOFFICE
  return {
    command: process.execPath,
    args: [
      fileURLToPath(new URL('./cli.js', import.meta.url)),
      ...(tasks
        ? Array.isArray(tasks)
          ? ['serve-batch', ...tasks]
          : 'recorded' in tasks
            ? ['serve-batch', ...tasks.recorded, '--recorded']
            : 'teacher' in tasks
              ? [
                  'teacher',
                  '--workspace',
                  tasks.teacher,
                  '--confirm-samples',
                  ...(tasks.keepExamples ? ['--keep-examples'] : []),
                ]
              : ['studio', '--workspace', tasks.studio, '--confirm-samples']
        : ['serve']),
      '--tools',
      directory,
      ...(policy.allowPeer ?? []).flatMap((file) => ['--allow-peer', resolve(file)]),
      ...(policy.allowPeerTool ?? []).flatMap((name) => ['--allow-peer-tool', name]),
      ...(policy.allowLsp ?? []).flatMap((v) => ['--allow-lsp', v]),
      ...(policy.allowCalc ? ['--allow-calc'] : []),
      ...(policy.allowUnits ? ['--allow-units'] : []),
      ...(policy.allowIcu ? ['--allow-icu'] : []),
      ...(policy.allowPython ?? []).flatMap((file) => [
        '--allow-python',
        file.startsWith('stdlib:') ? file : resolve(file),
      ]),
      ...(policy.allowSheet ?? []).flatMap((f) => ['--allow-sheet', resolve(f)]),
      ...(policy.allowSheetTool ?? []).flatMap((n) => ['--allow-sheet-tool', n]),
      ...(policy.allowJsdoc ?? []).flatMap((file) => ['--allow-jsdoc', resolve(file)]),
      ...(policy.allowExport ?? []).flatMap((name) => ['--allow-export', name]),
      ...(policy.allowFunction ?? []).flatMap((name) => ['--allow-function', name]),
      ...(policy.allowImages ?? []).flatMap((file) => ['--allow-images', resolve(file)]),
      ...(policy.allowReader ?? []).flatMap((name) => ['--allow-reader', name]),
      ...(policy.allowWasm ?? []).flatMap((file) => ['--allow-wasm', resolve(file)]),
      ...(policy.allowRpc ?? []).flatMap((name) => ['--allow-rpc', name]),
      ...(policy.allowDataset ?? []).flatMap((file) => ['--allow-dataset', resolve(file)]),
      ...(policy.allowNative ?? []).flatMap((file) => ['--allow-native', resolve(file)]),
      ...(policy.allowFilter ?? []).flatMap((file) => ['--allow-filter', resolve(file)]),
      ...(policy.team !== undefined ? ['--team', resolve(policy.team)] : []),
      ...(policy.pin !== undefined ? ['--pin', policy.pin] : []),
      ...(policy.readback ?? []).flatMap((file) => ['--readback', resolve(file)]),
      ...(policy.workflow ?? []).flatMap((file) => ['--workflow', resolve(file)]),
      ...(policy.writeJournal !== undefined
        ? ['--write-journal', resolve(policy.writeJournal)]
        : []),
      ...(policy.only ?? []).flatMap((v) => ['--only', v]),
      ...(policy.allowHelp ?? []).flatMap((v) => ['--allow-help', v]),
      ...(policy.allowPack ?? []).flatMap((v) => ['--allow-pack', v]),
      ...(policy.allowDesktop ?? []).flatMap((v) => ['--allow-desktop', v]),
      ...(policy.allowVim ? ['--allow-vim'] : []),
      ...(policy.allowEditor ? ['--allow-editor'] : []),
      ...(policy.allowOffice ? ['--allow-office'] : []),
      ...(policy.allowPandoc ? ['--allow-pandoc'] : []),
      ...policy.allowOrigin.flatMap((value) => ['--allow-origin', value]),
      ...policy.allowWrite.flatMap((value) => ['--allow-write', value]),
    ],
    env: Object.keys(env).length ? env : undefined,
  }
}
export async function withClient<T>(
  directory: string,
  policy: Policy,
  run: (client: Client) => Promise<T>,
) {
  const client = new Client({ name: 'any2mcp-client', version: VERSION })
  const transport = new StdioClientTransport(transportOptions(directory, policy))
  try {
    await client.connect(transport)
    return await run(client)
  } finally {
    await client.close()
  }
}
export async function call(client: WorkflowPeer, name: string, input: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: input })
  if (result.isError) {
    const first = Array.isArray(result.content) ? result.content[0] : null
    throw new Error(first?.type === 'text' ? first.text : 'Tool failed')
  }
  if (!result.structuredContent) throw new Error('Missing structured result')
  return result.structuredContent as Record<string, unknown>
}
function endpoint(value: string) {
  const [tool, key, ...rest] = value.split('.')
  if (rest.length) throw new Error('Use tool.field')
  return { tool: identifier.parse(tool), key: identifier.parse(key) }
}
// A deliberately small graph: a typed edge from one read result to a single-input task.
export async function pipe(
  client: Client,
  source: string,
  target: string,
  input: Record<string, unknown>,
) {
  const from = endpoint(source),
    to = endpoint(target)
  const { tools } = await client.listTools()
  const a = tools.find((t) => t.name === from.tool)
  const b = tools.find((t) => t.name === to.tool)
  const output = a?.outputSchema?.properties?.[from.key]
  const dest = b?.inputSchema.properties?.[to.key]
  if (
    !a?.annotations?.readOnlyHint ||
    !b ||
    a === b ||
    !output ||
    !dest ||
    (output as { type?: string }).type !== 'string' ||
    (dest as { type?: string }).type !== 'string' ||
    b.inputSchema.required?.some((k) => k !== to.key)
  )
    throw new Error('Invalid or unauthorized edge')
  const value = (await call(client, from.tool, input))[from.key]
  if (typeof value !== 'string') throw new Error('Source did not return a string')
  return call(client, to.tool, { [to.key]: value })
}
