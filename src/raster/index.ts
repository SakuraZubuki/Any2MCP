import { z } from 'zod'
import { identifier, field } from '../primitives.js'
import { digest, snapshot, type Collection, type Picture } from './collection.js'
import { readers, inspectReader, readImage, type Engine } from './engine.js'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const engine = z.strictObject({
  reader: z.enum(readers),
  version: z.string().regex(/^[0-9][a-zA-Z0-9.+_-]{0,63}$/),
  programDigest: hash,
  witnessDigest: hash,
})
const dimensions = ['width', 'height', 'pixels'] as const
const columns = [...dimensions, 'text'] as const
const selection = z
  .array(z.enum(readers))
  .min(1)
  .max(4)
  .refine((v) => new Set(v).size === v.length)
function options(names: string[]) {
  return names.includes('tesseract')
    ? names.length === 1
      ? (['text'] as const)
      : ([] as const)
    : dimensions
}
const member = z.strictObject({ key: hash, content: hash })
const binding = z.strictObject({ alias: identifier, field: z.enum(columns) })
export const rasterContract = z
  .strictObject({
    provider: z.literal('raster'),
    operation: identifier,
    sourceDigest: hash,
    members: z.array(member).min(3).max(64),
    examplesDigest: hash,
    engines: z.array(engine).min(1).max(3),
    fields: z.array(binding).min(1).max(3),
    training: z.int().min(2).max(11),
    heldOut: z.literal(1),
    inputs: z.tuple([
      z.strictObject({ name: z.literal('image'), min: z.literal(1), max: z.literal(63) }),
    ]),
    outputs: z.array(field).min(1).max(3),
  })
  .refine((c) => {
    const names = c.engines.map((e) => e.reader)
    const supported: readonly string[] = options(names)
    return (
      selection.safeParse(names).success &&
      c.members.length > c.training &&
      c.members.every((m, i) => i === 0 || m.key > c.members[i - 1]!.key) &&
      new Set(c.members.map((m) => m.content)).size === c.members.length &&
      new Set(c.fields.map((x) => x.alias)).size === c.fields.length &&
      new Set(c.fields.map((x) => x.field)).size === c.fields.length &&
      c.outputs.length === c.fields.length &&
      c.fields.every(({ alias, field }, i) => {
        const out = c.outputs[i]!
        return (
          supported.includes(field) &&
          out.name === alias &&
          out.min === 1 &&
          out.max === (field === 'text' ? 256 : 10)
        )
      })
    )
  })
export type Raster = z.infer<typeof rasterContract>
export const isRasterIdentity = (name: string, c: Raster) => name === c.operation
export function describeRaster(c: Raster) {
  return (
    'Read a reviewed PNG by image ID with ' +
    c.engines.map((e) => e.reader).join(', ') +
    '. ' +
    c.fields.map((f) => f.alias + ' = ' + f.field).join(', ') +
    '.'
  )
}

export async function discoverReaders(requested: string[]) {
  const results = []
  for (const reader of selection.parse(requested)) {
    try {
      const info = engine.parse(await inspectReader(reader))
      results.push({ ...info, available: true, fields: options([reader]) })
    } catch {
      results.push({ reader, available: false })
    }
  }
  return { readers: results, authorization: 'none' }
}

function members(c: Collection) {
  return [...c.items]
    .map(([id, p]) => ({ key: digest(id), content: digest(p.bytes) }))
    .sort((a, b) => (a.key < b.key ? -1 : 1))
}
async function observe(engines: Engine[], picture: Picture): Promise<Record<string, string>> {
  const answers = await Promise.all(engines.map((e) => readImage(e, picture.bytes)))
  if (engines[0]!.reader === 'tesseract') {
    const text = answers[0]!.text
    if (!text || text.length > 256 || /[\x00-\x1f\x7f]/.test(text))
      throw new Error('RASTER_OCR_OUTPUT')
    return { text }
  }
  const width = String(picture.width),
    height = String(picture.height)
  if (!answers.every((a) => a.width === width && a.height === height))
    throw new Error('RASTER_DISAGREEMENT')
  return { width, height, pixels: String(picture.width * picture.height) }
}

const samples = z
  .array(
    z.strictObject({
      input: z.strictObject({ image: z.string().min(1).max(63) }),
      output: z.record(identifier, z.string().min(1).max(256)),
    }),
  )
  .min(3)
  .max(12)

