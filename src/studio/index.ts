import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { conversions } from '../generate/conversions.js'
import { row, lessonExample, maxCandidates, maxUsesPerTool } from '../generate/project.js'
import type { Grants } from '../generate/sources.js'
import { VERSION } from '../version.js'
import { registerDiscovery } from './discovery.js'
import { openStudio } from './workspace.js'
export { studioConfig } from './workspace.js'

const taskName = identifier.refine(
  (v) =>
    !['mcp', 'report', 'input'].includes(v.toLowerCase()) && !v.toLowerCase().startsWith('a2m_'),
)
const example = z.strictObject({ input: row, output: row })
const lesson = {
  conversions,
  maxUsesPerTool,
  name: taskName,
  examples: z
    .array(lessonExample)
    .min(3)
    .max(12)
    .describe('The final example is strictly held out. Use non-sensitive values only.'),
  candidates: z
    .array(identifier)
    .min(1)
    .max(maxCandidates)
    .optional()
    .describe(
      'Optional subset of approved tool names. Otherwise search the entire approved catalog.',
    ),
  maxSteps: z.int().min(1).max(4).optional(),
  maxCalls: z.int().min(1).max(512).optional(),
}
const target = { name: taskName, pin: z.string().regex(/^[a-f0-9]{64}$/) }
const failure = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] })
function reason(e: unknown) {
  const code = e instanceof Error ? e.message.split(':')[0]! : ''
  if (/^(?:STUDIO|GENERATE|CHALLENGE)_[A-Z_]+$/.test(code)) return code
  if (code === 'TEAM_REVISION_CHANGED') return 'STUDIO_REVISION_CHANGED'
  return 'STUDIO_UNAVAILABLE'
}

export async function studio(directory: string, workspace: string, policy: Grants) {
  const app = await openStudio(directory, workspace, policy)
  const tools = new Map<string, { tool: Tool; run: (input: unknown) => Promise<object> }>()
  function register<T extends z.ZodObject>(
    name: string,
    description: string,
    schema: T,
    run: (data: z.infer<T>) => Promise<object> | object,
    write = false,
  ) {
    const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, {
      io: 'input',
      target: 'draft-7',
    })
    const tool: Tool = {
      name,
      description,
      inputSchema: inputSchema as Tool['inputSchema'],
      annotations: {
        readOnlyHint: !write,
        destructiveHint: false,
        idempotentHint: !write,
        openWorldHint: name !== 'a2m_catalog',
      },
    }
    tools.set(name, {
      tool,
      run: async (raw: unknown) => {
        const input = schema.safeParse(raw)
        if (!input.success) throw new Error('STUDIO_INPUT')
        await app.recheck()
        return run(input.data)
      },
    })
  }
  register(
    'a2m_catalog',
    'List the approved read-only candidates. A catalog entry does not give direct execution access.',
    z.strictObject({ query: z.string().max(120).optional() }),
    (a) => app.list(a.query),
  )
  register(
    'a2m_compare',
    'Compare shortest explanations using approved, distinct new inputs. Reports disagreements and unit choices on demonstrated paths. Verify the recommended answer independently before adding it ahead of the final held-out example.',
    z.strictObject({ ...lesson, probes: z.array(row).min(1).max(16) }),
    (a) => app.compare(a, a.probes),
  )
  register(
    'a2m_learn',
    'Infer a task from examples, replay it independently and write a new private MCP bundle inside the approved workspace. Never overwrite an existing task. Use the returned name and pin for testing.',
    z.strictObject(lesson),
    (a) => app.learn(a),
    true,
  )
  register(
    'a2m_run',
    'Run a generated read-only task using its reviewed revision. Returns the actual output.',
    z.strictObject({ ...target, input: row }),
    (a) => app.invoke(a, a.input),
  )
  register(
    'a2m_check',
    'Replay a generated read-only task against independent cases. Reports counts and mismatched fields without the values.',
    z.strictObject({ ...target, examples: z.array(example).min(1).max(32) }),
    (a) => app.invoke(a, undefined, a.examples),
  )

  const server = new Server(
    { name: 'any2mcp-studio', version: VERSION },
    { capabilities: { tools: {}, resources: {}, prompts: {} } },
  )
  registerDiscovery(server, app)
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...tools.values()].map((r) => r.tool),
  }))
  let active = false
  let created = 0
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const entry = tools.get(params.name)
    if (!entry) return failure('STUDIO_UNKNOWN_TOOL')
    if (active) return failure('STUDIO_BUSY')
    const write = params.name === 'a2m_learn'
    if (write && created >= 16) return failure('STUDIO_BUNDLE_LIMIT')
    active = true
    try {
      const data = await entry.run(params.arguments ?? {})
      if (write) created++
      const structuredContent = { ...data }
      return {
        structuredContent,
        content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }],
      }
    } catch (e) {
      return failure(reason(e))
    } finally {
      active = false
    }
  })
  return server
}
export async function serveStudio(directory: string, workspace: string, policy: Grants) {
  const server = await studio(directory, workspace, policy)
  const close = () => {
    void server.close()
  }
  process.stdin.once('end', close)
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, close)
  await server.connect(new StdioServerTransport())
}
