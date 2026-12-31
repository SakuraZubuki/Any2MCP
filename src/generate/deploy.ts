import { observations } from './observations.js'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { z } from 'zod'
import { saveTool, type Capability } from '../capability.js'
import type { Policy } from '../catalog.js'
import { transportOptions, withClient } from '../client.js'
import { runtimeFor } from '../server.js'
import { draftTeam } from '../team/contract.js'
import { verifySuite } from '../verification/index.js'
import type { workflowDefinition } from '../workflows/index.js'
import { confirmDirections } from './conversions.js'
import { projectSuite, type Project } from './project.js'

export async function save(file: string, data: unknown) {
  await writeFile(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
}

export async function deploy<T extends object>(
  project: Project,
  workflow: z.infer<typeof workflowDefinition>,
  selected: Capability[],
  scoped: Policy,
  stage: string,
  dest: string,
  evidence: T,
) {
  const confirmedConversions = confirmDirections(
    project.conversions,
    project.examples.find((e) => e.via)?.via?.length ?? 0,
    workflow,
    selected,
  )
  const tools = join(stage, 'tools')
  for (const t of selected) await saveTool(tools, t)
  const graph = project.name + '.json'
  let team: ReturnType<typeof draftTeam> | undefined
  try {
    team = draftTeam(graph, workflow, selected)
  } catch (e) {
    if (!(e instanceof Error && e.message === 'TEAM_REQUIRES_2_TO_8_GROUPS')) throw e
  }
  await save(join(stage, graph), team ?? workflow)
  const settings = (dir: string, pin?: string) => ({
    ...scoped,
    pin,
    ...(team ? { team: join(dir, graph) } : { workflow: [join(dir, graph)] }),
  })
  const instance = await runtimeFor(tools, settings(stage))
  await instance.server.close().finally(instance.stop)
  if (!('pin' in instance) || typeof instance.pin !== 'string') throw new Error('GENERATE_PIN')
  const pin = instance.pin
  // A fresh real MCP server exposes just the inferred operation. The last
  // task example reaches it here for the first time, never during search.
  const verification = await withClient(tools, settings(stage, pin), async (c) => {
    const { tools: publicTools, nextCursor } = await c.listTools()
    if (
      nextCursor !== undefined ||
      publicTools.length !== 1 ||
      publicTools[0]!.name !== project.name
    )
      throw new Error('GENERATE_SCOPE')
    return verifySuite(c, projectSuite(project))
  })
  if (!verification.ok) {
    if (
      verification.cases.length === project.examples.length &&
      verification.cases.slice(0, -1).every((c) => c.status === 'passed')
    )
      throw new Error('GENERATE_HOLDOUT_FAILED')
    throw new Error('GENERATE_REPLAY_FAILED')
  }
  const report = {
    version: 1,
    name: project.name,
    mode: team ? 'team' : 'workflow',
    pin,
    selected: selected.map((t) => ({
      name: t.name,
      provider: t.contract.provider,
      fingerprint: t.evidence.fingerprint,
    })),
    ...evidence,
    ...observations(project, selected),
    ...(confirmedConversions ? { confirmedConversions } : {}),
    roles: team?.roles,

    verification: verification.summary,
  }
  await save(join(stage, 'report.json'), report)

  const config = transportOptions(join(dest, 'tools'), settings(dest, pin))
  await save(join(stage, 'mcp.json'), { mcpServers: { any2mcp: config } })
  return { config, report }
}
