import { z } from 'zod'
import { isDeepStrictEqual as same } from 'node:util'
import { identifier } from '../primitives.js'
import { parseExamples, type Example, type Value } from './parse.js'
import {
  attribute,
  decode,
  digest,
  fingerprint,
  jsdocContract,
  maxRows,
  typeOf,
  value,
  type JsdocContract,
} from './contract.js'
import { snapshot, engineDigest, checkSource, execute, type JsdocSource } from './engine.js'

function collect(source: string, sourceDigest: string) {
  const { blocks, rejected, examples } = parseExamples(source)
  const candidates = new Map<string, Example[]>()
  // Return types are inferred only after grouping by the actual call shape.
  // Conflicting answers to the same call invalidate the whole signature.
  for (const row of examples) {
    if (![...row.args, row.expected].every((v) => value.safeParse(v).success)) {
      rejected.push({ line: row.line, reason: 'DOMAIN' })
      continue
    }
    const key = JSON.stringify([row.method, row.args.map(typeOf)])
    if (!candidates.has(key)) candidates.set(key, [])
    candidates.get(key)!.push(row)
  }
  const groups = []
  for (const items of candidates.values()) {
    const { method, args, expected } = items[0]!
    const types = args.map(typeOf),
      result = typeOf(expected)
    const unique = new Map<string, Example>()
    let conflict = false
    for (const item of items) {
      const key = JSON.stringify(item.args)
      const prior = unique.get(key)
      if (typeOf(item.expected) !== result || (prior && prior.expected !== item.expected))
        conflict = true
      else if (prior) rejected.push({ line: item.line, reason: 'DUPLICATE' })
      else unique.set(key, item)
    }
    const rows = [...unique.values()].map(({ method: _, ...row }) => row)
    if (conflict || rows.length < 2 || rows.length > maxRows) {
      rejected.push({
        line: items[0]!.line,
        reason: conflict ? 'CONFLICT' : rows.length < 2 ? 'INSUFFICIENT' : 'ROW_LIMIT',
      })
      continue
    }
    const id = fingerprint([sourceDigest, method, types, result, rows])
    groups.push({
      method,
      types,
      result,
      id,
      examples: rows.length,
      lines: rows.map((x) => x.line),
      answerLines: rows.map((x) => x.answerLine),
      rows,
    })
  }
  return {
    sourceDigest,
    blocks,
    examples: examples.length,
    groups,
    rejected: rejected.sort((a, b) => a.line - b.line),
    authorization: 'none' as const,
  }
}

export async function documentedExamples(file: string) {
  const { source, grant } = await snapshot(file)
  return collect(source, grant.sourceDigest)
}

export async function inspectJsdoc(file: string, show = false) {
  const report = await documentedExamples(file)
  if (show) return report
  return { ...report, groups: report.groups.map(({ rows: _, ...g }) => g) }
}

const checks = z
  .array(z.strictObject({ args: z.array(value).min(1).max(3), expected: value }))
  .min(1)
  .max(3)
const plan = z.strictObject({
  version: z.literal(1),
  tools: z
    .array(
      z.strictObject({
        name: identifier,
        group: digest,
        checks,
      }),
    )
    .min(1)
    .max(48),
})
type Row = { args: Value[]; expected: Value }
type Selection = {
  name: string
  group: ReturnType<typeof collect>['groups'][number]
  checks: Row[]
}
const view = (g: Selection['group']) => ({
  method: g.method,
  group: g.id,
  types: g.types,
  result: g.result,
  lines: g.lines,
  answerLines: g.answerLines,
  training: g.examples,
})
const distinct = (values: string[]) => new Set(values).size === values.length

