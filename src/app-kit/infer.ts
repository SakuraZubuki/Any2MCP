import { isDeepStrictEqual as same } from 'node:util'
import { identifier } from '../primitives.js'
import { check } from './contract.js'
import type { Fields, Mapping, Sample } from './recording.js'

const prefix = /^(?:--[A-Za-z][A-Za-z0-9_-]*=|[A-Za-z][A-Za-z0-9_-]*:)?$/
const safe = (name: string) => identifier.safeParse(name).success

function accepts(names: string[], args: Sample['args']) {
  return (
    Object.keys(args).length === names.length &&
    names.every(
      (name) =>
        Object.hasOwn(args, name) && typeof args[name] === 'string' && args[name]!.length > 0,
    )
  )
}

export function render(mapping: Mapping, args: Sample['args']): string[] {
  const names = Object.keys(mapping.columns)
  check(accepts(names, args), 'INPUT')
  const unused = new Set(names)
  const argv = mapping.argv.map((token) => {
    if (typeof token === 'string') return token
    check(unused.delete(token.field) && safe(token.field) && prefix.test(token.prefix), 'ARGV')
    return token.prefix + args[token.field]!
  })
  check(!unused.size, 'ARGV')
  return argv
}

type Command = Pick<Sample, 'args' | 'argv'>
export function inferArguments(fields: Fields, examples: Command[]): Mapping['argv'] {
  check(examples.length >= 3 && examples.length <= 12, 'EXAMPLES')
  const names = Object.keys(fields).sort()
  check(names.length > 0 && names.length <= 12 && names.every(safe), 'FIELDS')
  const train = examples.slice(0, -1)
  const first = train[0]!
  const seen = new Set<string>()
  function distinct({ args }: Command) {
    const key = JSON.stringify(names.map((name) => args[name]))
    check(!seen.has(key), 'REPEATED_DEMO')
    seen.add(key)
  }
  for (const sample of train) {
    check(accepts(names, sample.args), 'FIELDS')
    check(sample.argv.length === first.argv.length, 'ARGV')
    distinct(sample)
  }
  check(
    names.every((name) => train.some((s) => s.args[name] !== first.args[name])),
    'NO_UNIQUE_BINDING',
  )

  // A changing position must be explained in full by one field. Consider all
  // fields at every position, even ones already used in an earlier token.
  const used = new Set<string>()
  const argv = first.argv.map((token, i) => {
    if (train.every((s) => s.argv[i] === token)) return token
    const matches = names.flatMap((field) => {
      const value = first.args[field]!
      if (!token.endsWith(value)) return []
      const fixed = token.slice(0, -value.length)
      return prefix.test(fixed) && train.every((s) => s.argv[i] === fixed + s.args[field])
        ? [{ field, prefix: fixed }]
        : []
    })
    const match = matches[0]
    check(match && matches.length === 1 && !used.has(match.field), 'ARGV')
    used.add(match.field)
    return match
  })
  check(used.size === names.length, 'NO_UNIQUE_BINDING')

  const last = examples.at(-1)!
  check(accepts(names, last.args), 'HOLDOUT')
  distinct(last)
  check(
    same(
      argv.map((t) => (typeof t === 'string' ? t : t.prefix + last.args[t.field])),
      last.argv,
    ),
    'HOLDOUT',
  )
  return argv
}

export function infer(fields: Fields, examples: Sample[], idField: string): Mapping {
  const argv = inferArguments(fields, examples)
  check(safe(idField), 'FIELDS')
  const train = examples.slice(0, -1)
  const first = train[0]!
  const names = Object.keys(fields).sort()
  // IDs and unrelated metadata may vary independently. Only exact, own
  // top-level string values can witness the learned fields.
  const keys = Object.keys(first.added).filter((key) => key !== idField)
  const columns: Mapping['columns'] = {}
  for (const name of names) {
    const matches = keys.filter((key) =>
      train.every((s) => Object.hasOwn(s.added, key) && s.added[key] === s.args[name]),
    )
    const key = matches[0]
    check(key && matches.length === 1 && safe(key), 'COLUMN')
    columns[name] = key
  }
  const mapping = { argv, columns }
  const last = examples.at(-1)!
  check(
    Object.entries(columns).every(
      ([name, key]) => Object.hasOwn(last.added, key) && last.added[key] === last.args[name],
    ),
    'HOLDOUT',
  )
  return mapping
}
