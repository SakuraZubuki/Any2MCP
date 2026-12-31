import { readLesson } from './lesson.js'
import { agreementPlan } from './agreement.js'
import { mkdir, mkdtemp, rm, lstat } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { saveTool } from '../capability.js'
import { withClient } from '../client.js'
import { deploy } from './deploy.js'
import { writeBatch, type Servers } from './batch.js'
import type { Capability } from '../capability.js'
import { publish } from '../publish.js'
import { infer, type CheckSignals } from './infer.js'
import { readProject, type Project } from './project.js'
import { prepareSources, type Grants } from './sources.js'

export async function inferBundle(
  project: Project,
  prepare: Awaited<ReturnType<typeof prepareSources>>,
  search: string,
  check?: CheckSignals,
) {
  const { approved, scope } = await prepare()
  for (const tool of approved) await saveTool(search, tool)
  const { examples, ...options } = project
  const training = examples.slice(0, -1)
  const { workflow, plan, stats } = await withClient(search, scope(approved), (c) =>
    infer(c, { ...options, training }, approved, check),
  )
  const selected = approved.filter((t) => workflow.steps.some((s) => s.tool === t.name))
  return {
    workflow,
    selected,
    scoped: scope(selected),
    evidence: {
      plan,
      pool: approved.map((t) => t.name),
      discarded: approved.length - selected.length,
      search: { ...stats, training: training.length, heldOut: 1 },
    },
  }
}

export async function learn(file: string, directory: string, target: string, policy: Grants) {
  const { projects, agreeAs } = await readLesson(file)
  return generateProjects(projects, directory, target, { ...policy, lesson: true, agreeAs })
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
  return generateProjects(projects, directory, target, policy)
}

export async function generateProjects(
  projects: Project[],
  directory: string,
  target: string,
  policy: Grants,
) {
  if (!projects.length || projects.length > 16) throw new Error('GENERATE_BATCH_LIMIT')
  if (new Set(projects.map((p) => p.name.toLowerCase())).size !== projects.length)
    throw new Error('GENERATE_DUPLICATE_NAME')
  const plan = agreementPlan(policy.agreeAs, projects)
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
    const shared = new Map<string, Capability>()
    const prepared = []
    for (const project of projects)
      prepared.push(await prepareSources(directory, project, policy, shared))
    const stage = join(temp, 'bundle')
    const reports = []
    const servers: Servers = {}
    for (const [i, project] of projects.entries()) {
      const folder = batch ? project.name : ''
      const { workflow, selected, scoped, evidence } = await inferBundle(
        project,
        prepared[i]!,
        join(temp, 'search-' + i),
      )
      const { config, report } = await deploy(
        project,
        workflow,
        selected,
        scoped,
        join(stage, folder),
        join(dest, folder),
        evidence,
      )
      servers['any2mcp_' + project.name] = config
      reports.push(report)
    }
    const result = batch
      ? await writeBatch(stage, dest, policy, servers, reports, {}, false, plan)
      : reports[0]!
    await publish(stage, dest)
    return result
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
