import { verifyAgreement, type Agreement } from './agreement.js'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { identifier } from '../primitives.js'
import { save } from './deploy.js'
import { transportOptions } from '../client.js'
import type { Policy } from '../catalog.js'

type Revision = { name: string; pin: string }
type Dependency = { name: string; provider: string; fingerprint: string }
type Report = Revision & { selected: Dependency[] }
export type Servers = Record<string, ReturnType<typeof transportOptions>>

// The set of names matters, but its presentation order and install path do not.
export function batchPin(tasks: Revision[]) {
  if (
    tasks.length < 2 ||
    tasks.length > 16 ||
    new Set(tasks.map((t) => t.name.toLowerCase())).size !== tasks.length ||
    tasks.some((t) => !identifier.safeParse(t.name).success || !/^[0-9a-f]{64}$/.test(t.pin))
  )
    throw new Error('BATCH_INVALID_REVISIONS')
  const pairs = tasks
    .map(({ name, pin }) => [name, pin] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash('sha256')
    .update(JSON.stringify(['any2mcp-batch-v1', pairs]))
    .digest('hex')
}

export function dependencies(tasks: Pick<Report, 'name' | 'selected'>[]) {
  const sources = new Map<string, Dependency & { tasks: string[] }>()
  for (const task of tasks)
    for (const item of task.selected) {
      const current = sources.get(item.fingerprint) ?? { ...item, tasks: [] }
      current.tasks.push(task.name)
      sources.set(item.fingerprint, current)
    }
  return [...sources.values()]
}

export async function writeBatch<T extends Report, E extends object>(
  root: string,
  target: string,
  policy: Policy,
  servers: Servers,
  tasks: T[],
  extra: E,
  recorded = false,
  plan?: Agreement,
) {
  const report = {
    version: 1,
    pin: batchPin(tasks),
    dependencies: dependencies(tasks),
    tasks,
    ...extra,
  }
  const names = tasks.map((t) => t.name)
  const { bindProjects } = await import('./inspect.js')
  const { tasks: checked, grants } = await bindProjects(
    names.map((name) => ({ name, sources: [] })),
    root,
    { ...policy, only: undefined, pin: report.pin },
    recorded,
  )
  const scope = grants.scope(checked.flatMap((t) => t.original.tools))
  const settings = { ...scope, only: [...new Set(scope.only)], pin: report.pin }
  const gateway = transportOptions(target, settings, recorded ? { recorded: names } : names)
  const agreement = plan ? await verifyAgreement(root, names, settings, recorded, plan) : undefined
  if (agreement) {
    const service = { ...gateway, args: [...gateway.args, '--agree-as', agreement.name] }
    await save(join(root, 'agreement.json'), { mcpServers: { any2mcp_agreement: service } })
  }
  await save(join(root, 'gateway.json'), { mcpServers: { any2mcp: gateway } })
  await save(join(root, 'mcp.json'), { mcpServers: servers })
  const result = agreement ? { ...report, agreement } : report
  await save(join(root, 'report.json'), result)
  return result
}
