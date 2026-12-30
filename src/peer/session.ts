import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  DEFAULT_INHERITED_ENV_VARS,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js'
import {
  ErrorCode,
  McpError,
  ListToolsResultSchema,
  ToolListChangedNotificationSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { parseJson } from '../strict-json.js'
import { PeerError, fields, safeName, serverInfo, validate, type PeerContract } from './contract.js'
import { hash } from './source.js'

const property = z.strictObject({
  type: z.literal('string'),
  minLength: z.int().min(0).max(4096).optional(),
  maxLength: z.int().positive().max(4096).optional(),
  enum: z.array(z.string()).min(1).max(32).optional(),
  description: z.string().max(1024).optional(),
})
const shape = z.strictObject({
  type: z.literal('object'),
  properties: z.record(safeName, property),
  required: z.array(safeName).min(1).max(16),
  additionalProperties: z.literal(false),
  $schema: z
    .enum([
      'http://json-schema.org/draft-07/schema#',
      'https://json-schema.org/draft/2020-12/schema',
    ])
    .optional(),
  description: z.string().max(1024).optional(),
})
function translate(raw: unknown) {
  if (
    raw &&
    typeof raw === 'object' &&
    'properties' in raw &&
    raw.properties &&
    Object.hasOwn(raw.properties, '__proto__')
  )
    throw new PeerError('SCHEMA')
  const parsed = shape.parse(raw)
  const entries = Object.entries(parsed.properties)
  if (
    entries.length !== parsed.required.length ||
    entries.some(([name]) => !parsed.required.includes(name))
  )
    throw new PeerError('SCHEMA')
  return fields.parse(
    entries.map(([name, p]) => ({
      name,
      min: p.minLength ?? 0,
      max: p.maxLength ?? 4096,
      ...(p.enum ? { choices: p.enum } : {}),
    })),
  )
}

type Binding = Pick<PeerContract, 'operation' | 'server' | 'schemaDigest' | 'inputs' | 'outputs'>
function inspect(tool: Tool, server: Binding['server']) {
  const a = tool.annotations
  if (!safeName.safeParse(tool.name).success) throw new PeerError('RESTRICTED_NAME')
  if (
    a?.readOnlyHint !== true ||
    a.destructiveHint !== false ||
    a.openWorldHint !== false ||
    (tool.execution?.taskSupport && tool.execution.taskSupport !== 'forbidden')
  )
    throw new PeerError('EFFECT')
  try {
    const inputs = translate(tool.inputSchema)
    const outputs = translate(tool.outputSchema)
    const schemaDigest = hash(
      JSON.stringify([tool.name, tool.inputSchema, tool.outputSchema, a, tool.execution]),
    )
    return { operation: tool.name, server, schemaDigest, inputs, outputs }
  } catch {
    throw new PeerError('SCHEMA')
  }
}

const options = { timeout: 2500 }
class Session {
  changed = false
  constructor(
    readonly client: Client,
    readonly server: Binding['server'],
  ) {
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      this.changed = true
    })
  }
  private async list() {
    const tools = new Map<string, Tool>()
    let cursor: string | undefined
    for (let page = 0; page < 4; page++) {
      // Avoid compiling peer-supplied JSON Schema into validator code. Parse
      // SDK envelopes, then validate only the closed string subset above.
      const result = await this.client.request(
        { method: 'tools/list', params: cursor ? { cursor } : {} },
        ListToolsResultSchema,
        options,
      )
      for (const tool of result.tools) {
        if (tools.has(tool.name) || tools.size >= 128) throw new PeerError('CATALOG')
        tools.set(tool.name, tool)
      }
      if (this.changed) throw new PeerError('CHANGED')
      if (result.nextCursor === undefined) return tools
      if (!result.nextCursor || result.nextCursor.length > 256) throw new PeerError('CATALOG')
      cursor = result.nextCursor
    }
    throw new PeerError('CATALOG')
  }
  async catalog() {
    const entries = await this.list()
    const tools = [...entries.values()].map((tool) => {
      try {
        const { operation: name, inputs, outputs } = inspect(tool, this.server)
        return { name, status: 'supported' as const, inputs, outputs }
      } catch (e) {
        return {
          ...(identifier.safeParse(tool.name).success ? { name: tool.name } : {}),
          status: 'unsupported' as const,
          reason: e instanceof PeerError ? e.message : 'PEER_SCHEMA',
        }
      }
    })
    const supported = tools.filter((tool) => tool.status === 'supported').length
    return {
      server: this.server,
      tools,
      summary: { supported, unsupported: tools.length - supported },
    }
  }
  async select(operation: string): Promise<Binding> {
    const tool = (await this.list()).get(operation)
    if (!tool) throw new PeerError('REMOVED')
    return inspect(tool, this.server)
  }
  private async verify(c: Binding) {
    const current = await this.select(c.operation)
    for (const key of ['server', 'schemaDigest', 'inputs', 'outputs'] as const)
      if (!isDeepStrictEqual(current[key], c[key])) throw new PeerError('CHANGED')
  }
  async invoke(c: Binding, input: Record<string, string>) {
    await this.verify(c)
    const result = await this.client.callTool(
      { name: c.operation, arguments: input },
      undefined,
      options,
    )
    if (
      result.isError ||
      !result.structuredContent ||
      !Array.isArray(result.content) ||
      result.content.length > 1
    )
      throw new PeerError('RESULT')
    const output = validate(result.structuredContent, c.outputs, 'RESULT')
    const backup = result.content[0]
    if (backup) {
      try {
        if (
          backup.type !== 'text' ||
          !isDeepStrictEqual(parseJson(Buffer.from(backup.text)), output)
        )
          throw new Error()
      } catch {
        throw new PeerError('RESULT')
      }
    }
    await this.verify(c)
    return output
  }
}

