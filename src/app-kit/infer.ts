import { identifier } from '../primitives.js'
import { check } from './contract.js'
import { encode, projections, normalized } from './time.js'
import type { FileInputs, Fields, Mapping, Sample, Recipe } from './recording.js'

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
    const value = encode(token, args)
    check(typeof value === 'string', 'TIME_PRECISION')
    if (token.files) {
      check(!token.transform && token.files.names.includes(value), 'INPUT')
      return token.prefix + token.files.directory + '/' + value
    }
    return token.prefix + value
  })
  check(!unused.size, 'ARGV')
  return argv
}

type Command = Pick<Sample, 'args' | 'argv'>
export function inferArguments(
  fields: Fields,
  examples: Command[],
  window?: Recipe['timeWindow'],
  files?: FileInputs,
): Mapping['argv'] {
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
  const candidates = projections(fields, window, 'argument')
  const used = new Set<string>()
  const argv = first.argv.map((token, i) => {
    if (train.every((s) => s.argv[i] === token)) return token
    const matches = candidates.flatMap((p) => {
      const value = encode(p, first.args)
      if (typeof value !== 'string' || !token.endsWith(value)) return []
      const fixed = token.slice(0, -value.length)
      const directory = files ? files.directory + '/' : ''
      if (!fixed.endsWith(directory)) return []
      const option = fixed.slice(0, fixed.length - directory.length)
      return prefix.test(option) &&
        (!files || option === '' || option.startsWith('--')) &&
        train.every((s) => {
          const v = encode(p, s.args)
          return typeof v === 'string' && s.argv[i] === fixed + v
        })
        ? [{ ...p, prefix: option, ...(files && { files }) }]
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
    argv.length === last.argv.length &&
      argv.every((t, i) => {
        if (typeof t === 'string') return t === last.argv[i]
        const value = encode(t, last.args)
        const directory = t.files ? t.files.directory + '/' : ''
        return typeof value === 'string' && t.prefix + directory + value === last.argv[i]
      }),
    'HOLDOUT',
  )
  return argv
}

export function infer(
  fields: Fields,
  examples: Sample[],
  idField: string,
  window?: Recipe['timeWindow'],
  keyInput?: string,
  files?: FileInputs,
): Mapping {
  const argv = inferArguments(fields, examples, window, files)
  check(safe(idField), 'FIELDS')
  const train = examples.slice(0, -1)
  const first = train[0]!
  const names = Object.keys(fields).sort()
  // Infer readback independently. An argv transformation is not evidence of a column format.
  const keys = Object.keys(first.added)
  const columns: Mapping['columns'] = {}
  const candidates = projections(fields, window, 'readback')
  const readAs: NonNullable<Mapping['readAs']> = {}
  for (const name of names) {
    // Only the designated natural key may use the ID as evidence, and it must do so.
    const eligible = keys.filter((key) => (name === keyInput ? key === idField : key !== idField))
    const matches = candidates
      .filter((p) => p.field === name)
      .flatMap((p) =>
        eligible
          .filter((key) =>
            train.every((s) => {
              const value = encode(p, s.args)
              return value !== undefined && Object.hasOwn(s.added, key) && s.added[key] === value
            }),
          )
          .map((key) => ({ key, transform: p.transform })),
      )
    const match = matches[0]
    check(
      match &&
        matches.length === 1 &&
        safe(match.key) &&
        !Object.values(columns).includes(match.key),
      'COLUMN',
    )
    columns[name] = match.key
    if (match.transform) readAs[name] = match.transform
  }
  const mapping = { argv, columns, ...(Object.keys(readAs).length && { readAs }) }
  const last = examples.at(-1)!
  const observed = normalized(mapping, last.added)
  check(
    Object.entries(columns).every(
      ([name, key]) => Object.hasOwn(observed, key) && observed[key] === last.args[name],
    ),
    'HOLDOUT',
  )
  return mapping
}
