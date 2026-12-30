import { z } from 'zod'
import { identifier } from '../primitives.js'
import { versionPattern } from '../office/engine.js'
import { formulaDigest, input, recipes, row, sample, type Recipe } from './catalog.js'
import { matches, snapshot, type Snapshot } from './host.js'
export { calcDecimal } from './catalog.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const field = z.strictObject({
  name: z.enum(['value', 'left', 'right']),
  min: z.literal(1),
  max: z.literal(9),
})
const lookup = (id: string) => recipes.find((r) => r.operation === id)
const fields = (r: Recipe) => (r.arity === 1 ? ['value'] : ['left', 'right'])
export const calcContract = z
  .strictObject({
    provider: z.literal('calc'),
    operation: identifier,
    version: z.string().max(60).regex(versionPattern),
    programDigest: digest,
    registryDigest: digest,
    isolationDigest: digest,
    formulaDigest: digest,
    samples: z.literal(2),
    heldOut: z.literal(1),
    inputs: z.array(field).min(1).max(2),
    outputs: z.tuple([
      z.strictObject({ name: z.literal('value'), min: z.literal(1), max: z.literal(16) }),
    ]),
  })
  .refine((c) => {
    const r = lookup(c.operation)
    return (
      !!r &&
      formulaDigest(r) === c.formulaDigest &&
      fields(r).join(',') === c.inputs.map((f) => f.name).join(',')
    )
  }, 'CALC_FORMULA')
export type CalcContract = z.infer<typeof calcContract>
type Tool = { name: string; path: string; contract: CalcContract }
export function isCalcIdentity(name: string, path: string, c: CalcContract) {
  return calcContract.safeParse(c).success && name === 'calc_' + c.operation && path === '/' + name
}
export function describeCalc(c: CalcContract) {
  return (
    lookup(calcContract.parse(c).operation)!.description +
    ' Run locally in LibreOffice Calc. Use decimal strings with up to four whole and three fractional digits.'
  )
}

function declaration(app: Snapshot, r: Recipe): Tool {
  const name = 'calc_' + r.operation
  const { version, programDigest, registryDigest, isolationDigest } = app
  const contract = calcContract.parse({
    provider: 'calc',
    operation: r.operation,
    version,
    programDigest,
    registryDigest,
    isolationDigest,
    formulaDigest: formulaDigest(r),
    samples: 2,
    heldOut: 1,
    inputs: fields(r).map((name) => ({ name, min: 1, max: 9 })),
    outputs: [{ name: 'value', min: 1, max: 16 }],
  })
  return { name, path: '/' + name, contract }
}
export async function discoverCalc(read: typeof snapshot = snapshot) {
  const tools: Tool[] = []
  const checks: { name: string; status: 'verified' | 'mismatch' | 'holdout-mismatch' }[] = []
  const first = await read(true).catch(() => null)
  const report = (status: 'missing' | 'unavailable' | 'partial' | 'changed' | 'verified') => ({
    tools,
    report: {
      status,
      reviewed: recipes.length,
      verified: tools.length,
      skipped: recipes.length - tools.length,
      ...(first ? { version: first.version } : {}),
      checks,
    },
  })
  if (!first) return report(first === null ? 'unavailable' : 'missing')
  try {
    const initial = await first.calculate(recipes.flatMap((r) => [sample(r, 0), sample(r, 1)]))
    const holdouts = await first.calculate(recipes.map((r) => sample(r, 2)))
    const current = await read()
    if (!current || !matches(current, first)) return report('changed')
    for (const [i, r] of recipes.entries()) {
      const status =
        !initial[i * 2] || !initial[i * 2 + 1]
          ? 'mismatch'
          : !holdouts[i]
            ? 'holdout-mismatch'
            : 'verified'
      checks.push({ name: 'calc_' + r.operation, status })
      if (status === 'verified') tools.push(declaration(first, r))
    }
    return report(
      tools.length === recipes.length ? 'verified' : tools.length ? 'partial' : 'unavailable',
    )
  } catch {
    tools.length = 0
    checks.length = 0
    return report('unavailable')
  }
}
export async function runCalc(
  c: CalcContract,
  args: Record<string, string>,
): Promise<{ value: string }> {
  const contract = calcContract.safeParse(c)
  if (!contract.success) throw new Error('CALC_CONTRACT')
  const spec = contract.data
  const r = lookup(spec.operation)!
  const parsed = input(r.arity).safeParse(args)
  if (!parsed.success) throw new Error('CALC_INPUT')
  const data = parsed.data
  const actual = 'value' in data ? row(r, data.value) : row(r, data.left, data.right)
  const app = await snapshot().catch(() => null)
  if (!app || !matches(app, spec)) throw new Error('CALC_CHANGED')
  const [check, value] = await app.calculate([sample(r, 2), actual]).catch(() => {
    throw new Error('CALC_EXECUTION')
  })
  if (!check || !value) throw new Error('CALC_MISMATCH')
  const final = await snapshot().catch(() => null)
  if (!final || !matches(final, spec)) throw new Error('CALC_CHANGED')
  return { value }
}
