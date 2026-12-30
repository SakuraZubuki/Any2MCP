import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { loadTools, type Capability } from '../capability.js'
import { authorizedTools, isWrite, type Policy } from '../catalog.js'
import { loadNativeSources } from '../native/index.js'
import { bindings } from '../filter/profile.js'
import { transportOptions } from '../client.js'
import { VERSION } from '../version.js'
import { planWorkflow, runWorkflow, workflowTool, type WorkflowPeer } from '../workflows/index.js'
import { guardWrite } from './readback.js'
import { assignTeam } from './contract.js'

type Worker = { client: Client; expected: Capability[]; snapshot?: Tool[] }
const changed = () => new Error('TEAM_CATALOG_CHANGED')
async function inventory(worker: Worker) {
  const { tools, nextCursor } = await worker.client.listTools()
  if (
    nextCursor !== undefined ||
    tools.length !== worker.expected.length ||
    new Set(tools.map((t) => t.name)).size !== tools.length
  )
    throw changed()
  for (const t of worker.expected) {
    const entry = tools.find((actual) => actual.name === t.name)
    if (
      !entry ||
      entry._meta?.['any2mcp.dev/fingerprint'] !== t.evidence.fingerprint ||
      entry._meta?.['any2mcp.dev/provider'] !== t.contract.provider ||
      entry.annotations?.readOnlyHint !== !isWrite(t) ||
      entry.annotations?.destructiveHint !== isWrite(t)
    )
      throw changed()
  }
  if (worker.snapshot && !isDeepStrictEqual(worker.snapshot, tools)) throw changed()
  worker.snapshot ??= structuredClone(tools)
  return tools
}
export async function teamRuntime(
  directory: string,
  policy: Policy,
  file: string,
  proposed?: string,
) {
  if (policy.readback?.length || policy.workflow?.length)
    throw new Error('TEAM_REQUIRES_BASE_TOOLS')
  const filterFiles = policy.allowFilter ?? []
  const filters = await bindings(filterFiles)
  const profiles = new Map([...filters.keys()].map((id, i) => [id, filterFiles[i]!]))
  const nativeSources = await loadNativeSources(policy.allowNative ?? [])
  const nativeFiles = new Map(
    Array.from(nativeSources, ([digest, source]) => [digest, source.file]),
  )
  const allowed = authorizedTools(await loadTools(directory), policy, filters, nativeSources)
  const team = await assignTeam(file, allowed, policy, profiles, nativeFiles, proposed)
  const server = new Server(
    { name: 'any2mcp-team', version: VERSION },
    { capabilities: { tools: {} } },
  )
  const workers = new Map<string, Worker>()
  const stop = async () => {
    await Promise.allSettled([...workers.values()].map((w) => w.client.close()))
  }
  function roleConfig(name: string) {
    const member = team.members.get(name)
    if (!member) throw new Error('TEAM_UNKNOWN_ROLE')
    if (team.readback && member.tools.some(isWrite)) throw new Error('TEAM_GUARDED_WRITER')
    return {
      mcpServers: { ['any2mcp_' + name]: transportOptions(resolve(directory), member.policy) },
    }
  }
  try {
    // Child processes receive a role-specific policy only. The coordinator owns
    // the field graph and never forwards caller-provided tool names or metadata.
    for (const [role, member] of team.members) {
      const client = new Client({ name: 'any2mcp-' + role, version: VERSION })
      workers.set(role, { client, expected: member.tools })
      await client.connect(
        new StdioClientTransport(transportOptions(resolve(directory), member.policy)),
      )
    }
    const peer: WorkflowPeer = {
      async listTools() {
        return { tools: (await Promise.all([...workers.values()].map(inventory))).flat() }
      },
      async callTool(params) {
        const role = team.assignments.get(params.name)
        const worker = role ? workers.get(role) : undefined
        if (!worker) throw changed()
        await inventory(worker)
        return worker.client.callTool({ name: params.name, arguments: params.arguments })
      },
    }
    const plan = await planWorkflow(peer, team.workflow)
    const guard = await guardWrite(team, peer)
    const published = guard
      ? await workflowTool({ ...peer, listTools: guard.listTools }, team.name, guard.workflow)
      : await workflowTool(peer, team.name, team.workflow)
    if (guard)
      published.description =
        'Run the approved workflow, write only if absent and independently verify the final state. Do not repeat uncertain actions.'
    const review = {
      tool: team.name,
      revision: team.pin,
      roles: Array.from(team.members, ([role, member]) => ({
        role,
        tools: member.policy.only,
        receives: member.receives,
        revision: member.policy.pin,
      })),
      ...plan,
      ...(guard ? { readback: guard.review, outputs: guard.workflow.outputs } : {}),
      steps: plan.steps.map((s) => ({ ...s, role: team.assignments.get(s.tool) })),
    }
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [published] }))
    const error = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] })
    let busy = false
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (params.name !== team.name) return error('TEAM_UNKNOWN_TOOL')
      if (busy) return error('TEAM_BUSY')
      busy = true
      try {
        if (guard) return await guard.run(params.arguments ?? {})
        const result = await runWorkflow(peer, team.workflow, params.arguments ?? {})
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          structuredContent: result,
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : ''
        if (msg.startsWith('OUTCOME_UNKNOWN'))
          return error('OUTCOME_UNKNOWN: inspect the target before retrying.')
        const code = msg.split(' ')[0]!
        return error(
          [
            'INVALID_INPUT',
            'INVALID_ARGUMENT',
            'INCOMPATIBLE_VALUE',
            'READ_FAILED',
            'CATALOG_CHANGED',
            'CATALOG_UNAVAILABLE',
          ].includes(code)
            ? code
            : 'TEAM_FAILED',
        )
      } finally {
        busy = false
      }
    })
    return { server, stop, review, roleConfig, pin: team.pin }
  } catch (e) {
    await stop()
    throw e
  }
}