const runner = fileURLToPath(new URL('runner.js', import.meta.url))
// npm may hoist the SDK outside the any2mcp package. Resolve the two
// fixed imports in our own module context, never relative to the peer.
function dependencyPaths() {
  const marker = sep + 'node_modules' + sep
  const directories = new Set<string>()
  for (const specifier of ['@modelcontextprotocol/sdk/server/index.js', 'zod']) {
    const path = fileURLToPath(import.meta.resolve(specifier))
    const offset = path.lastIndexOf(marker)
    if (offset < 0) throw new PeerError('UNAVAILABLE')
    directories.add(path.slice(0, offset + marker.length))
  }
  return [...directories]
}
const manifest = fileURLToPath(new URL('../../package.json', import.meta.url))
function transport(cwd: string) {
  const env = Object.fromEntries(DEFAULT_INHERITED_ENV_VARS.map((key) => [key, '']))
  const permission = process.allowedNodeEnvironmentFlags.has('--permission')
    ? '--permission'
    : '--experimental-permission'
  const paths = [runner, ...dependencyPaths(), manifest, join(cwd, 'entry.mjs')]
  if (paths.some((path) => /[*,\r\n]/.test(path))) throw new PeerError('UNAVAILABLE')
  return new StdioClientTransport({
    command: process.execPath,
    args: [
      permission,
      '--experimental-vm-modules',
      '--preserve-symlinks',
      '--preserve-symlinks-main',
      '--max-old-space-size=96',
      ...paths.map((path) => '--allow-fs-read=' + path),
      runner,
    ],
    env: { ...env, HOME: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd },
    cwd,
    stderr: 'ignore',
    maxBufferSize: 512 * 1024,
  })
}
let active = 0
export async function withPeer<T>(data: Buffer, run: (peer: Session) => Promise<T>): Promise<T> {
  if (active >= 4) throw new PeerError('BUSY')
  active++
  let directory: string | undefined
  try {
    directory = await mkdtemp(join(await realpath(tmpdir()), 'any2mcp-peer-'))
    await writeFile(join(directory, 'entry.mjs'), data, { flag: 'wx', mode: 0o400 })
    const io = transport(directory)
    const client = new Client({ name: 'any2mcp-peer', version: '1' }, { capabilities: {} })
    const timer = setTimeout(() => {
      void io.close()
    }, 12000)
    try {
      await client.connect(io, options)
      const server = serverInfo.safeParse(client.getServerVersion())
      if (!server.success || !client.getServerCapabilities()?.tools) throw new PeerError('SERVER')
      return await run(new Session(client, server.data))
    } finally {
      clearTimeout(timer)
      await client.close()
    }
  } catch (e) {
    if (e instanceof McpError && e.code === ErrorCode.RequestTimeout) throw new PeerError('TIMEOUT')
    throw e instanceof PeerError ? e : new PeerError('UNAVAILABLE')
  } finally {
    active--
    if (directory)
      await rm(directory, { recursive: true, force: true }).catch(() => {
        throw new PeerError('CLEANUP')
      })
  }
}
