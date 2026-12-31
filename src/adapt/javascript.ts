import { documentedExamples, prepareJsdoc } from '../jsdoc/index.js'
import { decode } from '../jsdoc/contract.js'
import { learned } from '../capability.js'
import type { Slot, Target } from './lesson.js'

function orders(keys: string[]): string[][] {
  return keys.length
    ? keys.flatMap((k) => orders(keys.filter((v) => v !== k)).map((rest) => [k, ...rest]))
    : [[]]
}

// Use only documented literal examples to resolve the method, types and
// argument order. A check that repeats any documented input is not independent.
export async function javascript({ address, candidates }: Target, slot: Slot) {
  const doc = await documentedExamples(address)
  const keys = Object.keys(slot.examples[0]!.input).sort()
  if (keys.length > 3 || Object.keys(slot.examples[0]!.output).length !== 1)
    throw new Error('ADAPT_JSDOC_SHAPE')
  const documented = slot.examples.length === 1
  // Without external training examples, only the argument names may
  // identify positions. Never test a permutation against the check.
  if (documented && keys.length > 1 && keys.some((k, i) => k !== 'arg' + (i + 1)))
    throw new Error('ADAPT_JSDOC_ORDER')
  const matches = []
  for (const group of doc.groups) {
    if (
      group.types.length !== keys.length ||
      (candidates.length && !candidates.includes(group.method))
    )
      continue
    for (const order of documented ? [keys] : orders(keys)) {
      if (
        slot.examples
          .slice(0, -1)
          .every((e) =>
            group.rows.some(
              (row) =>
                String(row.expected) === Object.values(e.output)[0] &&
                order.every((key, i) => String(row.args[i]) === e.input[key]),
            ),
          )
      )
        matches.push({
          method: group.method,
          id: group.id,
          lines: group.lines,
          documented: group.examples,
          types: group.types,
          result: group.result,
          order,
        })
    }
  }
  if (!matches.length) throw new Error('ADAPT_JSDOC_NO_MATCH')
  const match = matches[0]!
  if (matches.length !== 1 || candidates.length > 1) throw new Error('ADAPT_JSDOC_AMBIGUOUS')
  const last = slot.examples.at(-1)!
  const checks = [
    {
      args: match.order.map((k, i) => decode(match.types[i]!, last.input[k]!)),
      expected: decode(match.result, Object.values(last.output)[0]!),
    },
  ]
  const plan = await prepareJsdoc(address, doc.sourceDigest, [match.method], {
    version: 1,
    tools: [{ name: slot.name, group: match.id, checks }],
  })
  return {
    summary: { provider: 'jsdoc' as const, sourceDigest: doc.sourceDigest, ...match },
    async teach() {
      return learned((await plan.learn()).declarations[0]!)
    },
  }
}
