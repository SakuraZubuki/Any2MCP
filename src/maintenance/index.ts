import { publish } from '../publish.js'
import { lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { loadTools, saveTool } from '../capability.js'
import { reviewCatalogs, summarize } from './compare.js'

const metadata = '.any2mcp-release'
const receipt = metadata + '/receipt.json'
const rollback = metadata + '/previous'

// Reject extra JSON configuration, non-files and invalid manifests at the
// capability boundary. In particular, never return parser errors containing input.
async function snapshot(directory: string, role: string) {
  try {
    const location = resolve(directory)
    const first = await lstat(location)
    if (!first.isDirectory()) throw new Error()
    const root = await realpath(location)
    const tools = await loadTools(root)
    const last = await lstat(location)
    if (first.dev !== last.dev || first.ino !== last.ino) throw new Error()
    tools.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    return { root, tools }
  } catch {
    throw new Error('INVALID_' + role + '_SNAPSHOT: expected a directory of valid tool manifests.')
  }
}

async function inspect(current: string, candidate: string) {
  const [old, fresh] = await Promise.all([
    snapshot(current, 'CURRENT'),
    snapshot(candidate, 'CANDIDATE'),
  ])
  return { old, fresh, report: reviewCatalogs(old.tools, fresh.tools) }
}

export async function compareTools(current: string, candidate: string) {
  return (await inspect(current, candidate)).report
}

function contains(root: string, child: string) {
  const path = relative(root, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}
async function prepareDestination(out: string, roots: string[]) {
  const parent = await realpath(dirname(resolve(out))).catch(() => {
    throw new Error('OUTPUT_PARENT_UNAVAILABLE')
  })
  const target = join(parent, basename(resolve(out)))
  if (roots.some((root) => contains(root, target))) throw new Error('OUTPUT_OVERLAPS_SOURCE')
  const existing = await lstat(target).catch((e) => {
    if (e.code === 'ENOENT') return undefined
    throw new Error('OUTPUT_UNAVAILABLE')
  })
  if (existing) throw new Error('OUTPUT_EXISTS: choose a new directory.')
  return { target, parent }
}

export async function promoteTools(
  current: string,
  candidate: string,
  review: string,
  out: string,
) {
  if (typeof review !== 'string' || !/^[a-f0-9]{64}$/.test(review))
    throw new Error('INVALID_REVIEW')
  const { old, fresh, report } = await inspect(current, candidate)
  if (report.review !== review) throw new Error('STALE_REVIEW: compare both catalogs again.')
  const { target, parent } = await prepareDestination(out, [old.root, fresh.root])
  const stage = await mkdtemp(join(parent, '.any2mcp-stage-')).catch(() => {
    throw new Error('STAGING_FAILED')
  })
  let published = false
  try {
    // All writes use only the in-memory declarations bound by the review.
    // No raw source files, user configuration, symlinks or grants are copied.
    const previous = join(stage, rollback)
    for (const tool of old.tools) await saveTool(previous, tool)
    for (const tool of fresh.tools) await saveTool(stage, tool)
    const record = {
      format: 1,
      review,
      createdAt: new Date().toISOString(),
      current: report.current,
      candidate: report.candidate,
      summary: report.summary,
      rollbackDirectory: rollback,
      authorization: 'none',
    }
    await writeFile(join(stage, receipt), JSON.stringify(record, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    })
    const restored = await snapshot(previous, 'ROLLBACK')
    const staged = await snapshot(stage, 'STAGED')
    if (
      summarize(staged.tools).digest !== report.candidate.digest ||
      summarize(restored.tools).digest !== report.current.digest
    )
      throw new Error('STAGING_FAILED')
    // Recheck both inputs after materialization. Even if a source changes later,
    // no unreviewed bytes can enter the release because we never copy from it.
    const last = await inspect(current, candidate)
    if (
      last.report.review !== review ||
      last.old.root !== old.root ||
      last.fresh.root !== fresh.root
    )
      throw new Error('STALE_REVIEW')
    await publish(stage, target)
    published = true
    return { ...record, receipt }
  } catch (e) {
    if (e instanceof Error && e.message === 'STALE_REVIEW') throw e
    throw new Error('PROMOTION_FAILED: check both inputs and choose a new output directory.')
  } finally {
    if (!published) await rm(stage, { recursive: true, force: true }).catch(() => {})
  }
}
