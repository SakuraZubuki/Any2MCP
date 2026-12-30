import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { z } from 'zod'
import { digest } from '../toolpacks/engine.js'
import { identifier } from '../primitives.js'

// A trusted owner profile is separate from generated tools. There is no shell,
// positional argument, free-form switch or entry path in an MCP input.
const sha = z.string().regex(/^[a-f0-9]{64}$/)
const program = z.string().regex(/^[a-zA-Z][a-zA-Z0-9._-]{0,62}$/)
const flag = z
  .string()
  .regex(/^--[a-z][a-z0-9-]{0,48}$/)
  .refine(
    (s) =>
      ['--no-config', '--no-editorconfig', '--compact-output', '--ascii-output'].includes(s) ||
      !/(^|-)(?:config|editorconfig|install|update|plugin|script|hook|eval|exec|command|shell|run|args|env|file|path|dir|write|output|save|load|include|require|import|url|host|download|upload|debug|init|help|version|cache|watch|log|user|token|auth|password|secret|proxy|port|listen|connect)(-|$)/.test(
        s.slice(2),
      ),
  )
const choice = z.union([z.boolean(), z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/)])
const dimension = z.strictObject({
  flag,
  values: z
    .array(choice)
    .min(1)
    .max(8)
    .refine((v) => new Set(v).size === v.length),
})
export const profile = z
  .strictObject({
    version: z.literal(1),
    program,
    executable: z
      .string()
      .min(1)
      .max(1024)
      .regex(/^[^\x00-\x1f]+$/),
    options: z.array(dimension).min(1).max(10),
  })
  .refine(
    (p) =>
      basename(p.executable) === p.program &&
      new Set(p.options.map((o) => o.flag)).size === p.options.length &&
      p.options.reduce((acc, v) => acc * v.values.length, 1) <= 32,
  )
const text = (min: 0 | 1) =>
  z.tuple([z.strictObject({ name: z.literal('text'), min: z.literal(min), max: z.literal(4096) })])
export const filterContract = z
  .strictObject({
    provider: z.literal('filter'),
    program,
    operation: identifier,
    profileDigest: sha,
    programDigest: sha,
    helpDigest: sha,
    usageLine: z.int().positive().max(4096),
    selected: z
      .array(z.strictObject({ flag, value: choice, line: z.int().positive().max(4096) }))
      .min(1)
      .max(10),
    candidates: z.int().positive().max(32),
    training: z.int().min(1).max(7),
    heldOut: z.literal(1),
    inputs: text(1),
    outputs: text(0),
  })
  .refine((c) => new Set(c.selected.map((s) => s.flag)).size === c.selected.length)
export type FilterContract = z.infer<typeof filterContract>
export type Profile = z.infer<typeof profile>
export type Binding = {
  profile: Profile
  profileDigest: string
  executable: string
  programDigest: string
}
export async function identity(executable: string) {
  const info = await stat(executable)
  if (!info.isFile() || info.size > 64 * 1024 * 1024 || !info.size) throw new Error('FILTER_BINARY')
  return digest(await readFile(executable))
}
export async function loadProfile(file: string): Promise<Binding> {
  try {
    const actual = await realpath(file)
    const info = await stat(actual)
    if (!info.isFile() || info.size > 32 * 1024) throw new Error()
    const parsed = profile.parse(JSON.parse(await readFile(actual, 'utf8')))
    const executable = await realpath(resolve(dirname(actual), parsed.executable))
    return {
      profile: parsed,
      profileDigest: digest(JSON.stringify(parsed)),
      executable,
      programDigest: await identity(executable),
    }
  } catch {
    throw new Error(
      'FILTER_PROFILE: check the trusted profile, executable and bounded format options.',
    )
  }
}
export async function bindings(files: string[]) {
  const map = new Map<string, Binding>()
  for (const file of files) {
    const grant = await loadProfile(file)
    if (map.has(grant.profileDigest)) throw new Error('DUPLICATE_FILTER_PROFILE')
    map.set(grant.profileDigest, grant)
  }
  return map
}
