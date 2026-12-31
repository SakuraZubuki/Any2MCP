import { z } from 'zod'
import { identifier } from '../primitives.js'
import { digest, readEvidence } from '../generate/project.js'
import { fingerprint } from '../jsdoc/contract.js'

const origin = z.strictObject({
  name: identifier,
  provider: z.enum(['dataset', 'sheet', 'wasm', 'python', 'jsdoc', 'table', 'widget', 'wizard']),
  sourceDigest: digest,
  locationDigest: digest,
  format: identifier.optional(),
})
const record = z.strictObject({
  version: z.literal(1),
  lessonDigest: digest,
  pin: digest,
  runtimePin: digest,
  previous: digest.optional(),
  sources: z
    .array(origin.extend({ selected: z.boolean() }))
    .min(1)
    .max(8),
})
export async function previous(file: string | undefined, lessonDigest: string) {
  if (!file) return
  const parsed = record.extend({ checksum: digest }).safeParse(await readEvidence(file))
  if (parsed.success) {
    const { checksum, ...data } = parsed.data
    if (data.lessonDigest === lessonDigest && fingerprint(data) === checksum) return parsed.data
  }
  throw new Error('ADAPT_PREVIOUS')
}
type Previous = Awaited<ReturnType<typeof previous>>
type Origin = z.infer<typeof origin>
export function compare(prior: Previous, sources: Origin[]) {
  if (!prior) return {}
  if (prior.sources.length !== sources.length) throw new Error('ADAPT_PREVIOUS')
  return {
    previous: prior.checksum,
    changes: sources.map((s, i) => {
      const old = prior.sources[i]!
      if (old.name !== s.name) throw new Error('ADAPT_PREVIOUS')
      return {
        name: s.name,
        before: old.provider,
        after: s.provider,
        beforeFormat: old.format,
        afterFormat: s.format,
        contentChanged: old.sourceDigest !== s.sourceDigest,
        locationChanged: old.locationDigest !== s.locationDigest,
      }
    }),
  }
}
export function receipt(
  review: { lessonDigest: string; pin: string; previous?: string; sources: Origin[] },
  report: { pin: string; selected: { name: string }[] },
) {
  const data = record.parse({
    version: 1,
    lessonDigest: review.lessonDigest,
    pin: review.pin,
    runtimePin: report.pin,
    previous: review.previous,
    sources: review.sources.map(({ name, provider, sourceDigest, locationDigest, format }) => ({
      name,
      provider,
      sourceDigest,
      locationDigest,
      format,
      selected: report.selected.some((t) => t.name === name),
    })),
  })
  return { ...data, checksum: fingerprint(data) }
}
