import { lstat, mkdir, realpath, mkdtemp, rm } from 'node:fs/promises'
import { dirname, basename, resolve, join, relative, isAbsolute, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { loadTools, saveTool } from '../capability.js'
import { isWrite, type Policy } from '../catalog.js'
import { transportOptions, withClient, call } from '../client.js'
import { resolveGrants } from '../grants.js'
import { catalogPin, checkPin } from '../team/contract.js'
import { bindProjects } from '../generate/inspect.js'
import { requireReadOnly, type Grants } from '../generate/sources.js'
import { challengeProject } from '../generate/challenge.js'
import { generateProjects } from '../generate/index.js'
import { conversionOf } from '../generate/conversions.js'
import { maxCandidates, parseProject, type Project } from '../generate/project.js'
import { verifySuite } from '../verification/index.js'

type Row = Record<string, string>
export type Lesson = {
  name: string
  examples: Project['examples']
  conversions?: Project['conversions']
  candidates?: string[]
  maxUsesPerTool?: number
  maxSteps?: number
  maxCalls?: number
}
export type Target = { name: string; pin: string }
const contains = (parent: string, child: string) => {
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

export async function openCatalog(directory: string, workspace: string, policy: Grants) {
  const base = { ...policy, pin: undefined }
  requireReadOnly(base)
  const source = await realpath(directory)
  const root = join(await realpath(dirname(resolve(workspace))), basename(resolve(workspace)))
  const existing = await lstat(root).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return undefined
  })
  if ((existing && !existing.isDirectory()) || contains(source, root) || contains(root, source))
    throw new Error('STUDIO_WORKSPACE')
  const grants = await resolveGrants(base)
  const tools = grants.authorize(await loadTools(source))
  const names = new Set(tools.map((t) => t.name.toLowerCase()))
  if (
    !tools.length ||
    tools.length > maxCandidates ||
    tools.some(isWrite) ||
    names.size !== tools.length ||
    names.has('input')
  )
    throw new Error('STUDIO_CATALOG')
  const pin = catalogPin(tools)
  checkPin(policy.pin, pin)
  return { source, root, tools, pin, scope: grants.scope }
}

export async function studioConfig(directory: string, workspace: string, policy: Grants) {
  const { source, root, tools, scope } = await openCatalog(directory, workspace, policy)
  return {
    mcpServers: { any2mcp_studio: transportOptions(source, scope(tools), { studio: root }) },
  }
}

function project(lesson: Lesson) {
  return parseProject({
    version: 1,
    name: lesson.name,
    examples: lesson.examples,
    conversions: lesson.conversions,
    sources: 'granted',
    maxUsesPerTool: lesson.maxUsesPerTool,
    maxSteps: lesson.maxSteps ?? 3,
    maxCalls: lesson.maxCalls ?? 128,
  })
}

