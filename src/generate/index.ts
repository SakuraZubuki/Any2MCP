import { mkdir, mkdtemp, rm, lstat } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { saveTool } from '../capability.js'
import { withClient, type transportOptions } from '../client.js'
import { deploy, save } from './deploy.js'
import { publish } from '../publish.js'
import { infer } from './infer.js'
import { readProject, type Project } from './project.js'
import { prepareSources, type Grants } from './sources.js'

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
  return deploy(project, workflow, selected, scope(selected), stage, dest, {
    plan,
    pool: approved.map((t) => t.name),
    discarded: approved.length - selected.length,
    search: { ...stats, training: training.length, heldOut: 1 },
  })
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
