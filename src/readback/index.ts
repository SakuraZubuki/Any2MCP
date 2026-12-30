import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { call } from '../client.js'
import { requestField } from '../journal.js'
import type { createServer } from '../server.js'
import { VERSION } from '../version.js'
import { checkValues, compatible } from '../workflows/contracts.js'
import { runWorkflow, type WorkflowPeer } from '../workflows/index.js'
import { compile, snapshot, type Plan } from './contract.js'

type Data = Record<string, unknown>
const error = (code: string) => ({
  isError: true,
  content: [{ type: 'text' as const, text: code }],
})
function result(status: string, confirmation: string) {
  const structuredContent = { status, confirmation }
  return {
    structuredContent,
    content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }],
  }
}

export async function executeReadback(
  client: WorkflowPeer,
  plan: Plan,
  input: Data,
  unchanged: (phase: 'before' | 'write' | 'after') => Promise<boolean>,
) {
  const { action, observer, presence, match, keys, record } = plan
  const pairs = Object.entries(match)
  if (!checkValues(plan.inputs, input)) return error('READBACK_INVALID_INPUT')
  const id = input.requestId
  if (
    plan.journal &&
    (typeof id !== 'string' ||
      id.length < requestField.min ||
      id.length > requestField.max ||
      id.trim() !== id ||
      /[\x00-\x1f\x7f]/.test(id))
  )
    return error('READBACK_INVALID_INPUT')
  const args = Object.fromEntries(
    Object.entries(plan.lookup).map(([field, name]) => [field, input[name]]),
  )
  if (
    !checkValues(plan.query, args) ||
    Object.values(args).some((value) => typeof value === 'string' && !value.trim()) ||
    pairs.some(([field, name]) => !compatible(record.properties[field]!, input[name]))
  )
    return error('READBACK_INVALID_INPUT')

  async function observe(phase: 'before' | 'after') {
    if (!(await unchanged(phase))) return 'unknown'
    const row = await call(client, observer, args).catch(() => undefined)
    if (!row || !checkValues(record, row)) return 'unknown'
    if (pairs.some(([field, source]) => keys.has(source) && row[field] !== input[source]))
      return 'unknown'
    if (row[presence.field] === presence.present)
      return pairs.every(([field, source]) => row[field] === input[source]) ? 'match' : 'conflict'
    if (row[presence.field] !== presence.absent) return 'unknown'
    return pairs.every(
      ([field, source]) => keys.has(source) || row[field] === '' || !Object.hasOwn(row, field),
    )
      ? 'absent'
      : 'unknown'
  }
  const before = await observe('before')
  if (before === 'match') return result('already_present', 'not_called')
  if (before === 'conflict') return error('READBACK_CONFLICT')
  if (before !== 'absent' || !(await unchanged('write'))) return error('READBACK_UNAVAILABLE')

  // Exactly one attempt. Loss of acknowledgement still requires a fresh,
  // independent observation. Never infer failure or absence from an exception.
  let confirmation = 'unknown'
  try {
    const receipt =
      typeof action === 'string'
        ? await call(client, action, input)
        : await runWorkflow(client, action, input)
    if (checkValues(plan.outputs, receipt))
      confirmation =
        plan.journal && receipt.delivery === 'prior_confirmation'
          ? 'prior_confirmation'
          : 'received'
  } catch {
    // The action may have reached its destination. Do not forward private errors.
  }
  if ((await observe('after')) !== 'match')
    return error(
      'READBACK_UNCERTAIN: confirmation=' + confirmation + '. Inspect the target before retrying.',
    )
  return result(
    confirmation === 'received' ? 'verified' : 'observed_without_confirmation',
    confirmation,
  )
}

export async function createReadbackRuntime(
  internal: ReturnType<typeof createServer>,
  files: string[],
) {
  const [outside, inside] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'any2mcp-readback-client', version: VERSION })
  const server = new Server(
    { name: 'any2mcp-readback', version: VERSION },
    { capabilities: { tools: {} } },
  )
  const stop = async () => {
    await Promise.allSettled([client.close(), internal.server.close()])
    await internal.stop()
  }
  try {
    if (!files.length) throw new Error()
    await internal.server.connect(inside)
    await client.connect(outside)
    const initial = await snapshot(client)
    const unchanged = () =>
      snapshot(client).then(
        (next) => isDeepStrictEqual(initial, next),
        () => false,
      )
    const plans = new Map<string, Plan>()
    for (const file of files) {
      const name = basename(file, '.json').replaceAll('-', '_')
      if (plans.has(name)) throw new Error()
      const source: unknown = JSON.parse(await readFile(file, 'utf8'), (key, value) => {
        if (key === '__proto__') throw new Error()
        return value
      })
      plans.set(name, await compile(client, initial, name, source))
    }
    const tools = Array.from(plans.values(), (plan) => plan.tool)
    let busy = false
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const plan = plans.get(params.name)
      if (!plan) return error('READBACK_UNKNOWN_TOOL')
      if (busy) return error('READBACK_BUSY')
      busy = true
      try {
        return await executeReadback(client, plan, params.arguments ?? {}, unchanged)
      } catch {
        return error('READBACK_UNCERTAIN: inspect the target before retrying.')
      } finally {
        busy = false
      }
    })
    return { server, stop }
  } catch {
    await stop()
    throw new Error('READBACK_INVALID_CONTRACT: check declarations, permissions and tool schemas.')
  }
}