async function current(file: string, expected: string) {
  const source = await snapshot(file)
  if (source.sourceDigest !== expected) throw new Error('RASTER_CHANGED')
  return source
}

export async function learnImage(
  file: string,
  name: string,
  examples: unknown,
  requested: string[],
  expected?: string,
  previous?: Raster,
) {
  identifier.parse(name)
  const selected = selection.parse(requested)
  const allowed = options(selected)
  if (!allowed.length) throw new Error('RASTER_READERS')
  const parsed = samples.safeParse(examples)
  if (!parsed.success) throw new Error('RASTER_EXAMPLES')
  const rows = parsed.data
  const source = expected === undefined ? await snapshot(file) : await current(file, expected)
  const keys = Object.keys(rows[0]!.output).sort()
  if (
    !keys.length ||
    keys.length > allowed.length ||
    new Set(rows.map((r) => r.input.image)).size !== rows.length ||
    rows.some(
      (r) =>
        !source.items.has(r.input.image) || Object.keys(r.output).sort().join() !== keys.join(),
    )
  )
    throw new Error('RASTER_EXAMPLES')
  const training = rows.slice(0, -1)
  if (keys.some((k) => new Set(training.map((r) => r.output[k])).size < 2))
    throw new Error('RASTER_NO_VARIATION')
  const examplesDigest = digest(
    JSON.stringify(rows.map((r) => [r.input.image, keys.map((k) => [k, r.output[k]])])),
  )
  const assets = members(source)
  if (
    previous &&
    (name !== previous.operation ||
      previous.examplesDigest !== examplesDigest ||
      selected.join() !== previous.engines.map((e) => e.reader).join() ||
      previous.members.some(
        (old) => !assets.some((m) => m.key === old.key && m.content === old.content),
      ))
  )
    throw new Error('RASTER_BASELINE')
  const engines = await Promise.all(selected.map(inspectReader))
  const read = (row: (typeof rows)[number]) => observe(engines, source.items.get(row.input.image)!)
  const observations: Record<string, string>[] = []
  for (const row of training) observations.push(await read(row))
  // A holdout can reject a binding, but can never break a training tie.
  const fields = keys.map((alias) => {
    const candidates = allowed.filter((column) =>
      observations.every((o, i) => o[column] === training[i]!.output[alias]),
    )
    if (!candidates.length) throw new Error('RASTER_NO_MATCH')
    if (candidates.length !== 1) throw new Error('RASTER_AMBIGUOUS')
    return { alias, field: candidates[0]! }
  })
  if (new Set(fields.map((f) => f.field)).size !== fields.length)
    throw new Error('RASTER_DUPLICATE_FIELD')
  if (previous && JSON.stringify(previous.fields) !== JSON.stringify(fields))
    throw new Error('RASTER_BASELINE')
  const held = rows.at(-1)!
  const result = await read(held)
  if (fields.some((f) => result[f.field] !== held.output[f.alias]))
    throw new Error('RASTER_HOLDOUT')
  await current(file, source.sourceDigest)
  const contract = rasterContract.parse({
    provider: 'raster',
    operation: name,
    sourceDigest: source.sourceDigest,
    members: assets,
    examplesDigest,
    engines,
    fields,
    training: training.length,
    heldOut: 1,
    inputs: [{ name: 'image', min: 1, max: 63 }],
    outputs: fields.map((f) => ({ name: f.alias, min: 1, max: f.field === 'text' ? 256 : 10 })),
  })
  return { name, contract }
}

export async function runRaster(
  c: Raster,
  input: Record<string, string>,
  images: ReadonlyMap<string, Collection>,
) {
  const grant = images.get(c.sourceDigest)
  if (!grant || Object.keys(input).length !== 1 || !input.image || !grant.items.has(input.image))
    throw new Error('RASTER_IMAGE')
  const fresh = await current(grant.file, c.sourceDigest)
  if (JSON.stringify(members(fresh)) !== JSON.stringify(c.members))
    throw new Error('RASTER_CHANGED')
  const value = await observe(c.engines, fresh.items.get(input.image)!)
  await current(grant.file, c.sourceDigest)
  return Object.fromEntries(c.fields.map((f) => [f.alias, value[f.field]!]))
}
