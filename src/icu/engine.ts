import { execFile } from 'node:child_process'
import { digest, installed, type Binary } from '../toolpacks/engine.js'
import { recipes, type Recipe } from './catalog.js'

export const versionPattern = /^uconv v\d+(?:\.\d+){1,3} ICU \d+(?:\.\d+){1,3}$/

// The argument vector is built here only. Public listing tokens, manifests and
// supplied text can never add a rule, option, filename or command.
function execute(binary: Binary, args: readonly string[], data: string, deadline: number) {
  const timeout = Math.min(2000, Math.floor(deadline - performance.now()))
  if (timeout < 1) throw new Error('ICU_TIMEOUT')
  return new Promise<string>((resolve, reject) => {
    const failed = () => reject(new Error('ICU_EXECUTION'))
    const child = execFile(
      binary.executable,
      args,
      {
        cwd: '/',
        shell: false,
        encoding: 'buffer',
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: 96 * 1024,
        env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
      },
      (error, out, err) => {
        if (error || err.length) return failed()
        try {
          resolve(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(out))
        } catch {
          failed()
        }
      },
    )
    child.stdin?.on('error', failed)
    child.stdin?.end(data, 'utf8')
  })
}

export function registry(text: string) {
  const ids = text.trim().split(/\s+/u)
  if (
    !ids.length ||
    ids.length > 4096 ||
    ids.some((id) => !/^[-A-Za-z0-9_./]{1,128}$/.test(id)) ||
    new Set(ids).size !== ids.length
  )
    throw new Error('ICU_REGISTRY')
  return { listed: new Set(ids), registryDigest: digest(JSON.stringify(ids.sort())) }
}

export async function snapshot(deadline: number) {
  const binary = await installed('uconv')
  if (!binary) return
  const version = (await execute(binary, ['-V'], '', deadline)).trim().replace(/\s+/g, ' ')
  if (!versionPattern.test(version) || version.length > 80) throw new Error('ICU_VERSION')
  const { listed, registryDigest } = registry(await execute(binary, ['-L'], '', deadline))
  return {
    programDigest: binary.digest,
    version,
    registryDigest,
    count: listed.size,
    supports: (recipe: Recipe) => listed.has(recipe.transform),
    convert: (recipe: Recipe, text: string) => transform(binary, listed, recipe, text, deadline),
  }
}
export type Snapshot = NonNullable<Awaited<ReturnType<typeof snapshot>>>

export function matches(
  snapshot: Snapshot,
  evidence: { version: string; registryDigest: string; programDigest: string },
) {
  return (
    snapshot.version === evidence.version &&
    snapshot.programDigest === evidence.programDigest &&
    snapshot.registryDigest === evidence.registryDigest
  )
}

// Select an exact registered built-in. The registry itself is not executable.
// Reject forged objects even when a caller imports this module directly.
async function transform(
  binary: Binary,
  listed: ReadonlySet<string>,
  recipe: Recipe,
  text: string,
  deadline: number,
) {
  if (!recipes.includes(recipe) || !listed.has(recipe.transform)) throw new Error('ICU_UNLISTED')
  if (
    !text.length ||
    text.length > 4096 ||
    text.includes('\0') ||
    Buffer.from(text).toString() !== text
  )
    throw new Error('ICU_INPUT')
  const out = await execute(
    binary,
    ['-f', 'UTF-8', '-t', 'UTF-8', '--callback', 'stop', '-b', '32768', '-x', recipe.transform],
    text,
    deadline,
  )
  if (out.length > 4096 || out.includes('\0')) throw new Error('ICU_OUTPUT')
  if (/^Any-NFK?[CD]$/.test(recipe.transform) && text.normalize(recipe.transform.slice(4)) !== out)
    throw new Error('ICU_NORMALIZATION')
  return out
}

export async function verify(
  s: Pick<Snapshot, 'supports' | 'convert'>,
  recipe: Recipe,
): Promise<'not-listed' | 'mismatch' | 'verified' | 'holdout-mismatch'> {
  if (!s.supports(recipe)) return 'not-listed'
  for (const [sample, expected] of recipe.checks)
    if ((await s.convert(recipe, sample)) !== expected) return 'mismatch'
  const [sample, expected] = recipe.holdout
  return (await s.convert(recipe, sample)) === expected ? 'verified' : 'holdout-mismatch'
}
