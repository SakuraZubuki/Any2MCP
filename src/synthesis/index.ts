import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { z } from 'zod'
import type { Capability } from '../capability.js'
import { checkValues } from '../workflows/contracts.js'
import { planWorkflow, runWorkflow } from '../workflows/index.js'
import { candidates, type Variant } from './catalog.js'

function validText(text: string) {
  return !text.includes('\0') && Buffer.from(text, 'utf8').toString('utf8') === text
}
const resultSchema = z.strictObject({ text: z.string().max(4096).refine(validText) })
const requestSchema = z.strictObject({
  examples: z
    .array(
      z.strictObject({
        input: z.string().min(1).max(4096).refine(validText),
        output: z.string().max(4096).refine(validText),
      }),
    )
    .min(2)
    .max(8)
    .refine((rows) => new Set(rows.map((r) => r.input)).size === rows.length),
  maxSteps: z.int().min(1).max(4).default(3),
  maxCalls: z.int().min(1).max(5000).default(1200),
})

type Path = Variant[]
type State = { path: Path; values: string[] }

function describe(path: Path) {
  return path
    .map(({ name, constants }) => {
      const options = Object.entries(constants).map(([key, value]) => key + '=' + value)
      return options.length ? name + '(' + options.join(',') + ')' : name
    })
    .join(' -> ')
}

function emit(path: Path) {
  return {
    version: 1,
    inputs: { text: { type: 'string', minLength: 1, maxLength: 4096 } },
    steps: path.map(({ name, constants }, i) => {
      const args: Record<string, string | { constant: string }> = {
        text: i ? 'step_' + i + '.text' : 'input.text',
      }
      for (const [key, constant] of Object.entries(constants)) args[key] = { constant }
      return { id: 'step_' + (i + 1), tool: name, args }
    }),
    outputs: { text: 'step_' + path.length + '.text' },
  }
}

const budget = () => new Error('SYNTHESIS_BUDGET_EXHAUSTED')
const unavailable = () => new Error('SYNTHESIS_MCP_FAILED')
const invalid = () => new Error('SYNTHESIS_VALIDATION_FAILED')

// Search all paths of the same length before accepting any one of them. Cache
// transformations, not paths: equal intermediate values can hide an ambiguity.
export async function synthesize(
  client: Client,
  request: unknown,
  authorized: readonly Capability[],
) {
  const parsed = requestSchema.safeParse(request)
  if (!parsed.success) throw new Error('SYNTHESIS_INVALID_REQUEST')
  const { examples, maxSteps, maxCalls } = parsed.data
  const training = examples.slice(0, -1)
  const holdout = examples.at(-1)!
  const { variants, tools, recheck } = await candidates(client, authorized)
  if (!variants.length) throw new Error('SYNTHESIS_NO_CANDIDATES')
  const search = {
    tools,
    variants: variants.length,
    examples: examples.length,
    training: training.length,
    holdout: 1,
    maxSteps,
    maxCalls,
    depth: 0,
    calls: 0,
    rejected: 0,
    cached: 0,
    expanded: 0,
  }

  async function transform(variant: Variant, text: string) {
    const args = { text, ...variant.constants }
    if (!checkValues(variant.inputs, args)) return null
    if (search.calls >= maxCalls) throw budget()
    await recheck()
    search.calls++
    const result = await client.callTool({ name: variant.name, arguments: args }).catch(() => {
      throw unavailable()
    })
    if (result.isError) {
      search.rejected++
      return null
    }
    const data = resultSchema.safeParse(result.structuredContent)
    if (!data.success || !checkValues(variant.outputs, data.data)) throw unavailable()
    return data.data.text
  }

  const memo = new Map<Variant, Map<string, string | null>>()
  async function apply(variant: Variant, values: string[]) {
    let cache = memo.get(variant)
    if (!cache) {
      cache = new Map()
      memo.set(variant, cache)
    }
    const outputs: string[] = []
    for (const text of values) {
      let value = cache.get(text)
      if (value === undefined) {
        value = await transform(variant, text)
        cache.set(text, value)
      } else search.cached++
      if (value === null) return
      outputs.push(value)
    }
    return outputs
  }

  let frontier: State[] = [{ path: [], values: training.map((e) => e.input) }]
  for (let depth = 1; depth <= maxSteps && frontier.length; depth++) {
    let winner: Path | undefined
    const next: State[] = []
    for (const state of frontier) {
      for (const variant of variants) {
        // Even if a program returns the same result for every option, a cache
        // hit must not enable unbounded enumeration of equivalent programs.
        if (++search.expanded > 10000) throw budget()
        const values = await apply(variant, state.values)
        if (!values) continue
        const path = [...state.path, variant]
        if (values.every((value, i) => value === training[i]!.output)) {
          if (winner)
            throw new Error('SYNTHESIS_AMBIGUOUS ' + describe(winner) + ' | ' + describe(path))
          winner = path
        } else if (!winner && depth < maxSteps) next.push({ path, values })
      }
    }
    if (winner) {
      // Never use the final row to select a program. Compile the actual artifact
      // and replay it once through the public workflow runner with fresh calls.
      if (search.calls + depth > maxCalls) throw budget()
      search.depth = depth
      const workflow = emit(winner)
      await recheck()
      const plan = await planWorkflow(client, workflow).catch(() => {
        throw invalid()
      })
      await recheck()
      const result = await runWorkflow(client, workflow, { text: holdout.input }).catch(() => {
        throw invalid()
      })
      await recheck()
      if (result.text !== holdout.output) throw invalid()
      search.calls += depth
      return { workflow, plan, search }
    }
    frontier = next
  }
  throw new Error('SYNTHESIS_NO_MATCH')
}
