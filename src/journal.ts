import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ExecutionFailure } from './browser.js'
import type { Capability } from './capability.js'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export const requestField = { name: 'requestId', min: 16, max: 128 }
const unavailable = () =>
  new ExecutionFailure(
    'JOURNAL_UNAVAILABLE: check the local journal and inspect the target before retrying.',
  )
const unresolved = () =>
  new ExecutionFailure(
    'OUTCOME_UNKNOWN: a request was reserved. Inspect the target before any retry.',
  )
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
function slot(root: string, key: string) {
  if (
    !root.trim() ||
    typeof key !== 'string' ||
    key.length < requestField.min ||
    key.length > requestField.max ||
    key.trim() !== key ||
    /[\x00-\x1f\x7f]/.test(key)
  )
    throw new ExecutionFailure(
      'INVALID_REQUEST_ID: use a unique 16-128 character requestId without surrounding spaces or controls.',
    )
  return join(root, 'request-' + digest(key))
}
async function directory(path: string) {
  const info = await lstat(path).catch((e) => {
    if (absent(e)) return undefined
    throw unavailable()
  })
  if (!info) return false
  if (!info.isDirectory()) throw unavailable()
  return true
}
async function mark(dir: string, kind: string, binding: string) {
  await writeFile(join(dir, kind), binding, { mode: 0o600, flag: 'wx', flush: true })
}
async function readMark(dir: string, kind: string) {
  const path = join(dir, kind)
  const info = await lstat(path).catch((e) => {
    if (absent(e)) return undefined
    throw unavailable()
  })
  if (!info) return undefined
  if (!info.isFile() || info.size !== 64) throw unresolved()
  const value = await readFile(path, 'utf8').catch(() => {
    throw unavailable()
  })
  if (!/^[a-f0-9]{64}$/.test(value)) throw unresolved()
  return value
}
async function state(dir: string, binding?: string) {
  const initial = await readMark(dir, 'attempt')
  if (!initial) return 'unresolved'
  if (binding !== undefined && initial !== binding)
    throw new ExecutionFailure(
      'REQUEST_CONFLICT: this requestId is bound to different arguments or a different tool revision.',
    )
  const completed = await readMark(dir, 'confirmed')
  const stopped = await readMark(dir, 'stopped')
  if (completed === initial && !stopped) return 'confirmed'
  if (stopped === initial && !completed) return 'stopped'
  return 'unresolved'
}
export async function receipt(root: string, key: string) {
  const dir = slot(root, key)
  if (!(await directory(root)) || !(await directory(dir))) return { status: 'absent' }
  return { status: await state(dir) }
}

// The exclusive directory survives client restarts. Never expire or re-execute an
// ambiguous slot, even if the owner crashed while creating the first marker.
export async function journalWrite(
  root: string,
  tool: Capability,
  input: Record<string, string>,
  write: (args: Record<string, string>) => Promise<{ confirmed: string }>,
) {
  const c = tool.contract
  if (c.provider !== 'form' && c.provider !== 'flow' && c.provider !== 'journey')
    throw unavailable()
  const { requestId, ...args } = input
  const dir = slot(root, requestId!)
  const expected = args[c.provider === 'flow' ? c.result.match : c.match]
  const binding = digest(
    JSON.stringify([
      1,
      tool.evidence.fingerprint,
      requestId,
      Object.keys(args)
        .sort()
        .map((k) => [k, args[k]]),
    ]),
  )
  await mkdir(root, { recursive: true, mode: 0o700 }).catch(() => {
    throw unavailable()
  })
  if (!(await directory(root))) throw unavailable()
  const created = await mkdir(dir, { mode: 0o700 }).then(
    () => true,
    (e) => {
      if (e.code === 'EEXIST') return false
      throw unavailable()
    },
  )
  if (!created) {
    if (!(await directory(dir))) throw unavailable()
    const status = await state(dir, binding)
    if (status === 'confirmed' && typeof expected === 'string')
      return { confirmed: expected, delivery: 'prior_confirmation' }
    if (status === 'stopped')
      throw new ExecutionFailure(
        'REQUEST_STOPPED: a prior attempt stopped before submission. Review before using a new requestId.',
      )
    throw unresolved()
  }
  await mark(dir, 'attempt', binding).catch(() => {
    throw unavailable()
  })
  try {
    const result = await write(args)
    if (result.confirmed !== expected) throw unresolved()
    await mark(dir, 'confirmed', binding)
    return { ...result, delivery: 'submitted' }
  } catch (e) {
    if (e instanceof ExecutionFailure && /^(PRECONDITION_FAILED|BUSY):/.test(e.message)) {
      await mark(dir, 'stopped', binding).catch(() => {
        throw unresolved()
      })
      throw e
    }
    throw unresolved()
  }
}
