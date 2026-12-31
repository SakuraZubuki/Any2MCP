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
