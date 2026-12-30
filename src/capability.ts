import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

// Manifests contain data only. Do not evaluate strings as templates or scripts.
export const identifier = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/)
  .refine((name) => !(name in Object.prototype) && name !== 'prototype', 'Reserved name')
const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\x00-\x1f\x7f]+$/)
export const localOrigin = z.string().refine((s) => {
  try {
    const url = new URL(s)
    return (
      url.origin === s &&
      url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      Number(url.port) >= 1024
    )
  } catch {
    return false
  }
}, 'Expected http://127.0.0.1:PORT with an explicit unprivileged port')

export const pathName = z
  .string()
  .max(256)
  .regex(/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*$/)
export const field = z
  .strictObject({
    name: identifier,
    min: z.number().int().min(0).max(4096),
    max: z.number().int().positive().max(4096),
  })
  .refine((f) => f.min <= f.max, 'Impossible length constraints')
const fields = z
  .array(field)
  .min(1)
  .max(16)
  .refine((xs) => new Set(xs.map((x) => x.name)).size === xs.length, 'Duplicate fields')

export const layout = z.strictObject({
  provider: z.literal('form'),
  form: label,
  button: label,
  output: label,
  inputs: fields,
  action: pathName,
  method: z.enum(['get', 'post']),
  labels: z.array(label).min(1).max(16),
})
export const form = layout
  .extend({
    match: identifier,
  })
  .refine(
    (v) => v.inputs.some((f) => f.name === v.match && f.min > 0),
    'Result must match a required non-empty field',
  )
const query = z.strictObject({ provider: z.literal('openapi'), inputs: fields, outputs: fields })
export const formats = ['commonmark', 'gfm', 'markdown', 'html'] as const
const textField = z.tuple([
  z.strictObject({ name: z.literal('text'), min: z.literal(1), max: z.literal(4096) }),
])
const pandoc = z.strictObject({
  provider: z.literal('pandoc'),
  version: z.string().regex(/^\d+(?:\.\d+){1,4}$/),
  from: z.enum(formats),
  to: z.literal('plain'),
  inputs: textField,
  outputs: textField,
})
export const contract = z.discriminatedUnion('provider', [form, query, pandoc])
const sources = {
  form: 'observed-submit',
  openapi: 'documented-get',
  pandoc: 'verified-conversion',
} as const
const limits = {
  form: 'One same-page form. Only the visible confirmation is checked. Persistence requires independent readback.',
  openapi:
    'Imported from an API document. Response shape is checked on each call, not business correctness.',
  pandoc: 'Discovery ran one sample against the named Pandoc version. Plain text loses formatting.',
}
const model = z.strictObject({
  version: z.literal(1),
  name: identifier,
  origin: localOrigin.or(z.literal('cli:pandoc')),
  path: pathName,
  contract,
  evidence: z.strictObject({
    source: z.enum(['observed-submit', 'documented-get', 'verified-conversion']),
    recordedAt: z.iso.datetime(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    limitations: z.array(z.string().max(256)).min(1).max(8),
  }),
})
export type Capability = z.infer<typeof model>
export type FormContract = z.infer<typeof form>
export type Contract = z.infer<typeof contract>
export type Field = z.infer<typeof field>
type Spec = Pick<Capability, 'name' | 'origin' | 'path' | 'contract'>
export function fingerprint(spec: Spec) {
  const { name, origin, path, contract } = spec
  return createHash('sha256').update(JSON.stringify({ name, origin, path, contract })).digest('hex')
}
export const capability = model.refine(
  (v) =>
    v.evidence.source === sources[v.contract.provider] &&
    (v.contract.provider === 'pandoc'
      ? v.origin === 'cli:pandoc' &&
        v.path === '/' + v.contract.from + '/plain' &&
        v.name === 'pandoc_' + v.contract.from + '_to_plain'
      : v.origin !== 'cli:pandoc') &&
    v.evidence.fingerprint === fingerprint(v),
  'Declaration changed. Relearn the tool.',
)
export function learned(spec: Spec): Capability {
  const normalized = { ...spec, contract: contract.parse(spec.contract) }
  return capability.parse({
    ...normalized,
    version: 1,
    evidence: {
      recordedAt: new Date().toISOString(),
      source: sources[spec.contract.provider],
      fingerprint: fingerprint(normalized),
      limitations: [limits[spec.contract.provider]],
    },
  })
}
export function strings(fields: Field[]) {
  return z.strictObject(
    Object.fromEntries(fields.map((f) => [f.name, z.string().min(f.min).max(f.max)])),
  )
}
export async function ensureVacant(directory: string, name: string) {
  const file = join(directory, identifier.parse(name) + '.json')
  try {
    await lstat(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
  throw new Error('Tool already exists. Use a new name or a different --tools directory.')
}
export async function saveTool(directory: string, tool: Capability) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, tool.name + '.json')
  await writeFile(path, JSON.stringify(capability.parse(tool), null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  return path
}
export async function loadTools(directory: string) {
  const tools: Capability[] = []
  for (const file of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!file.name.endsWith('.json')) continue
    if (!file.isFile()) throw new Error('Expected a regular JSON manifest')
    const value = capability.parse(JSON.parse(await readFile(join(directory, file.name), 'utf8')))
    if (file.name !== value.name + '.json') throw new Error('Manifest name must match its file')
    tools.push(value)
  }
  if (!tools.length) throw new Error('No learned tools found')
  return tools
}
