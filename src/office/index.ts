import { z } from 'zod'
import { field, identifier } from '../primitives.js'
import { convert, identify, locate, versionPattern, type Installation } from './engine.js'
import { prepare, recipes, samples, stats, verify, type Recipe } from './formats.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const identity = z.strictObject({
  version: z.string().max(60).regex(versionPattern),
  programDigest: digest,
  registryDigest: digest,
})
const shape = identity.extend({
  provider: z.literal('office'),
  operation: identifier,
  sourceFilter: z.string().max(80),
  targetFilter: z.string().max(80),
  inputs: z.array(field).length(1),
  outputs: z.array(field).min(1).max(5),
})
export type OfficeContract = z.infer<typeof shape>
function declaration(
  { version, programDigest, registryDigest }: z.infer<typeof identity>,
  recipe: Recipe,
): OfficeContract {
  const input = { name: 'text', min: 1, max: 4096 }
  return {
    version,
    programDigest,
    registryDigest,
    provider: 'office',
    operation: recipe.operation,
    sourceFilter: recipe.source,
    targetFilter: recipe.target,
    inputs: [input],
    outputs:
      recipe.operation === 'text_statistics'
        ? stats.map((name) => ({ name, min: 1, max: 5 }))
        : [input],
  }
}
const lookup = (c: OfficeContract) => recipes.find((r) => r.operation === c.operation)
export const officeContract = shape.refine((c) => {
  const spec = lookup(c)
  return spec !== undefined && JSON.stringify(c) === JSON.stringify(declaration(c, spec))
}, 'Unknown or modified Office conversion')
export function isOfficeIdentity(name: string, c: OfficeContract) {
  return officeContract.safeParse(c).success && name === 'office_' + c.operation
}
export function describeOffice(contract: OfficeContract) {
  const recipe = lookup(officeContract.parse(contract))!
  return 'Local LibreOffice. ' + recipe.description + ' No files, links, macros or formulas.'
}
const supports = (app: Installation, r: Recipe) => app.supports(r.module, r.source, r.target)

type Report = {
  status: 'unavailable' | 'missing' | 'verified' | 'partial'
  version?: string
  checks: { name: string; status: 'verified' | 'unsupported' | 'failed' }[]
}
export async function discoverOffice() {
  const tools: { name: string; contract: OfficeContract }[] = []
  const report: Report = { status: 'unavailable', checks: [] }
  const app = await locate().catch(() => null)
  if (!app) {
    if (app === undefined) report.status = 'missing'
    return { tools, report }
  }
  const version = await identify(app, true).catch(() => null)
  if (!version) return { tools, report }
  report.version = version
  for (const r of recipes) {
    const name = 'office_' + r.operation
    if (!supports(app, r)) {
      report.checks.push({ name, status: 'unsupported' })
      continue
    }
    try {
      const plan = prepare(r, samples[r.module])
      verify(r, plan, await convert(app, plan))
      const contract = officeContract.parse(declaration({ ...app, version }, r))
      tools.push({ name, contract })
      report.checks.push({ name, status: 'verified' })
    } catch {
      report.checks.push({ name, status: 'failed' })
    }
  }
  if (tools.length) report.status = tools.length === recipes.length ? 'verified' : 'partial'
  return { tools, report }
}

export async function runOffice(
  contract: OfficeContract,
  args: Record<string, string>,
): Promise<Record<string, string>> {
  const { ExecutionFailure } = await import('../browser.js')
  const parsed = officeContract.safeParse(contract)
  if (!parsed.success) throw new ExecutionFailure('OFFICE_CONTRACT')
  const c = parsed.data
  const recipe = lookup(c)!
  const input = z.strictObject({ text: z.string().min(1).max(4096) }).safeParse(args)
  if (!input.success) throw new ExecutionFailure('OFFICE_INPUT')
  let plan
  try {
    plan = prepare(recipe, input.data.text)
  } catch {
    throw new ExecutionFailure('OFFICE_INPUT')
  }
  const app = await locate().catch(() => null)
  if (
    !app ||
    app.programDigest !== c.programDigest ||
    app.registryDigest !== c.registryDigest ||
    !supports(app, recipe) ||
    (await identify(app).catch(() => null)) !== c.version
  )
    throw new ExecutionFailure('OFFICE_CHANGED')
  try {
    return verify(recipe, plan, await convert(app, plan))
  } catch {
    throw new ExecutionFailure('OFFICE_CONVERSION')
  }
}
