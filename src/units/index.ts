import { z } from 'zod'
import { identifier } from '../primitives.js'
import { recipes, type Recipe } from './catalog.js'
import {
  checkedValue,
  decimal,
  holdout,
  matches,
  recipeDigest,
  snapshot,
  verify,
  type Snapshot,
} from './engine.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const symbol = z
  .string()
  .max(24)
  .regex(/^[a-z][a-z0-9/-]*$/)
const field = z.strictObject({ name: z.literal('value'), min: z.literal(1), max: z.literal(16) })
const lookup = (operation: string) => recipes.find((r) => r.operation === operation)
export const unitsContract = z
  .strictObject({
    provider: z.literal('units'),
    operation: identifier,
    dimension: identifier,
    from: symbol,
    to: symbol,
    version: z.literal('Darwin units'),
    programDigest: digest,
    registryDigest: digest,
    recipeDigest: digest,
    samples: z.literal(2),
    heldOut: z.literal(1),
    precision: z.literal(12),
    inputs: z.tuple([field]),
    outputs: z.tuple([field.extend({ max: z.literal(24) })]),
  })
  .refine((c) => {
    const r = lookup(c.operation)
    return (
      !!r &&
      c.from === r.from &&
      c.to === r.to &&
      c.dimension === r.dimension &&
      c.recipeDigest === recipeDigest(r)
    )
  }, 'UNITS_RECIPE')
export type UnitsContract = z.infer<typeof unitsContract>
type Tool = { name: string; path: string; contract: UnitsContract }
type Check = {
  name: string
  dimension: string
  from: string
  to: string
  status: Awaited<ReturnType<typeof verify>> | 'failed'
}

export function isUnitsIdentity(name: string, path: string, c: UnitsContract) {
  return (
    unitsContract.safeParse(c).success && name === 'units_' + c.operation && path === '/' + name
  )
}
const labels: Readonly<Record<string, string>> = {
  foot: 'international feet',
  mile: 'international miles',
  nmile: 'international nautical miles',
  m2: 'square meters',
  gallon: 'US liquid gallons',
  pound: 'avoirdupois pounds',
  ounce: 'avoirdupois ounces',
  'm/sec': 'meters per second',
  'km/hr': 'kilometers per hour',
  mph: 'miles per hour',
  atm: 'standard atmospheres',
  kibibyte: 'kibibytes (KiB)',
  mebibyte: 'mebibytes (MiB)',
  arcmin: 'arcminutes',
}
export function describeUnits(c: UnitsContract) {
  const r = lookup(unitsContract.parse(c).operation)!
  return (
    'Convert ' +
    r.dimension +
    ' from ' +
    (labels[r.from] ?? r.from) +
    ' to ' +
    (labels[r.to] ?? r.to) +
    '. Use a positive decimal string with up to 9 whole and 6 fractional digits. The result has up to 12 significant digits.'
  )
}

function declaration(s: Snapshot, r: Recipe): Tool {
  const { operation, dimension, from, to } = r
  const name = 'units_' + operation
  const contract = unitsContract.parse({
    provider: 'units',
    operation,
    dimension,
    from,
    to,
    version: s.version,
    programDigest: s.programDigest,
    registryDigest: s.registryDigest,
    recipeDigest: recipeDigest(r),
    samples: 2,
    heldOut: 1,
    precision: 12,
    inputs: [{ name: 'value', min: 1, max: 16 }],
    outputs: [{ name: 'value', min: 1, max: 24 }],
  })
  return { name, path: '/' + name, contract }
}

export async function discoverUnits(read: typeof snapshot = snapshot) {
  const deadline = performance.now() + 20000
  const first = await read(deadline).catch(() => null)
  const tools: Tool[] = [],
    checks: Check[] = []
  const report = (status: 'verified' | 'partial' | 'missing' | 'changed' | 'unavailable') => ({
    tools,
    report: {
      status,
      listed: first?.count ?? 0,
      prefixes: first?.prefixes ?? 0,
      reviewed: recipes.length,
      verified: tools.length,
      skipped: recipes.length - tools.length,
      ...(first ? { version: first.version } : {}),
      checks,
    },
  })
  if (!first) return report(first === null ? 'unavailable' : 'missing')
  for (const r of recipes) {
    const status = await verify(first, r).catch(() => 'failed' as const)
    const { operation, dimension, from, to } = r
    checks.push({ name: 'units_' + operation, dimension, from, to, status })
    if (status === 'verified') tools.push(declaration(first, r))
  }
  const final = await read(deadline).catch(() => null)
  if (!final || !matches(final, first)) {
    tools.length = 0
    checks.length = 0
    return report(final ? 'changed' : 'unavailable')
  }
  return report(
    tools.length === recipes.length ? 'verified' : tools.length ? 'partial' : 'unavailable',
  )
}

const args = z.strictObject({ value: decimal })
export async function runUnits(
  c: UnitsContract,
  input: Record<string, string>,
): Promise<{ value: string }> {
  const contract = unitsContract.safeParse(c),
    parsed = args.safeParse(input)
  if (!contract.success) throw new Error('UNITS_CONTRACT')
  if (!parsed.success) throw new Error('UNITS_INPUT')
  const r = lookup(contract.data.operation)!
  const deadline = performance.now() + 6000
  const s = await snapshot(deadline).catch(() => null)
  if (!s || !matches(s, contract.data) || !s.supports(r)) throw new Error('UNITS_CHANGED')
  checkedValue(await s.convert(r, holdout), r, holdout)
  const value = checkedValue(await s.convert(r, parsed.data.value), r, parsed.data.value)
  const after = await snapshot(deadline).catch(() => null)
  if (!after || !matches(after, s)) throw new Error('UNITS_CHANGED')
  return { value }
}
