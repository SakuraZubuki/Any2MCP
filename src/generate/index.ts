import { mkdir, mkdtemp, rm, writeFile, lstat } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { saveTool } from '../capability.js'
import { transportOptions, withClient } from '../client.js'
import { runtimeFor } from '../server.js'
import { draftTeam } from '../team/contract.js'
import { verifySuite } from '../verification/index.js'
import { publish } from '../publish.js'
import { infer } from './infer.js'
import { projectSuite, readProject, type Project } from './project.js'
import { prepareSources, type Grants } from './sources.js'

async function save(file: string, data: unknown) {
  await writeFile(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
}

async function compileBundle(
  project: Project,
  prepare: Awaited<ReturnType<typeof prepareSources>>,
  search: string,
  stage: string,
  dest: string,
) {
  const { approved, scope } = await prepare()
  for (const tool of approved) await saveTool(search, tool)
  const { examples, ...options } = project
  const training = examples.slice(0, -1)
  const { workflow, plan, stats } = await withClient(search, scope(approved), (c) =>
    infer(c, { ...options, training }, approved),
  )
  const selected = approved.filter((t) => workflow.steps.some((s) => s.tool === t.name))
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
  const scoped = scope(selected)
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
      verification.cases.length === examples.length &&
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
    discarded: approved.length - selected.length,
    roles: team?.roles,
    plan,
    search: { ...stats, training: training.length, heldOut: 1 },
    verification: verification.summary,
  }
  await save(join(stage, 'report.json'), report)

  const config = transportOptions(join(dest, 'tools'), settings(dest, pin))
  await save(join(stage, 'mcp.json'), { mcpServers: { any2mcp: config } })
  return { config, report }
}

export async function generate(
  file: string | string[],
  directory: string,
  target: string,
  policy: Grants,
) {
  const files = Array.isArray(file) ? file : [file]
  if (!files.length || files.length > 16) throw new Error('GENERATE_BATCH_LIMIT')
  const projects = await Promise.all(files.map(readProject))
  if (new Set(projects.map((p) => p.name.toLowerCase())).size !== projects.length)
    throw new Error('GENERATE_DUPLICATE_NAME')
  const batch = projects.length > 1
  const dest = resolve(target)
  const exists = await lstat(dest).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (exists) throw new Error('GENERATE_DESTINATION_EXISTS')
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
  const temp = await mkdtemp(join(dirname(dest), '.any2mcp-generate-'))
  try {
    // Check grants for the whole batch first. Search candidates, verification
    // sessions, published catalogs and client privileges stay per task.
    const prepared = []
    for (const project of projects) prepared.push(await prepareSources(directory, project, policy))
    const stage = join(temp, 'bundle')
    const reports = []
    const servers: Record<string, ReturnType<typeof transportOptions>> = {}
    for (const [i, project] of projects.entries()) {
      const folder = batch ? project.name : ''
      const { config, report } = await compileBundle(
        project,
        prepared[i]!,
        join(temp, 'search-' + i),
        join(stage, folder),
        join(dest, folder),
      )
      servers['any2mcp_' + project.name] = config
      reports.push(report)
    }
    if (batch) {
      await save(join(stage, 'mcp.json'), { mcpServers: servers })
      await save(join(stage, 'report.json'), { version: 1, tasks: reports })
    }
    await publish(stage, dest)
    return batch ? { version: 1, tasks: reports } : reports[0]!
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
