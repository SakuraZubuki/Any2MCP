import { isDeepStrictEqual as same } from 'node:util'
import { identifier } from '../primitives.js'
import { ensureDesktop as check } from './desktop-host.js'
import { hash, type ChainSource } from './local.js'

type Target = NonNullable<ChainSource['plan']['target']>

export function inputSha256(input: Record<string, unknown>) {
  return hash(
    JSON.stringify(
      Object.keys(input)
        .sort()
        .map((k) => [k, input[k]]),
    ),
  )
}

// Reserve the receiving field for the independently observed result. Keep
// every other destination argument visible, even if both examples agree.
export function targetFields(first: string[], second: string[], field: string): Target {
  check(
    first.length >= 1 &&
      first.length <= 3 &&
      second.length >= 1 &&
      second.length <= 3 &&
      second.includes(field) &&
      new Set(first).size === first.length &&
      new Set(second).size === second.length &&
      [...first, ...second].every((k) => identifier.safeParse(k).success),
    'CHAIN_FIELDS',
  )
  const seen = new Set(first)
  const parameters: Record<string, string> = {}
  for (const key of [...second].sort()) {
    if (key === field) continue
    const base = 'then_' + key
    const alias =
      base.length <= 63 && !seen.has(base) ? base : base.slice(0, 50) + '_' + hash(key).slice(0, 12)
    check(!seen.has(alias), 'CHAIN_FIELDS')
    seen.add(alias)
    parameters[key] = alias
  }
  return { field, parameters }
}

export function mergeFields<T>(
  first: Record<string, T>,
  target: Target,
  extra: Record<string, T>,
): Record<string, T> {
  check(same(Object.keys(extra).sort(), Object.keys(target.parameters).sort()), 'CHAIN_FIELDS')
  const input = { ...first }
  for (const [key, alias] of Object.entries(target.parameters)) {
    check(!Object.hasOwn(input, alias), 'CHAIN_FIELDS')
    input[alias] = extra[key]!
  }
  return input
}

export function splitFields(args: Record<string, unknown>, target?: Target) {
  const first = { ...args }
  const other: Record<string, unknown> = {}
  for (const [key, alias] of Object.entries(target?.parameters ?? {})) {
    check(Object.hasOwn(first, alias), 'CHAIN_FIELDS')
    other[key] = first[alias]
    delete first[alias]
  }
  return { first, other }
}
