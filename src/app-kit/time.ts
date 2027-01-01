import { z } from 'zod'
import { check } from './contract.js'
import type { Fields, Mapping, Recipe } from './recording.js'

const timestamp = z.iso.datetime({ precision: 0 })
export const timeWindow = z
  .strictObject({
    from: timestamp,
    until: timestamp,
    rejectOverlap: z
      .literal(true)
      .optional()
      .describe(
        'Reject intersecting intervals across the entire reviewed query. Demonstrate on an empty collection.',
      ),
  })
  .describe(
    'Opt into UTC conversions for one utc field and optionally one minutes field. Confirm the list query covers this whole interval. From is inclusive and until exclusive for starts.',
  )
type Values = Record<string, string>
type Window = z.infer<typeof timeWindow>
type Format = 'iso' | 'compact' | 'utc-minute' | 'utc-second' | 'unix-seconds' | 'unix-milliseconds'
export type Rule = { format: Format; after?: string }
export type Projection = { field: string; transform?: Rule }

function iso(ms: number) {
  if (!Number.isFinite(ms) || Math.abs(ms) > 8640000000000000) return
  const value = new Date(ms).toISOString().replace('.000Z', 'Z')
  return value.length === 20 ? value : undefined
}
function instant(value: string) {
  if (!timestamp.safeParse(value).success) return NaN
  const ms = Date.parse(value)
  return iso(ms) === value ? ms : NaN
}
function format(ms: number, style: Format) {
  const value = iso(ms)
  if (value === undefined) return
  switch (style) {
    case 'unix-seconds':
      return ms / 1000
    case 'unix-milliseconds':
      return ms
    case 'iso':
      return value
    case 'compact':
      return value.replace(/[-:]/g, '')
    case 'utc-minute':
      return ms % 60000 === 0 ? value.slice(0, 16).replace('T', ' ') : undefined
    case 'utc-second':
      return value.slice(0, 19).replace('T', ' ')
  }
}
function parse(raw: unknown, style: Format) {
  if (style === 'unix-seconds' || style === 'unix-milliseconds') {
    check(typeof raw === 'number' && Number.isSafeInteger(raw), 'TIME_READBACK')
    const ms = style === 'unix-seconds' ? raw * 1000 : raw
    check(Number.isSafeInteger(ms) && ms % 1000 === 0 && format(ms, style) === raw, 'TIME_READBACK')
    return ms
  }
  check(typeof raw === 'string', 'TIME_READBACK')
  let text = raw
  if (style === 'compact')
    text = raw.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z')
  if (style === 'utc-minute' || style === 'utc-second')
    text = raw.replace(' ', 'T') + (style === 'utc-minute' ? ':00Z' : 'Z')
  const ms = instant(text)
  check(Number.isFinite(ms) && format(ms, style) === raw, 'TIME_READBACK')
  return ms
}

// Numeric epochs are JSON observations only. Never guess a unit from the number of digits.
// A duration can appear as the end of an interval, never as a second start.
export function projections(
  fields: Fields,
  window: Window | undefined,
  channel: 'argument' | 'readback',
) {
  const result: Projection[] = Object.keys(fields)
    .sort()
    .map((field) => ({ field }))
  if (!window) return result
  const { start, duration } = timeFields(fields, window)
  const formats: Format[] = ['iso', 'compact', 'utc-minute', 'utc-second']
  if (channel === 'readback') formats.push('unix-seconds', 'unix-milliseconds')
  for (const format of formats) {
    if (format !== 'iso') result.push({ field: start, transform: { format } })
    if (duration) result.push({ field: duration, transform: { format, after: start } })
  }
  return result
}
export function encode({ field, transform }: Projection, args: Values) {
  if (!transform) return args[field]
  const { format: style, after } = transform
  const ms = instant(args[after ?? field]!)
  return format(after ? ms + Number(args[field]) * 60000 : ms, style)
}
export function witnesses(fields: Fields, window: Window | undefined, args: Values) {
  const values = new Map<string | number, Set<string>>()
  for (const p of projections(fields, window, 'readback')) {
    const value = encode(p, args)
    if (value === undefined) continue
    const names = values.get(value) ?? new Set<string>()
    values.set(value, names.add(p.field))
  }
  return values
}

// Normalize only columns supported by the observed mapping. The input to
// this function is a fresh application row, never the requested arguments.
export function normalized(mapping: Mapping, row: Record<string, unknown>) {
  if (!mapping.readAs) return row
  const result = { ...row }
  for (const [name, rule] of Object.entries(mapping.readAs)) {
    if (rule.after) continue
    const key = mapping.columns[name]!
    result[key] = iso(parse(row[key], rule.format))!
  }
  for (const [name, rule] of Object.entries(mapping.readAs)) {
    if (!rule.after) continue
    const key = mapping.columns[name]!
    const start = parse(result[mapping.columns[rule.after]!], 'iso')
    const minutes = (parse(row[key], rule.format) - start) / 60000
    check(Number.isInteger(minutes) && minutes > 0, 'TIME_READBACK')
    result[key] = String(minutes)
  }
  return result
}

function timeFields(fields: Fields, window: Window) {
  const names = Object.keys(fields)
  const starts = names.filter((n) => fields[n] === 'utc')
  const durations = names.filter((n) => fields[n] === 'minutes')
  check(
    starts.length === 1 &&
      durations.length <= 1 &&
      (!window.rejectOverlap || durations.length === 1) &&
      instant(window.from) < instant(window.until),
    'TIME_WINDOW',
  )
  return { start: starts[0]!, duration: durations[0] }
}
export type Interval = { startAt: string; endAt?: string }
function interval(fields: Fields, window: Window, values: Values) {
  const { start, duration } = timeFields(fields, window)
  const startAt = values[start]!
  const begin = instant(startAt)
  check(Number.isFinite(begin), 'TIME_READBACK')
  if (!duration) return { startAt }
  const count = Number(values[duration])
  check(
    Number.isSafeInteger(count) && count > 0 && String(count) === values[duration],
    'TIME_READBACK',
  )
  const endAt = iso(begin + count * 60000)
  check(endAt, 'TIME_READBACK')
  return { startAt, endAt }
}
export const overlaps = (a: Interval, b: Interval) =>
  !!(a.endAt && b.endAt && a.startAt < b.endAt && b.startAt < a.endAt)
function covered(window: Window, range: Interval) {
  return (
    range.startAt >= window.from &&
    range.startAt < window.until &&
    (!range.endAt || range.endAt <= window.until)
  )
}
export function timeOf(r: Recipe, values: Values, mapping?: Mapping) {
  if (!r.timeWindow) return
  const range = interval(r.action.fields, r.timeWindow, values)
  check(covered(r.timeWindow, range), 'TIME_WINDOW')
  if (mapping) {
    for (const token of mapping.argv)
      if (typeof token !== 'string')
        check(typeof encode(token, values) === 'string', 'TIME_PRECISION')
    for (const [field, transform] of Object.entries(mapping.readAs ?? {}))
      check(encode({ field, transform }, values) !== undefined, 'TIME_PRECISION')
  }
  return range
}
export function observedTime(r: Recipe, mapping: Mapping, row: Record<string, unknown>) {
  if (!r.timeWindow) return
  const values = Object.fromEntries(
    Object.entries(mapping.columns).map(([field, column]) => [field, row[column]]),
  )
  return interval(r.action.fields, r.timeWindow, values as Values)
}
export function inWindow(r: Recipe, mapping: Mapping, row: Record<string, unknown>) {
  const range = observedTime(r, mapping, row)
  return !range || covered(r.timeWindow!, range)
}
