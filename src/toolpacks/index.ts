import { z } from 'zod'
import { field, identifier } from '../primitives.js'
import { catalog, type Recipe } from './catalog.js'
import { digest, execute, installed, verify } from './engine.js'

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/)
const input = field.safeExtend({ choices: z.array(z.string().min(1).max(32)).min(1).optional() })
const shape = z.strictObject({
  provider: z.literal('pack'),
  pack: identifier,
  operation: identifier,
  programDigest: fingerprint,
  recipeDigest: fingerprint,
  inputs: z.array(input).min(1).max(2),
  outputs: z.array(field).length(1),
})
export type PackContract = z.infer<typeof shape>

function lookup({ pack, operation }: PackContract) {
  return catalog.find((item) => item.pack === pack)?.recipes.find((r) => r.operation === operation)
}
function declaration(pack: string, recipe: Recipe, programDigest: string): PackContract {
  const inputs: PackContract['inputs'] = [{ name: 'text', min: 1, max: 4096 }]
  if ('variants' in recipe) {
    const choices = Object.keys(recipe.variants)
    inputs.push({
      name: recipe.parameter,
      min: 1,
      max: Math.max(...choices.map((c) => c.length)),
      choices,
    })
  }
  return {
    provider: 'pack',
    pack,
    operation: recipe.operation,
    programDigest,
    recipeDigest: digest(JSON.stringify(recipe)),
    inputs,
    outputs: [{ name: 'text', min: 0, max: 4096 }],
  }
}

export const packContract = shape.refine((candidate) => {
  const recipe = lookup(candidate)
  if (!recipe) return false
  return (
    JSON.stringify(candidate) ===
    JSON.stringify(declaration(candidate.pack, recipe, candidate.programDigest))
  )
}, 'Unknown or modified CLI recipe. Relearn this tool.')
export function isPackIdentity(name: string, contract: PackContract) {
  return (
    name === contract.pack + '_' + contract.operation && packContract.safeParse(contract).success
  )
}
export function describePack(contract: PackContract) {
  const spec = packContract.parse(contract)
  return (
    lookup(spec)!.description +
    ' Uses local ' +
    spec.pack +
    ' with fixed options and text on stdin.'
  )
}

type Check = { name: string; status: 'verified' | 'mismatch' | 'failed' }
type Report = {
  pack: string
  status: 'missing' | 'unavailable' | 'verified' | 'partial'
  checks: Check[]
}
export async function discoverPacks() {
  const tools: { name: string; contract: PackContract }[] = []
  const packs: Report[] = []
  for (const { pack, recipes } of catalog) {
    const report: Report = { pack, status: 'unavailable', checks: [] }
    packs.push(report)
    const binary = await installed(pack).catch(() => null)
    if (binary === null) continue
    if (!binary) {
      report.status = 'missing'
      continue
    }
    for (const recipe of recipes) {
      const name = pack + '_' + recipe.operation
      const ok = await verify(binary, recipe).catch(() => null)
      report.checks.push({ name, status: ok === null ? 'failed' : ok ? 'verified' : 'mismatch' })
      if (ok)
        tools.push({ name, contract: packContract.parse(declaration(pack, recipe, binary.digest)) })
    }
    if (report.checks.every((c) => c.status === 'verified')) report.status = 'verified'
    else if (report.checks.some((c) => c.status === 'verified')) report.status = 'partial'
  }
  return { tools, report: { packs, verified: tools.length } }
}

export async function runPack(
  contract: PackContract,
  input: Record<string, string>,
): Promise<Record<string, string>> {
  const spec = packContract.parse(contract)
  const recipe = lookup(spec)!
  const args = z
    .strictObject(
      Object.fromEntries(
        spec.inputs.map((f) => [
          f.name,
          f.choices ? z.enum(f.choices) : z.string().min(f.min).max(f.max),
        ]),
      ),
    )
    .parse(input)
  const example = 'example' in recipe ? recipe.example : recipe.variants[args[recipe.parameter]!]!
  const binary = await installed(spec.pack)
  if (!binary || binary.digest !== spec.programDigest)
    throw new Error('CLI unavailable or changed. Relearn this tool.')
  const text = await execute(binary, recipe, example, args.text!)
  return { text }
}
