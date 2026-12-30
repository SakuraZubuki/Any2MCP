import { z } from 'zod'
import { identifier, field } from '../primitives.js'
import { digest } from '../toolpacks/engine.js'
import { actions, programs, convert, probe, locate, readUsage, type Action } from './recipes.js'
import { parseHelp, type HelpReport } from './parse.js'

export { parseHelp }
const sha = z.string().regex(/^[0-9a-f]{64}$/)
const line = z.number().int().min(1).max(4096)
const evidence = z.strictObject({
  sourceDigest: sha,
  usageLine: line,
  optionLines: z
    .array(
      z.strictObject({
        flag: z.string().regex(/^--[a-z0-9-]+$/),
        line,
        choicesLine: line.optional(),
      }),
    )
    .min(1)
    .max(2),
})
const shape = z.strictObject({
  provider: z.literal('help'),
  program: z.enum(programs),
  operation: identifier,
  inputs: z
    .array(field.safeExtend({ choices: z.array(z.string()).optional() }))
    .min(1)
    .max(2),
  outputs: z.array(field).length(1),
  evidence,
  programDigest: sha,
  recipeDigest: sha,
})
export type HelpContract = z.infer<typeof shape>
type Evidence = z.infer<typeof evidence>
function lookup(spec: HelpContract) {
  return actions.find(
    ({ program, recipe }) => program === spec.program && recipe.operation === spec.operation,
  )
}
function declaration(action: Action, source: Evidence, programDigest: string): HelpContract {
  const { program, recipe } = action
  const inputs: HelpContract['inputs'] = [{ name: 'text', min: 1, max: 4096 }]
  if ('variants' in recipe)
    inputs.push({ name: recipe.parameter, min: 1, max: 1, choices: Object.keys(recipe.variants) })
  return {
    provider: 'help',
    program,
    operation: recipe.operation,
    inputs,
    outputs: [{ name: 'text', min: 0, max: 4096 }],
    evidence: source,
    programDigest,
    recipeDigest: digest(JSON.stringify(action)),
  }
}
export const helpContract = shape.refine((spec) => {
  const action = lookup(spec)
  if (!action) return false
  const lines = [spec.evidence.usageLine, ...spec.evidence.optionLines.map((o) => o.line)]
  if (new Set(lines).size !== lines.length) return false
  const flags = spec.evidence.optionLines.map((row) => row.flag)
  return (
    JSON.stringify(flags) === JSON.stringify(action.flags) &&
    JSON.stringify(spec) === JSON.stringify(declaration(action, spec.evidence, spec.programDigest))
  )
}, 'Unknown or modified help binding')
function nameOf(spec: HelpContract) {
  return 'help_' + spec.program + '_' + spec.operation
}
export function isHelpIdentity(name: string, contract: HelpContract) {
  return name === nameOf(contract) && helpContract.safeParse(contract).success
}
export function describeHelp(contract: HelpContract) {
  const spec = helpContract.parse(contract)
  return (
    lookup(spec)!.recipe.description + ' Verified against ' + spec.program + ' on this computer.'
  )
}

function evidenceFor(report: HelpReport, action: Action): Evidence | undefined {
  if (
    !report.command ||
    report.usages.some((u) => u.name !== action.program) ||
    report.unknowns.some((u) => u.reason === 'usage-program-mismatch')
  )
    return
  const optionLines: Evidence['optionLines'] = []
  for (const flag of action.flags) {
    const rows = report.options.filter((o) => o.name === flag || o.aliases.includes(flag))
    const option = rows[0]
    const recipe = action.recipe
    const needsWidth = 'variants' in recipe
    if (!option || rows.length !== 1 || option.parameters.length !== (needsWidth ? 1 : 0)) return
    if (
      needsWidth &&
      !/^(?:n|width|indent|spaces?|int(?:eger)?|num(?:ber)?|value)$/i.test(option.parameters[0]!)
    )
      return
    if (option.choicesLine && !option.choices.length) return
    if (
      needsWidth &&
      option.choices.length &&
      Object.keys(recipe.variants).some((c) => !option.choices.includes(c))
    )
      return
    optionLines.push({
      flag,
      line: option.line,
      ...(option.choicesLine ? { choicesLine: option.choicesLine } : {}),
    })
  }
  return { usageLine: report.command.line, sourceDigest: report.sourceDigest, optionLines }
}

type Check = {
  operation: string
  status: 'not-declared' | 'not-installed' | 'help-mismatch' | 'probe-failed' | 'verified'
  optionLines?: Evidence['optionLines']
}
export async function discoverHelp(program: string, help: string) {
  const parsed = parseHelp(program, help)
  const report = { ...parsed, checks: [] as Check[], verified: 0 }
  const tools: { name: string; contract: HelpContract }[] = []
  const supported = actions.filter((a) => a.program === program)
  if (!supported.length) {
    report.unknowns.push({ reason: 'needs-reviewed-stdin-binding-and-sample' })
    return { tools, report }
  }
  const matches = supported.map((action) => ({ action, source: evidenceFor(parsed, action) }))
  const known = supported[0]!.program
  const local = matches.some((m) => m.source)
    ? await locate(known).catch(() => undefined)
    : undefined
  const usage = local
    ? await readUsage(known, local)
        .then((text) => parseHelp(program, text))
        .catch(() => undefined)
    : undefined
  for (const { action, source } of matches) {
    const check: Check = { operation: action.recipe.operation, status: 'not-declared' }
    report.checks.push(check)
    if (!source) continue
    check.optionLines = source.optionLines
    if (!local) {
      check.status = 'not-installed'
      continue
    }
    if (!usage || !evidenceFor(usage, action)) {
      check.status = 'help-mismatch'
      continue
    }
    if (!(await probe(local, action.recipe).catch(() => false))) {
      check.status = 'probe-failed'
      continue
    }
    const contract = helpContract.parse(declaration(action, source, local.digest))
    tools.push({ name: nameOf(contract), contract })
    check.status = 'verified'
    report.verified++
  }
  for (const option of report.options) {
    if (
      !supported.some((a) => a.flags.some((f) => f === option.name || option.aliases.includes(f)))
    )
      report.unknowns.push({ reason: 'no-reviewed-binding-for-option', line: option.line })
  }
  if (!tools.length)
    report.unknowns.push({ reason: 'no-confirmed-conversion-check-declarations-and-installation' })
  return { tools, report }
}

export async function runHelp(
  contract: HelpContract,
  input: Record<string, string>,
): Promise<Record<string, string>> {
  const spec = helpContract.parse(contract)
  const { recipe } = lookup(spec)!
  const data = z
    .strictObject(
      Object.fromEntries(
        spec.inputs.map((f) => [
          f.name,
          f.choices ? z.enum(f.choices) : z.string().min(f.min).max(f.max),
        ]),
      ),
    )
    .parse(input)
  const binary = await locate(spec.program)
  if (!binary || binary.digest !== spec.programDigest)
    throw new Error('Program unavailable or changed. Relearn this tool.')
  return { text: await convert(binary, recipe, data.text!, data.width) }
}
