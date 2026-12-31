import { z } from 'zod'
import { localOrigin } from '../primitives.js'
import { exampleCandidates } from './compile.js'
import { indexRows, readCandidate } from './read.js'
import {
  exampleAlias,
  exampleBinding,
  exampleName,
  exampleOperations,
  exampleSource,
  exampleTarget,
  mappedOutputs,
  specContract,
  visibleKey,
  type SpecContract,
} from './schema.js'

const sampleText = z
  .string()
  .max(4096)
  .refine((s) => !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s))
const value = sampleText.max(256).refine(visibleKey)
const output = z.preprocess(
  (raw) => (raw && typeof raw === 'object' && Object.hasOwn(raw, '__proto__') ? null : raw),
  z.record(exampleAlias, sampleText),
)
const examples = z
  .array(z.strictObject({ input: z.strictObject({ key: value }), output }))
  .min(3)
  .max(12)
type Sample = z.infer<typeof examples>[number]
type Row = Record<string, string>

function fail(reason: string): never {
  throw new Error('SPEC_EXAMPLES_' + reason)
}
function samples(data: unknown) {
  const parsed = examples.safeParse(data)
  if (!parsed.success) fail('INVALID')
  const all = parsed.data
  const training = all.slice(0, -1)
  const aliases = Object.keys(training[0]!.output)
  if (
    !aliases.length ||
    aliases.length > 15 ||
    new Set(aliases.map((a) => a.toLowerCase())).size !== aliases.length ||
    new Set(all.map((s) => s.input.key.normalize('NFC'))).size !== all.length ||
    all.some(
      (s) =>
        Object.keys(s.output).length !== aliases.length ||
        aliases.some((a) => !Object.hasOwn(s.output, a)),
    )
  )
    fail('INVALID')
  if (aliases.some((a) => new Set(training.map((s) => s.output[a])).size < 2)) fail('VARIATION')
  return { aliases, training, holdout: all.at(-1)! }
}

// Each alias identifies a whole vector of training values. Matching sets
// are identical or disjoint. A group with fewer columns than aliases has no
// injective assignment. A larger non-singleton group gives multiple answers.
function match(c: SpecContract, rows: Row[], training: Sample[], aliases: string[]) {
  const index = indexRows(rows, c.lookup!.key)
  if (!index) return
  const selected = training.map((s) => index.get(s.input.key))
  if (selected.some((r) => !r)) return
  const choices = aliases.map((alias) =>
    c.outputs.filter((f) => training.every((s, i) => selected[i]![f.name] === s.output[alias])),
  )
  if (
    choices.some(
      (group) =>
        !group.length || group.length < choices.filter((other) => other[0] === group[0]).length,
    )
  )
    return
  if (choices.some((group) => group.length > 1)) fail('AMBIGUOUS')
  return aliases.map((alias, i) => ({ alias, column: choices[i]![0]!.name }))
}

async function choose(
  origin: string,
  groups: SpecContract[][],
  training: Sample[],
  aliases: string[],
) {
  let found: { base: SpecContract; bindings: { column: string; alias: string }[] } | undefined
  for (const group of groups) {
    // A failed request cannot count as evidence against a competing source.
    const rows = await readCandidate(origin, group[0]!).catch(() => fail('UNAVAILABLE'))
    for (const base of group) {
      const bindings = match(base, rows, training, aliases)
      if (!bindings) continue
      if (found) fail('AMBIGUOUS')
      found = { base, bindings }
    }
  }
  return found ?? fail('NO_MATCH')
}

export function prepareSpecExamples(
  document: unknown,
  origin: string,
  name: string,
  raw: unknown,
  approved: string[],
) {
  if (!localOrigin.safeParse(origin).success) throw new Error('SPEC_INVALID_ORIGIN')
  const selected = exampleOperations.safeParse(approved)
  if (!selected.success || !exampleName.safeParse(name).success) fail('CANDIDATES')
  const candidates = selected.data.sort()
  const { training, aliases, holdout } = samples(raw)
  const groups = exampleCandidates(document, origin, candidates)
  if (groups.some((group) => !exampleSource(group[0]!))) fail('CANDIDATES')
  return async () => {
    const { base, bindings } = await choose(origin, groups, training, aliases)
    const evidence = {
      name,
      candidates,
      bindings,
      training: training.length,
      heldOut: 1 as const,
      targetDigest: exampleTarget(origin, base.route),
    }
    const compiled = specContract.safeParse({
      ...base,
      examples: { ...evidence, binding: exampleBinding(base, evidence) },
      outputs: mappedOutputs(base.outputs, bindings),
    })
    if (!compiled.success) fail('BINDING')
    const contract = compiled.data
    // The held-out input and answer only reach this comparison after the
    // declaration, unique key and projection have been fixed.
    const rows = await readCandidate(origin, contract).catch(() => fail('UNAVAILABLE'))
    const index = indexRows(rows, contract.lookup!.key)
    const agrees = (s: Sample) => {
      const row = index?.get(s.input.key)
      return !!row && bindings.every((b) => row[b.column] === s.output[b.alias])
    }
    if (!training.every(agrees)) fail('DRIFT')
    if (!agrees(holdout)) fail('HOLDOUT')
    return { name, origin, path: '/' + name, contract }
  }
}

export async function learnSpecExamples(
  document: unknown,
  origin: string,
  name: string,
  raw: unknown,
  approved: string[],
) {
  return prepareSpecExamples(document, origin, name, raw, approved)()
}
