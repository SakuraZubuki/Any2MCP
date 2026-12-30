import { z } from 'zod'
import { identifier } from '../primitives.js'
import { digest } from '../toolpacks/engine.js'
import { recipes, type Recipe } from './catalog.js'
import { matches, verify, snapshot, versionPattern, type Snapshot } from './engine.js'

const fingerprint = z.string().regex(/^[0-9a-f]{64}$/)
const lookup = (operation: string) => recipes.find((recipe) => recipe.operation === operation)
const recipeDigest = (recipe: Recipe) => digest(JSON.stringify(recipe))
export const icuContract = z
  .strictObject({
    provider: z.literal('icu'),
    operation: identifier,
    transform: z.string().min(1).max(80),
    programDigest: fingerprint,
    registryDigest: fingerprint,
    recipeDigest: fingerprint,
    version: z.string().max(80).regex(versionPattern),
    samples: z.literal(2),
    heldOut: z.literal(1),
    inputs: z.tuple([
      z.strictObject({ name: z.literal('text'), min: z.literal(1), max: z.literal(4096) }),
    ]),
    outputs: z.tuple([
      z.strictObject({ name: z.literal('text'), min: z.literal(0), max: z.literal(4096) }),
    ]),
  })
  .refine((c) => {
    const recipe = lookup(c.operation)
    return !!recipe && c.transform === recipe.transform && c.recipeDigest === recipeDigest(recipe)
  }, 'ICU_RECIPE')
export type IcuContract = z.infer<typeof icuContract>
type Tool = { name: string; path: string; contract: IcuContract }
type Check = {
  name: string
  transform: string
  status: Awaited<ReturnType<typeof verify>> | 'failed'
}
type Status = 'missing' | 'unavailable' | 'changed' | 'partial' | 'verified'

export function isIcuIdentity(name: string, path: string, c: IcuContract) {
  return icuContract.safeParse(c).success && name === 'icu_' + c.operation && path === '/' + name
}

export function describeIcu(c: IcuContract) {
  const recipe = lookup(icuContract.parse(c).operation)!
  return recipe.description + ' Process locally using ICU ' + recipe.transform + '.'
}

function declaration(s: Snapshot, recipe: Recipe): Tool {
  const { operation, transform } = recipe
  const name = 'icu_' + operation
  const contract = icuContract.parse({
    provider: 'icu',
    operation,
    transform,
    version: s.version,
    programDigest: s.programDigest,
    registryDigest: s.registryDigest,
    recipeDigest: recipeDigest(recipe),
    samples: 2,
    heldOut: 1,
    inputs: [{ name: 'text', min: 1, max: 4096 }],
    outputs: [{ name: 'text', min: 0, max: 4096 }],
  })
  return { name, path: '/' + name, contract }
}

export async function discoverIcu(readRegistry: typeof snapshot = snapshot) {
  const deadline = performance.now() + 20000
  const initial = await readRegistry(deadline).catch(() => null)
  const checks: Check[] = []
  const tools: Tool[] = []
  function result(status: Status) {
    return {
      tools,
      report: {
        status,
        listed: initial?.count ?? 0,
        reviewed: recipes.length,
        verified: tools.length,
        skipped: recipes.length - tools.length,
        ...(initial ? { version: initial.version } : {}),
        checks,
      },
    }
  }
  if (!initial) return result(initial === null ? 'unavailable' : 'missing')
  for (const recipe of recipes) {
    const status = await verify(initial, recipe).catch(() => 'failed' as const)
    checks.push({ name: 'icu_' + recipe.operation, transform: recipe.transform, status })
    if (status === 'verified') tools.push(declaration(initial, recipe))
  }
  const final = await readRegistry(deadline).catch(() => null)
  if (!final || !matches(final, initial)) {
    tools.length = 0
    checks.length = 0
    return result(final ? 'changed' : 'unavailable')
  }
  return result(
    tools.length === recipes.length ? 'verified' : tools.length ? 'partial' : 'unavailable',
  )
}

const args = z.strictObject({
  text: z
    .string()
    .min(1)
    .max(4096)
    .refine((text) => !text.includes('\0') && Buffer.from(text).toString() === text),
})

export async function runIcu(
  c: IcuContract,
  input: Record<string, string>,
): Promise<{ text: string }> {
  const contract = icuContract.safeParse(c)
  const parsed = args.safeParse(input)
  if (!contract.success) throw new Error('ICU_CONTRACT')
  if (!parsed.success) throw new Error('ICU_INPUT')
  const spec = contract.data
  const recipe = lookup(spec.operation)!
  const deadline = performance.now() + 6000
  const current = await snapshot(deadline)
  if (!current || !matches(current, spec) || !current.supports(recipe))
    throw new Error('ICU_CHANGED')
  // The executable can be unchanged while the linked ICU data changes.
  const [sample, expected] = recipe.holdout
  if ((await current.convert(recipe, sample)) !== expected) throw new Error('ICU_CHANGED')
  const text = await current.convert(recipe, parsed.data.text)
  const after = await snapshot(deadline)
  if (!after || !matches(after, spec)) throw new Error('ICU_CHANGED')
  return { text }
}
