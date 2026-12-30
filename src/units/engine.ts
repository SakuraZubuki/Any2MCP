import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { z } from 'zod'
import { recipes, type Recipe } from './catalog.js'

const binary = '/usr/bin/units'
const dataFile = '/usr/share/misc/units.lib'
const help = 'usage: units [-ehqtUVv] [-f unitsfile] [-o format] [from to]'
const flags = ['-q', '-t', '-o', '%.16g', '-f', '/dev/fd/3']
const digest = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
export const decimal = z
  .string()
  .max(16)
  .regex(/^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,6})?$/)
  .refine((s) => Number(s) > 0)
export const recipeDigest = (recipe: Recipe) => digest(JSON.stringify([recipe, flags, help, 12]))

// Only ordinary system files at the two fixed, canonical paths are eligible.
async function read(file: string, max: number) {
  if ((await realpath(file)) !== file) throw new Error('UNITS_INSTALLATION')
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (
      !info.isFile() ||
      info.uid !== 0 ||
      (info.mode & 0o022) !== 0 ||
      info.size < 1 ||
      info.size > max ||
      (file === binary && !(info.mode & 0o111))
    )
      throw new Error('UNITS_INSTALLATION')
    const bytes = Buffer.alloc(info.size + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== info.size) throw new Error('UNITS_INSTALLATION')
    return bytes.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

type Mode = '-h' | '-v' | '-U' | { library: Buffer; request: string }
async function execute(mode: Mode, deadline: number) {
  const timeout = Math.min(1500, Math.floor(deadline - performance.now()))
  if (timeout < 1) throw new Error('UNITS_TIMEOUT')
  return new Promise<{ out: string; err: string }>((resolve, reject) => {
    // Only fixed flags appear in argv. A separate anonymous descriptor holds
    // the exact library snapshot that was fingerprinted, even during updates.
    const child = spawn(binary, typeof mode === 'string' ? [mode] : flags, {
      shell: false,
      cwd: '/',
      env: { HOME: '/var/empty', PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      timeout,
      killSignal: 'SIGKILL',
    })
    let out = '',
      err = '',
      failed = false
    const fail = () => {
      failed = true
      if (child.pid && !child.killed && child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL')
      reject(new Error('UNITS_EXECUTION'))
    }
    child.once('error', fail)
    child.once('close', (code) => {
      if (failed || code !== (mode === '-h' ? 3 : 0)) return reject(new Error('UNITS_EXECUTION'))
      resolve({ out, err })
    })
    child.stdout.on('data', (part: Buffer) => {
      out += part.toString('latin1')
      if (out.length > 1024) fail()
    })
    child.stderr.on('data', (part: Buffer) => {
      err += part.toString('latin1')
      if (err.length > 1024) fail()
    })
    for (const stream of child.stdio) stream?.on('error', fail)
    const fd = child.stdio[3]
    if (!(fd instanceof Writable)) return fail()
    if (typeof mode === 'string') {
      fd.end()
      child.stdin.end()
    } else {
      fd.end(mode.library)
      child.stdin.end(mode.request, 'ascii')
    }
  })
}

export function registry(bytes: Buffer) {
  if (!bytes.length || bytes.length > 256 * 1024) throw new Error('UNITS_REGISTRY')
  const names = new Set<string>(),
    prefixes = new Set<string>()
  for (const row of bytes.toString('latin1').split('\n')) {
    if (!row.trim() || /^[#/]/.test(row)) continue
    const matched = /^([a-zA-Z%][a-zA-Z0-9_%-]{0,79})[ \t]+[!-~][\t -~]{0,511}$/.exec(row)
    if (!matched) throw new Error('UNITS_REGISTRY')
    const key = matched[1]!
    const table = key.endsWith('-') ? prefixes : names
    if (table.has(key)) throw new Error('UNITS_REGISTRY')
    table.add(key)
  }
  if (!names.size || names.size > 4096 || prefixes.size > 256) throw new Error('UNITS_REGISTRY')
  // Check only literal unit names and the prefix forms used by the reviewed catalog.
  // The host never parses definitions as commands, arguments or executable rules.
  const contains = (term: string) =>
    term.split(/[/-]/).every((atom) => {
      const base = atom.replace(/2$/, '')
      if (names.has(base)) return true
      return ['c', 'k', 'milli', 'kilo', 'kibi', 'mebi'].some(
        (prefix) =>
          base.startsWith(prefix) &&
          prefixes.has(prefix + '-') &&
          names.has(base.slice(prefix.length)),
      )
    })
  return {
    count: names.size,
    prefixes: prefixes.size,
    registryDigest: digest(bytes),
    supports: (r: Recipe) => recipes.includes(r) && contains(r.from) && contains(r.to),
  }
}

export async function snapshot(deadline: number) {
  if (process.platform !== 'darwin') return
  try {
    const programDigest = digest(await read(binary, 4 * 1024 * 1024))
    const library = await read(dataFile, 256 * 1024)
    const info = registry(library)
    const usage = await execute('-h', deadline)
    const version = await execute('-v', deadline)
    const location = await execute('-U', deadline)
    if (
      usage.out ||
      usage.err !== help + '\n' ||
      version.err !== 'Darwin units\n' ||
      version.out !== dataFile + '\n' ||
      location.out !== dataFile + '\n' ||
      location.err
    )
      throw new Error('UNITS_INTERFACE')
    return {
      ...info,
      version: 'Darwin units' as const,
      programDigest,
      async convert(recipe: Recipe, value: string) {
        if (!info.supports(recipe)) throw new Error('UNITS_UNLISTED')
        if (!decimal.safeParse(value).success) throw new Error('UNITS_INPUT')
        const result = await execute(
          { library, request: value + ' ' + recipe.from + '\n' + recipe.to + '\n' },
          deadline,
        )
        if (result.err) throw new Error('UNITS_EXECUTION')
        return result.out
      },
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
}
export type Snapshot = NonNullable<Awaited<ReturnType<typeof snapshot>>>
type Identity = Pick<Snapshot, 'programDigest' | 'registryDigest' | 'version'>
export const matches = (a: Identity, b: Identity) =>
  a.version === b.version &&
  a.programDigest === b.programDigest &&
  a.registryDigest === b.registryDigest

export function checkedValue(raw: string, recipe: Recipe, value: string) {
  if (!recipes.includes(recipe) || !decimal.safeParse(value).success) throw new Error('UNITS_INPUT')
  if (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,20})?(?:e[+-]\d{2})?\n$/.test(raw))
    throw new Error('UNITS_OUTPUT')
  const actual = Number(raw)
  const reference = Number(value) * recipe.factor
  if (!Number.isFinite(actual) || actual <= 0 || Math.abs(actual - reference) > reference * 1e-12)
    throw new Error('UNITS_MISMATCH')
  // Report 12 significant digits of the observed result without exponent notation.
  const [mantissa, exponent] = actual.toExponential(11).split('e')
  const digits = mantissa!.replace('.', '').replace(/0+$/, '')
  const point = Number(exponent) + 1
  if (point <= 0) return '0.' + '0'.repeat(-point) + digits
  if (point >= digits.length) return digits.padEnd(point, '0')
  return digits.slice(0, point) + '.' + digits.slice(point)
}

export const holdout = '0.125'
export async function verify(s: Pick<Snapshot, 'supports' | 'convert'>, r: Recipe) {
  if (!s.supports(r)) return 'not-listed' as const
  for (const value of ['1', '2.5', holdout]) {
    const raw = await s.convert(r, value)
    try {
      checkedValue(raw, r, value)
    } catch {
      return value === holdout ? ('holdout-mismatch' as const) : ('mismatch' as const)
    }
  }
  return 'verified' as const
}
