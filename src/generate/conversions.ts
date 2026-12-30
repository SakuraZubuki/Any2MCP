import { z } from 'zod'
import type { Capability, Contract } from '../capability.js'
import { recipes } from '../units/catalog.js'
import type { workflowDefinition } from '../workflows/index.js'

const symbol = z
  .string()
  .max(24)
  .regex(/^[a-z][a-z0-9/-]*$/)
const direction = z.strictObject({
  step: z.int().min(1).max(4),
  from: symbol,
  to: symbol,
})
export const conversions = z
  .array(direction)
  .min(1)
  .max(4)
  .optional()
  .describe(
    'Reviewed units on a demonstrated path. Steps are one-based, between adjacent via observations. Without via only a single direct conversion is permitted. Use the exact symbols from the catalog. Never infer units from a multiplier alone.',
  )
type Conversion = z.infer<typeof direction>
type Graph = z.infer<typeof workflowDefinition>

// A step number is meaningful only on a demonstrated chain, or a single
// direct operation. No order is assumed between independent branches.
export function checkDirections(list: Conversion[], links: number) {
  const steps = new Set<number>()
  for (const { step, from, to } of list) {
    if (
      steps.has(step) ||
      step > links + 1 ||
      !recipes.some((r) => r.from === from && r.to === to) ||
      list.some((r) => r.step === step - 1 && r.to !== from)
    )
      throw new Error('GENERATE_INVALID_CONVERSIONS')
    steps.add(step)
  }
}

export function conversionOf(contract: Contract) {
  if (contract.provider !== 'units') return undefined
  const { dimension, from, to } = contract
  return { dimension, from, to }
}

export function matchesDirection(c: Contract, choice: Conversion) {
  return c.provider === 'units' && c.from === choice.from && c.to === choice.to
}

// Only offer choices supported by actual, successful shortest graphs. Never
// return an example value or infer the intended unit from a field name.
export function unitQuestions(graphs: Graph[], tools: Capability[], links: number) {
  if (graphs.length < 2 || graphs.some((g) => g.steps.length !== links + 1)) return []
  const index = new Map(tools.map((t) => [t.name, t.contract]))
  return graphs[0]!.steps.flatMap((_, i) => {
    const choices = new Map<
      string,
      { dimension: string; from: string; to: string; matches: number }
    >()
    for (const graph of graphs) {
      const c = index.get(graph.steps[i]!.tool)
      if (!c || c.provider !== 'units') return []
      const key = c.from + ':' + c.to
      const choice = choices.get(key)
      if (choice) choice.matches++
      else choices.set(key, { dimension: c.dimension, from: c.from, to: c.to, matches: 1 })
    }
    if (choices.size < 2) return []
    return [
      {
        step: i + 1,
        choices: [...choices.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v),
      },
    ]
  })
}

// Recompute from the actual graph and fingerprinted tool declarations at
// publication and refresh. A saved report never confers a grant.
export function confirmDirections(
  choices: Conversion[] | undefined,
  links: number,
  graph: Graph,
  tools: Capability[],
) {
  if (!choices?.length) return undefined
  if (graph.steps.length !== links + 1) throw new Error('GENERATE_CONVERSION_MISMATCH')
  return choices.map((choice) => {
    const step = graph.steps[choice.step - 1]!
    const t = tools.find((t) => t.name === step.tool)
    if (!t || t.contract.provider !== 'units' || !matchesDirection(t.contract, choice))
      throw new Error('GENERATE_CONVERSION_MISMATCH')
    const input = step.args.value
    if (
      typeof input !== 'string' ||
      (choice.step > 1 && !input.startsWith(graph.steps[choice.step - 2]!.id + '.'))
    )
      throw new Error('GENERATE_CONVERSION_MISMATCH')
    return {
      ...choice,
      dimension: t.contract.dimension,
      tool: t.name,
      input,
      output: step.id + '.value',
      fingerprint: t.evidence.fingerprint,
    }
  })
}
