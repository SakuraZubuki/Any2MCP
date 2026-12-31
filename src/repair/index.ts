import { isDeepStrictEqual as same } from 'node:util'
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { capability, learned, loadTools, saveTool, type Capability } from '../capability.js'
import { authorizedTools, type Policy } from '../catalog.js'
import { publish } from '../publish.js'
import { runSearch } from '../search/index.js'
import { runTable } from '../table/index.js'
import {
  proveLayout,
  RepairFailure,
  requestSchema,
  validateExamples,
  type Web,
  type Values,
} from './evidence.js'
import { observe } from './observe.js'

async function destination(current: string, out: string) {
  if (!(await lstat(resolve(current))).isDirectory()) throw new RepairFailure('INVALID_SOURCE')
  const root = await realpath(current)
  const parent = await realpath(dirname(resolve(out)))
  const target = join(parent, basename(resolve(out)))
  const path = relative(root, target)
  if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep))
    throw new RepairFailure('OUTPUT_OVERLAPS_SOURCE')
  if (
    await lstat(target).catch((e) => {
      if (e.code === 'ENOENT') return undefined
      throw new RepairFailure('OUTPUT_UNAVAILABLE')
    })
  )
    throw new RepairFailure('OUTPUT_EXISTS')
  return { root, parent, target }
}

async function candidateDirectory(
  location: Awaited<ReturnType<typeof destination>>,
  initial: Capability[],
  candidate: Capability[],
) {
  const { parent, root, target } = location
  const stage = await mkdtemp(join(parent, '.any2mcp-repair-'))
  let published = false
  try {
    for (const tool of candidate) await saveTool(stage, tool)
    if (!same(await loadTools(stage), candidate)) throw new RepairFailure('STAGING_FAILED')
    if (!same(await loadTools(root), initial)) throw new RepairFailure('STALE_SOURCE')
    await publish(stage, target)
    published = true
  } finally {
    if (!published) await rm(stage, { recursive: true, force: true }).catch(() => {})
  }
}

function prepare(tools: Capability[], request: unknown, policy: Policy) {
  const parsed = requestSchema.safeParse(request)
  if (!parsed.success) throw new RepairFailure('INVALID_REQUEST')
  if (
    !policy.only?.length ||
    !policy.allowOrigin.length ||
    policy.allowWrite.length ||
    policy.workflow?.length ||
    policy.readback?.length ||
    policy.team ||
    policy.pin
  )
    throw new RepairFailure('AUTHORIZATION')
  let allowed: Capability[]
  try {
    allowed = authorizedTools(tools, policy)
  } catch {
    throw new RepairFailure('AUTHORIZATION')
  }
  return parsed.data.tools.map(({ name, url, examples }) => {
    const tool = allowed.find((t) => t.name === name)
    if (!tool || !policy.only!.includes(name)) throw new RepairFailure('AUTHORIZATION')
    const contract = tool.contract
    if (
      (contract.provider !== 'table' && contract.provider !== 'search') ||
      'cards' in contract ||
      'projection' in contract
    )
      throw new RepairFailure('UNSUPPORTED_TOOL')
    if (url !== tool.origin + tool.path && !(tool.path === '/' && url === tool.origin))
      throw new RepairFailure('TARGET_CHANGED')
    const rows = validateExamples(contract, examples)
    return { tool, contract, examples, rows }
  })
}

type Job = ReturnType<typeof prepare>[number]
async function replay(tool: Capability, c: Web, input: Values) {
  return c.provider === 'table'
    ? runTable(tool.origin, tool.path, c, input)
    : runSearch(tool.origin, tool.path, c, input)
}

async function inspect({ tool, contract, examples, rows }: Job) {
  let diagnosis = 'UNCHANGED'
  const first = examples[0]!
  // Reproduce an actual UI failure. An incorrect value from a working reader
  // must not be treated as permission to reinterpret its fields.
  try {
    if (!same(await replay(tool, contract, first.input), first.output))
      throw new RepairFailure('VALUE_MISMATCH')
  } catch (error) {
    if (error instanceof RepairFailure) throw error
    const code = error instanceof Error ? error.message : ''
    if (code === 'SEARCH_ACTION') throw new RepairFailure('TARGET_CHANGED')
    if (code === 'TABLE_DUPLICATE_KEY') throw new RepairFailure('AMBIGUOUS')
    if (!['TABLE_DRIFT', 'SEARCH_FORM', 'SEARCH_FORM_DRIFT', 'SEARCH_RESULT_DRIFT'].includes(code))
      throw new RepairFailure('DRIFT_UNVERIFIED')
    diagnosis = code
  }
  const unchanged = diagnosis === 'UNCHANGED'
  const proposed = unchanged
    ? contract
    : await observe(tool.origin, tool.path, contract, first.input)
  if (!unchanged && same(proposed, contract)) throw new RepairFailure('DRIFT_UNVERIFIED')
  const changes = proveLayout(contract, proposed, examples, rows)
  // Replay the actual provider from fresh, script-disabled contexts. The last
  // case has not participated in the layout proposal or column disambiguation.
  for (const { input, output } of examples.slice(unchanged ? 1 : 0)) {
    const actual = await replay(tool, proposed, input).catch(() => {
      throw new RepairFailure('REPLAY_FAILED')
    })
    if (!same(actual, output)) throw new RepairFailure('VALUE_MISMATCH')
  }
  const fresh = learned({ ...tool, contract: proposed })
  const candidate = unchanged
    ? tool
    : capability.parse({
        ...fresh,
        evidence: { ...fresh.evidence, limitations: tool.evidence.limitations },
      })
  return {
    candidate,
    report: {
      name: tool.name,
      provider: contract.provider,
      diagnosis,
      changes,
      training: examples.length - 1,
      heldOut: 1,
      verified: examples.length,
    },
  }
}

// No files are written until every requested tool has passed. The result is
// a new full catalog, with no grants, suitable for separate diff and review.
export async function repairTools(current: string, request: unknown, out: string, policy: Policy) {
  try {
    const location = await destination(current, out)
    const initial = await loadTools(location.root)
    const jobs = prepare(initial, request, policy)
    const next = new Map<string, Capability>()
    const tools = []
    for (const job of jobs) {
      const { candidate, report } = await inspect(job)
      if (candidate.evidence.fingerprint !== job.tool.evidence.fingerprint)
        next.set(candidate.name, candidate)
      tools.push(report)
    }
    if (!next.size) throw new RepairFailure('NOT_NEEDED')
    await candidateDirectory(
      location,
      initial,
      initial.map((tool) => next.get(tool.name) ?? tool),
    )
    return {
      authorization: 'none' as const,
      summary: {
        checked: tools.length,
        repaired: next.size,
        preserved: initial.length - next.size,
      },
      tools,
    }
  } catch (error) {
    if (error instanceof RepairFailure) throw error
    throw new RepairFailure('UNVERIFIED')
  }
}