export async function openStudio(directory: string, workspace: string, policy: Grants) {
  if (!policy.pin) throw new Error('STUDIO_REQUIRES_PIN')
  const { root, source, tools, pin, scope } = await openCatalog(directory, workspace, policy)
  await mkdir(root, { recursive: true, mode: 0o700 })
  const home = await lstat(root)
  if (!home.isDirectory() || (await realpath(root)) !== root) throw new Error('STUDIO_WORKSPACE')
  const approved = new Map(tools.map((t) => [t.name, t.evidence.fingerprint]))
  const authorized = scope(tools)
  async function recheck() {
    const now = await lstat(root)
    if (
      !now.isDirectory() ||
      now.ino !== home.ino ||
      now.dev !== home.dev ||
      (await realpath(root)) !== root
    )
      throw new Error('STUDIO_WORKSPACE')
    const active = await resolveGrants(authorized)
    checkPin(pin, catalogPin(active.authorize(await loadTools(source))))
  }

  function list(query = '') {
    const term = query.toLowerCase().trim()
    const items = tools.filter((t) =>
      [
        t.name,
        t.contract.provider,
        ...t.contract.inputs.map((f) => f.name),
        ...('outputs' in t.contract ? t.contract.outputs : []).map((f) => f.name),
      ]
        .join(' ')
        .toLowerCase()
        .includes(term),
    )
    return {
      pin,
      approved: tools.length,
      matched: items.length,
      tools: items.map((t) => ({
        name: t.name,
        provider: t.contract.provider,
        ...(t.contract.provider === 'units' ? { conversion: conversionOf(t.contract) } : {}),
        evidence: t.evidence.source,
        fingerprint: t.evidence.fingerprint,
        inputs: t.contract.inputs,
        outputs: 'outputs' in t.contract ? t.contract.outputs : [],
      })),
    }
  }

  async function search<T>(
    lesson: Lesson,
    run: (task: Project, folder: string, grants: Grants) => Promise<T>,
  ) {
    const task = project(lesson)
    if (tools.some((t) => t.name.toLowerCase() === task.name.toLowerCase()))
      throw new Error('GENERATE_DUPLICATE_NAME')
    const chosen = lesson.candidates
      ? tools.filter((t) => lesson.candidates!.includes(t.name))
      : tools
    if (!chosen.length || (lesson.candidates && chosen.length !== lesson.candidates.length))
      throw new Error('STUDIO_SCOPE')
    const grants = { ...scope(chosen), pin: undefined, confirmSamples: true, discover: true }
    // Copy the startup declarations. Neither client input nor subsequent edits
    // to the user catalog can introduce an additional executable or grant.
    const folder = await mkdtemp(join(tmpdir(), 'any2mcp-studio-'))
    try {
      for (const tool of chosen) await saveTool(folder, tool)
      return await run(task, folder, grants)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  async function compare(lesson: Lesson, inputs: Row[]) {
    return search(lesson, (task, folder, grants) =>
      challengeProject(task, folder, { version: 1, inputs }, grants),
    )
  }
  async function learn(lesson: Lesson) {
    return search(lesson, async (task, folder, grants) => {
      const result = await generateProjects([task], folder, join(root, task.name), grants)
      if (!('name' in result)) throw new Error('STUDIO_SCOPE')
      const { name, pin, mode, selected, plan, verification, search } = result
      return {
        name,
        pin,
        mode,
        selected,
        plan,
        verification,
        search,
        ...(result.confirmedConversions
          ? { confirmedConversions: result.confirmedConversions }
          : {}),
        config: name + '/mcp.json',
      }
    })
  }

  // Reconstruct a pinned runtime. Neither mcp.json nor report.json is an
  // instruction source, including when a second client starts a new session.
  async function invoke(
    target: Target,
    input: Row | undefined,
    examples?: Project['examples'],
    recorded = false,
  ) {
    const folder = join(root, target.name)
    const { tasks, grants } = await bindProjects(
      [{ name: target.name, sources: [] }],
      folder,
      {
        ...authorized,
        only: undefined,
        pin: target.pin,
      },
      recorded,
    )
    const { original } = tasks[0]!
    if (original.tools.some((t) => approved.get(t.name) !== t.evidence.fingerprint))
      throw new Error('STUDIO_SCOPE')
    const file = join(folder, target.name + '.json')
    const settings: Policy = {
      ...grants.scope(original.tools),
      pin: target.pin,
      ...(original.team ? { team: file } : { workflow: [file] }),
    }
    return withClient(join(folder, 'tools'), settings, async (c) => {
      const page = await c.listTools()
      if (
        page.nextCursor !== undefined ||
        page.tools.length !== 1 ||
        page.tools[0]!.name !== target.name ||
        page.tools[0]!.annotations?.readOnlyHint !== true
      )
        throw new Error('STUDIO_SCOPE')
      if (examples) {
        const cases = examples.map(({ input, output }, i) => ({
          name: 'case_' + (i + 1),
          tool: target.name,
          input,
          expected: output,
        }))
        return { name: target.name, verification: await verifySuite(c, { version: 1, cases }) }
      }
      return { name: target.name, output: await call(c, target.name, input!) }
    })
  }
  return { list, compare, learn, invoke, recheck, root, source, tools, scope }
}
