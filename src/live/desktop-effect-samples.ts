import { taskString } from './local.js'
import { ensureDesktop as check, type DesktopControl } from './desktop-host.js'

export function effectSamples(field: DesktopControl): string[] {
  check(field?.disabled === false && field.selected === undefined, 'EFFECT_SCOPE')
  const { kind, value, min, max } = field
  if (kind === 'text' || kind === 'multiline') {
    check(value === '' && min === undefined && max === undefined, 'EFFECT_SCOPE')
    return kind === 'text'
      ? ['blue River trail', 'Copper hill lane', 'silver Lake road']
      : [
          'blue River\ncopper Hill\nSilver Leaf',
          'quiet Valley\nAmber dawn',
          'pine Street\nLake view\nmoon Garden',
        ]
  }

  // Some accessibility bridges display an integer as e.g. "12.0".
  check(
    kind === 'range' &&
      min !== undefined &&
      Number.isSafeInteger(min) &&
      max !== undefined &&
      Number.isSafeInteger(max) &&
      typeof value === 'string' &&
      /^-?(?:0|[1-9][0-9]*)(?:\.0+)?$/.test(value),
    'EFFECT_SCOPE',
  )
  const current = Number(value)
  check(Number.isSafeInteger(current) && min <= current && current <= max, 'EFFECT_SCOPE')

  // Index the interior integers with the current value removed. The span of
  // two safe integer endpoints can exceed Number.MAX_SAFE_INTEGER.
  const skip = min < current && current < max
  const first = BigInt(min) + 1n
  const count = BigInt(max) - first - (skip ? 1n : 0n)
  check(count >= 3n, 'EFFECT_SCOPE')
  return [1n, 2n, 3n].map((i) => {
    const n = first + (i * count) / 4n
    return String(skip && n >= current ? n + 1n : n)
  })
}

// JSON Schema numeric bounds do not apply to strings. Encode the exact
// interval so a client can validate a later step before making any edits.
function unsigned(low: number, high: number) {
  const choice = (parts: string[]) =>
    parts.length === 1 ? parts[0]! : '(?:' + parts.join('|') + ')'
  const digits = (n: number) => (n === 0 ? '' : n === 1 ? '[0-9]' : '[0-9]{' + n + '}')
  // Equal-width endpoints have at most two partially covered prefixes.
  function width(a: string, b: string): string {
    if (a === b) return a
    const len = a.length - 1
    const lo = Number(a[0]),
      hi = Number(b[0])
    const rest = a.slice(1),
      end = b.slice(1)
    if (lo === hi) return lo + width(rest, end)
    const partialLow = rest !== '0'.repeat(len)
    const partialHigh = end !== '9'.repeat(len)
    const start = lo + Number(partialLow),
      stop = hi - Number(partialHigh)
    const parts = []
    if (partialLow) parts.push(lo + width(rest, '9'.repeat(len)))
    if (start <= stop)
      parts.push((start === stop ? String(start) : '[' + start + '-' + stop + ']') + digits(len))
    if (partialHigh) parts.push(hi + width('0'.repeat(len), end))
    return choice(parts)
  }
  const a = String(low),
    b = String(high)
  const parts = []
  for (let n = a.length; n <= b.length; n++)
    parts.push(
      width(n === a.length ? a : '1' + '0'.repeat(n - 1), n === b.length ? b : '9'.repeat(n)),
    )
  return choice(parts)
}

export function effectArgument(field: DesktopControl) {
  if (field.kind === 'text') return taskString.regex(/^[^\p{Cc}\u2028\u2029]+$/u)
  if (field.kind === 'multiline') return taskString
  const { min, max } = field
  check(
    field.kind === 'range' &&
      min !== undefined &&
      max !== undefined &&
      Number.isSafeInteger(min) &&
      Number.isSafeInteger(max) &&
      min < max,
    'EFFECT_SCOPE',
  )
  const options = []
  if (min < 0) options.push('-' + unsigned(Math.max(1, -max), -min))
  if (max >= 0) options.push(unsigned(Math.max(0, min), max))
  return taskString
    .max(17)
    .regex(new RegExp('^(?:' + options.join('|') + ')$'))
    .refine((s) => Number.isSafeInteger(Number(s)) && Number(s) >= min && Number(s) <= max)
    .describe('Integer string within ' + min + ' to ' + max)
}
