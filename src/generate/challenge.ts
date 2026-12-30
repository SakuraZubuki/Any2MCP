import { link, lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { saveTool } from '../capability.js'
import { withClient } from '../client.js'
import { compareShortest } from './infer.js'
import { parseProject, readProject, row, type Project } from './project.js'
import { prepareSources, requireReadOnly, type Grants } from './sources.js'

const probesSchema = z.strictObject({ version: z.literal(1), inputs: z.array(row).min(1).max(16) })
const answerSchema = z.strictObject({
  version: z.literal(1),
  probe: z.int().min(1).max(16),
  input: row,
  output: row,
})
type Answer = z.infer<typeof answerSchema>
type Options = { answer?: string; out?: string }
type Score = {
  probe: number
  status: 'split' | 'same' | 'unavailable'
  fields: string[]
  partitions: number[]
  worstRemaining: number
  separatedPairs: number
}
type Report = {
  candidates: number
  stats: Awaited<ReturnType<typeof compareShortest>>['stats']
  unitQuestions?: Awaited<ReturnType<typeof compareShortest>>['unitQuestions']
  probes: Score[]
  recommended: Score | null
  refinement?: { probe: number; remaining: number; training: number; heldOut: 1 }
}

function validate(project: Project, probes: unknown) {
  const parsed = probesSchema.safeParse(probes)
  if (!parsed.success) throw new Error('CHALLENGE_INVALID_PROBES')
  const keys = Object.keys(project.examples[0]!.input).sort()
  // Check the held-out *input* only for overlap. It never enters the search,
  // the cache, the set of probes or the ranking calculation.
  const seen = project.examples.map((e) => e.input)
  for (const input of parsed.data.inputs) {
    if (!same(keys, Object.keys(input).sort())) throw new Error('CHALLENGE_FIELDS')
    if (seen.some((existing) => same(existing, input))) throw new Error('CHALLENGE_DUPLICATE_INPUT')
    seen.push(input)
  }
  return parsed.data.inputs
}

function score(probe: number, rows: Answer['output'][] | null, candidates: number): Score {
  if (!rows)
    return {
      probe,
      status: 'unavailable',
      fields: [],
      partitions: [],
      worstRemaining: candidates,
      separatedPairs: 0,
    }
  const keys = Object.keys(rows[0]!).sort()
  const fields = keys.filter((k) => rows.some((r) => r[k] !== rows[0]![k]))
  const groups = new Map<string, number>()
  for (const result of rows) {
    const key = JSON.stringify(keys.map((k) => result[k]))
    groups.set(key, (groups.get(key) ?? 0) + 1)
  }
  const partitions = [...groups.values()].sort((a, b) => b - a)
  // Every pair either lies in the same class or can be distinguished here.
  const separatedPairs = (candidates ** 2 - partitions.reduce((sum, n) => sum + n * n, 0)) / 2
  return {
    probe,
    status: fields.length ? 'split' : 'same',
    fields,
    partitions,
    worstRemaining: partitions[0]!,
    separatedPairs,
  }
}

async function analyze(
  project: Project,
  directory: string,
  inputs: Answer['input'][],
  policy: Grants,
  answer?: Answer,
): Promise<Report> {
  const prepare = await prepareSources(directory, project, policy)
  const { approved, scope } = await prepare()
  const workspace = await mkdtemp(join(tmpdir(), 'any2mcp-challenge-'))
  try {
    for (const tool of approved) await saveTool(workspace, tool)
    const { examples, ...settings } = project
    const training = examples.slice(0, -1)
    const { candidates, stats, predictions, unitQuestions } = await withClient(
      workspace,
      scope(approved),
      (client) => compareShortest(client, { ...settings, training }, approved, inputs),
    )
    const probes = predictions.map((rows, i) => score(i + 1, rows, candidates))
    const recommended =
      probes
        .filter((s) => s.status === 'split')
        .sort(
          (a, b) =>
            a.worstRemaining - b.worstRemaining ||
            b.separatedPairs - a.separatedPairs ||
            a.probe - b.probe,
        )[0] ?? null
    const report: Report = {
      candidates,
      stats,
      probes,
      recommended,
      ...(unitQuestions.length ? { unitQuestions } : {}),
    }
    if (answer) {
      const rows = predictions[answer.probe - 1]
      if (!rows || probes[answer.probe - 1]?.status !== 'split')
        throw new Error('CHALLENGE_NOT_SEPARATING')
      const remaining = rows.filter((result) => same(result, answer.output)).length
      if (!remaining) throw new Error('CHALLENGE_ANSWER_CONFLICT')
      report.refinement = {
        probe: answer.probe,
        remaining,
        training: training.length + 1,
        heldOut: 1,
      }
    }
    return report
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}

// Input is an already parsed project. No file paths for answers or destinations
// are accepted here, including when invoked by the in-memory studio.
export async function challengeProject(
  project: Project,
  directory: string,
  probes: unknown,
  policy: Grants,
): Promise<Report> {
  requireReadOnly(policy)
  // Recheck limits and take a snapshot before awaiting a grant or listing.
  const checked = parseProject({
    ...project,
    sources:
      Array.isArray(project.sources) && !project.sources.length ? 'granted' : project.sources,
  })
  return analyze(checked, directory, validate(checked, probes), policy)
}

async function readDocument(file: string) {
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error()
    const data = await readFile(file)
    if (data.length > 2 * 1024 * 1024) throw new Error()
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data), (key, value) => {
      if (key === '__proto__') throw new Error()
      return value
    }) as unknown
  } catch {
    throw new Error('CHALLENGE_INVALID_FILE')
  }
}