export async function prepareJsdoc(file: string, pin: string, approved: string[], raw: unknown) {
  const parsed = plan.safeParse(raw)
  if (!parsed.success) throw new Error('JSDOC_PLAN')
  const { tools } = parsed.data
  const { source, grant } = await snapshot(file)
  const { sourceDigest } = grant
  if (sourceDigest !== pin) throw new Error('JSDOC_CHANGED')
  if (!distinct(tools.map((t) => t.name.toLowerCase())) || !distinct(tools.map((t) => t.group)))
    throw new Error('JSDOC_PLAN')
  const { groups } = collect(source, sourceDigest)
  const chosen = tools.map(({ name, group: id, checks }): Selection => {
    const group = groups.find((g) => g.id === id)
    if (!group) throw new Error('JSDOC_GROUP')
    if (
      !distinct([...group.rows, ...checks].map((r) => JSON.stringify(r.args))) ||
      checks.some(
        (row) => !same(row.args.map(typeOf), group.types) || typeOf(row.expected) !== group.result,
      )
    )
      throw new Error('JSDOC_CHECK')
    return { name, group, checks }
  })
  const methods = new Set(chosen.map((t) => t.group.method))
  if (!same(new Set(approved), methods)) throw new Error('JSDOC_APPROVAL')
  const training = chosen.flatMap(({ group }) =>
    group.rows.map((r) => ({ method: group.method, ...r })),
  )
  const heldOut = chosen.flatMap(({ group, checks }) =>
    checks.map((r) => ({ method: group.method, ...r })),
  )
  if (training.length + heldOut.length > 256) throw new Error('JSDOC_LIMIT')
  const engine = await engineDigest()
  return {
    names: tools.map((t) => t.name),
    async learn() {
      await checkSource(grant)
      const verify = async (rows: typeof heldOut, reason: string) => {
        const answers = await execute(
          source,
          rows.map(({ method, args }) => ({ method, args })),
        )
        if (!answers.every((v, i) => v === rows[i]!.expected)) throw new Error(reason)
      }
      await verify(training, 'JSDOC_TRAINING_FAILED')
      await verify(heldOut, 'JSDOC_HOLDOUT_FAILED')
      await verify([...heldOut].reverse(), 'JSDOC_REPLAY_FAILED')
      await checkSource(grant)
      if (engine !== (await engineDigest())) throw new Error('JSDOC_CHANGED')
      const declarations = chosen.map(({ name, group, checks }) => ({
        name,
        origin: 'file:jsdoc',
        path: '/' + name,
        contract: jsdocContract.parse({
          provider: 'jsdoc',
          ...view(group),
          sourceDigest,
          engineDigest: engine,
          version: process.versions.node,
          heldOut: checks.length,
          checksDigest: fingerprint(checks),
          inputs: group.types.map((type, i) => attribute('arg' + (i + 1), type)),
          outputs: [attribute('result', group.result)],
        }),
      }))
      return {
        declarations,
        report: {
          sourceDigest,
          verified: chosen.length,
          authorization: 'none',
          tools: chosen.map(({ name, group, checks }) => ({
            name,
            ...view(group),
            heldOut: checks.length,
          })),
        },
      }
    },
  }
}

export async function runJsdoc(
  contract: JsdocContract,
  input: Record<string, string>,
  sources: ReadonlyMap<string, JsdocSource>,
) {
  const { ExecutionFailure } = await import('../browser.js')
  try {
    const c = jsdocContract.parse(contract)
    const grant = sources.get(c.sourceDigest)
    if (!grant || c.version !== process.versions.node || c.engineDigest !== (await engineDigest()))
      throw new Error('JSDOC_CHANGED')
    if (Object.keys(input).length !== c.types.length) throw new Error('JSDOC_INPUT')
    const args = c.types.map((type, i) => {
      const v = decode(type, input['arg' + (i + 1)]!)
      if (v === undefined) throw new Error('JSDOC_INPUT')
      return v
    })
    const source = await checkSource(grant)
    const group = collect(source, c.sourceDigest).groups.find((g) => g.id === c.group)
    if (
      !group ||
      Object.entries(view(group)).some(([k, v]) => !same(c[k as keyof JsdocContract], v))
    )
      throw new Error('JSDOC_CHANGED')
    // Recheck every documented witness before returning the fresh result.
    const values = await execute(source, [
      ...group.rows.map((r) => ({ method: c.method, args: r.args })),
      { method: c.method, args },
    ])
    const out = values.pop()!
    if (typeOf(out) !== c.result || values.some((v, i) => v !== group.rows[i]!.expected))
      throw new Error('JSDOC_RESULT')
    await checkSource(grant)
    return { result: String(out) }
  } catch (e) {
    throw new ExecutionFailure(
      e instanceof Error && /^JSDOC_[A-Z_]+$/.test(e.message) ? e.message : 'JSDOC_FAILED',
    )
  }
}
