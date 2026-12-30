import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { row } from '../generate/project.js'
import type { Grants } from '../generate/sources.js'
import { VERSION } from '../version.js'
import { stepRow } from './infer.js'
import { recording } from './session.js'
export { teacherConfig } from './session.js'

const task = identifier.refine(
  (v) =>
    !['mcp', 'input', 'report'].includes(v.toLowerCase()) && !v.toLowerCase().startsWith('a2m_'),
)
const failure = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] })
function reason(e: unknown) {
  const code = e instanceof Error ? e.message.split(':')[0]! : ''
  if (code === 'TEAM_REVISION_CHANGED') return 'TRACE_REVISION_CHANGED'
  if (/^(?:TRACE|STUDIO|GENERATE)_[A-Z_]+$/.test(code)) return code
  return 'TRACE_UNAVAILABLE'
}

export async function teacher(directory: string, workspace: string, policy: Grants) {
  const app = await recording(directory, workspace, policy)
  const tools = new Map<string, { tool: Tool; run: (raw: unknown) => Promise<object> }>()
  function register<T extends z.ZodObject>(
    name: string,
    description: string,
    schema: T,
    run: (data: z.infer<T>) => Promise<object> | object,
  ) {
    const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, {
      io: 'input',
      target: 'draft-7',
    })
    const read = ['a2m_catalog', 'a2m_preview', 'a2m_run', 'a2m_check'].includes(name)
    const tool: Tool = {
      name,
      description,
      inputSchema: inputSchema as Tool['inputSchema'],
      annotations: {
        readOnlyHint: read,
        idempotentHint: read,
        destructiveHint: name === 'a2m_discard',
        openWorldHint: ['a2m_step', 'a2m_publish', 'a2m_run', 'a2m_check'].includes(name),
      },
    }
    tools.set(name, {
      tool,
      run: async (raw) => {
        const input = schema.safeParse(raw)
        if (!input.success) throw new Error('TRACE_INPUT')
        // Forget a draft even when its source has gone stale.
        if (name !== 'a2m_discard') await app.recheck()
        return run(input.data)
      },
    })
  }
  register(
    'a2m_catalog',
    'List approved read-only operations available for demonstrations.',
    z.strictObject({ query: z.string().max(120).optional() }),
    (a) => app.list(a.query),
  )
  register(
    'a2m_begin',
    'Start one in-memory example using non-sensitive task inputs. Demonstrate at least two distinct examples.',
    z.strictObject({ input: row }),
    (a) => app.begin(a.input),
  )
  register(
    'a2m_step',
    'Execute and record one approved operation. Supply values from the current example, earlier results or declared enum options. Repeat the same sequence in every example.',
    z.strictObject({ tool: identifier, input: stepRow }),
    (a) => app.step(a.tool, a.input),
  )
  register(
    'a2m_finish',
    'Finish this example by naming one or more observed output values. The field names must be consistent across examples.',
    z.strictObject({ output: row }),
    (a) => app.finish(a.output),
  )
  register(
    'a2m_discard',
    'Forget the current unfinished demonstration, or set all to clear all in-memory examples.',
    z.strictObject({ all: z.boolean().optional() }),
    (a) => app.discard(a.all),
  )
  register(
    'a2m_preview',
    'Infer and review the workflow without publishing. If ambiguous, demonstrate another example where the candidates differ.',
    z.strictObject({}),
    () => app.preview(),
  )
  register(
    'a2m_publish',
    'After preview and user review, replay all steps and verify with an independently known new answer. Write a new scoped bundle in the approved directory. Never replaces an existing task.' +
      (policy.keepExamples
        ? ' This session also saves the task inputs and expected outputs in a separate local review file.'
        : ''),
    z.strictObject({ name: task, holdout: z.strictObject({ input: row, output: row }) }),
    (a) => app.create(a.name, a.holdout),
  )
  register(
    'a2m_run',
    'Run a generated read-only task within this catalog, using its reviewed revision.',
    z.strictObject({ name: task, pin: z.string().regex(/^[a-f0-9]{64}$/), input: row }),
    (a) => app.run(a.name, a.pin, a.input),
  )
  register(
    'a2m_check',
    'Replay independent examples on a generated task, reporting mismatched fields without sample values.',
    z.strictObject({
      name: task,
      pin: z.string().regex(/^[a-f0-9]{64}$/),
      examples: z
        .array(z.strictObject({ input: row, output: row }))
        .min(1)
        .max(32),
    }),
    (a) => app.check(a.name, a.pin, a.examples),
  )
  const server = new Server(
    { name: 'any2mcp-teacher', version: VERSION },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...tools.values()].map((v) => v.tool),
  }))
  let active = false
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const entry = tools.get(params.name)
    if (!entry) return failure('TRACE_UNKNOWN_TOOL')
    if (active) return failure('TRACE_BUSY')
    active = true
    try {
      const data = await entry.run(params.arguments ?? {})
      return {
        structuredContent: { ...data },
        content: [{ type: 'text' as const, text: JSON.stringify(data) }],
      }
    } catch (e) {
      const code = reason(e)
      if (code === 'TRACE_AMBIGUOUS' && e instanceof Error && 'diagnostic' in e)
        return { ...failure(code), _meta: { 'any2mcp.dev/ambiguity': e.diagnostic } }
      return failure(code)
    } finally {
      active = false
    }
  })
  return server
}
export async function serveTeacher(directory: string, workspace: string, policy: Grants) {
  const server = await teacher(directory, workspace, policy)
  const close = () => {
    void server.close()
  }
  process.stdin.once('end', close)
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, close)
  await server.connect(new StdioServerTransport())
}