async function destination(out: string, directory: string) {
  const parent = await realpath(dirname(resolve(out)))
  const catalog = await realpath(directory).catch(() => resolve(directory))
  if (parent === catalog || parent.startsWith(catalog + sep))
    throw new Error('CHALLENGE_CATALOG_DESTINATION')
  if (
    await lstat(out).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
  )
    throw new Error('CHALLENGE_DESTINATION_EXISTS')
}

// Link a complete private file into place exclusively. A collision, including
// one racing the analysis, cannot replace another file or expose partial JSON.
async function saveCopy(file: string, data: string) {
  const temp = await mkdtemp(join(dirname(resolve(file)), '.any2mcp-challenge-'))
  try {
    const stage = join(temp, 'project.json')
    await writeFile(stage, data, { flag: 'wx', mode: 0o600 })
    await link(stage, file)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export async function challenge(
  file: string,
  directory: string,
  probesFile: string,
  policy: Grants,
  options: Options = {},
): Promise<Report> {
  requireReadOnly(policy)
  const project = await readProject(file)
  const inputs = validate(project, await readDocument(probesFile))
  if (options.answer === undefined && options.out === undefined)
    return analyze(project, directory, inputs, policy)
  if (!options.answer || !options.out) throw new Error('CHALLENGE_ANSWER_AND_OUT_REQUIRED')
  const parsed = answerSchema.safeParse(await readDocument(options.answer))
  if (!parsed.success) throw new Error('CHALLENGE_INVALID_ANSWER')
  const answer = parsed.data
  if (!same(inputs[answer.probe - 1], answer.input)) throw new Error('CHALLENGE_ANSWER_INPUT')
  if (project.examples.length >= 12) throw new Error('CHALLENGE_EXAMPLE_LIMIT')
  const examples = [...project.examples]
  examples.splice(-1, 0, { input: answer.input, output: answer.output })
  // Restore the on-disk "granted" tag after the project parser normalized it.
  const next = {
    ...project,
    sources: project.sources.length ? project.sources : 'granted',
    examples,
  }
  parseProject(next)
  const data = JSON.stringify(next) + '\n'
  if (Buffer.byteLength(data) > 2 * 1024 * 1024) throw new Error('CHALLENGE_PROJECT_SIZE')
  await destination(options.out, directory)
  const report = await analyze(project, directory, inputs, policy, answer)
  await saveCopy(options.out, data)
  return report
}
