import { createHash } from 'node:crypto'
import { z } from 'zod'

export const calcDecimal = z
  .string()
  .max(9)
  .regex(/^-?(?:0|[1-9]\d{0,3})(?:\.\d{1,3})?$/)
  .refine((v) => !v.startsWith('-') || Number(v) !== 0)
export const input = (arity: number) =>
  arity === 1
    ? z.strictObject({ value: calcDecimal })
    : z.strictObject({ left: calcDecimal, right: calcDecimal })
export const sourceFilter = 'OpenDocument Spreadsheet Flat XML'
export const targetFilter = 'Text - txt - csv (StarCalc)'
export const exportFilter =
  'csv:' + targetFilter + ':44,34,76,1,,1033,false,false,false,false,false,0,false,false,false'
export const sandbox = '(version 1)(allow default)(deny network*)'

export type Recipe = Readonly<{
  operation: string
  arity: 1 | 2
  formula: string
  scale: number
  description: string
  reference: (a: bigint, b: bigint) => bigint
}>

function unary(
  operation: string,
  formula: string,
  scale: number,
  description: string,
  reference: Recipe['reference'],
): Recipe {
  return Object.freeze({ operation, arity: 1, formula, scale, description, reference })
}
function binary(
  operation: string,
  formula: string,
  scale: number,
  description: string,
  reference: Recipe['reference'],
): Recipe {
  return Object.freeze({ operation, arity: 2, formula, scale, description, reference })
}
const abs = (n: bigint) => (n < 0n ? -n : n)
const sign = (n: bigint) => (n < 0n ? -1n : n > 0n ? 1n : 0n)
// A and B store thousandths. C stores a scaled integer, including exact
// products of two seven-digit integers. Only fixed formulas enter FODS.
export const recipes: readonly Recipe[] = Object.freeze([
  unary('abs', 'ABS([.A#])', 3, 'Absolute value.', abs),
  unary(
    'round_up',
    '-INT(-[.A#]/1000)',
    0,
    'Round toward positive infinity to an integer. For example, -1.2 becomes -1.',
    (a) => (a > 0n ? (a + 999n) / 1000n : a / 1000n),
  ),
  unary('round_down', 'INT([.A#]/1000)', 0, 'Round toward negative infinity to an integer.', (a) =>
    a < 0n ? (a - 999n) / 1000n : a / 1000n,
  ),
  unary(
    'round',
    'ROUND([.A#]/1000;0)',
    0,
    'Nearest integer, rounding ties away from zero.',
    (a) => sign(a) * ((abs(a) + 500n) / 1000n),
  ),
  unary('truncate', 'TRUNC([.A#]/1000;0)', 0, 'Truncate toward zero.', (a) => a / 1000n),
  unary('sign', 'SIGN([.A#])', 0, 'Return -1, 0 or 1 according to the sign of the input.', sign),
  unary('square', '[.A#]*[.A#]', 6, 'Square the input.', (a) => a * a),
  unary('negate', '-[.A#]', 3, 'Reverse the sign.', (a) => -a),
  unary('double', '[.A#]*2', 3, 'Multiply by two.', (a) => a + a),
  unary('half', '[.A#]/2*10', 4, 'Divide by two.', (a) => a * 5n),
  binary('add', '[.A#]+[.B#]', 3, 'Add left and right.', (a, b) => a + b),
  binary('subtract', '[.A#]-[.B#]', 3, 'Subtract right from left.', (a, b) => a - b),
  binary('multiply', '[.A#]*[.B#]', 6, 'Multiply left and right.', (a, b) => a * b),
  binary(
    'mean',
    'AVERAGE([.A#];[.B#])*10',
    4,
    'Arithmetic mean of left and right.',
    (a, b) => (a + b) * 5n,
  ),
  binary('max', 'MAX([.A#];[.B#])', 3, 'Larger of left and right.', (a, b) => (a > b ? a : b)),
  binary('min', 'MIN([.A#];[.B#])', 3, 'Smaller of left and right.', (a, b) => (a < b ? a : b)),
])
export const samples = [
  ['-2.5', '3.125'],
  ['4.375', '-1.625'],
  ['-0.375', '0.625'],
] as const
const milli = (v: string) => {
  const [whole, frac = ''] = v.replace(/^-/, '').split('.')
  return BigInt(whole! + frac.padEnd(3, '0')) * (v.startsWith('-') ? -1n : 1n)
}
export function row(recipe: Recipe, a: string, b = '0') {
  if (
    !recipes.includes(recipe) ||
    !calcDecimal.safeParse(a).success ||
    !calcDecimal.safeParse(b).success
  )
    throw new Error('CALC_INPUT')
  return Object.freeze({ recipe, a: milli(a), b: recipe.arity === 1 ? 0n : milli(b) })
}
export type Row = ReturnType<typeof row>
export function sample(recipe: Recipe, i: 0 | 1 | 2) {
  return row(recipe, samples[i][0], samples[i][1])
}

const header =
  '<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.spreadsheet"><office:body><office:spreadsheet><table:table table:name="Numbers">'
const footer = '</table:table></office:spreadsheet></office:body></office:document>'
function cell(n: bigint) {
  if (typeof n !== 'bigint' || abs(n) > 9999999n) throw new Error('CALC_CELL')
  return '<table:table-cell office:value-type="float" office:value="' + n + '"/>'
}
export function document(rows: readonly Row[]) {
  if (!rows.length || rows.length > 32) throw new Error('CALC_ROWS')
  return (
    header +
    rows
      .map(({ recipe, a, b }, i) => {
        if (!recipes.includes(recipe)) throw new Error('CALC_FORMULA')
        const formula = recipe.formula.replaceAll('#', String(i + 1))
        return (
          '<table:table-row>' +
          cell(a) +
          cell(b) +
          '<table:table-cell table:formula="of:=' +
          formula +
          '"/></table:table-row>'
        )
      })
      .join('') +
    footer
  )
}
function display(value: bigint, scale: number) {
  if (!scale) return String(value)
  const digits = String(abs(value)).padStart(scale + 1, '0')
  const fraction = digits.slice(-scale).replace(/0+$/, '')
  return (value < 0n ? '-' : '') + digits.slice(0, -scale) + (fraction ? '.' + fraction : '')
}
export function formulaDigest(r: Recipe) {
  const rows = ([0, 1, 2] as const).map((i) => sample(r, i))
  const expected = rows.map(({ a, b }) => String(r.reference(a, b)))
  return createHash('sha256')
    .update(
      JSON.stringify([
        r.operation,
        r.arity,
        r.scale,
        sourceFilter,
        exportFilter,
        sandbox,
        document(rows),
        expected,
      ]),
    )
    .digest('hex')
}
export function checkedRows(rows: readonly Row[], text: string) {
  if (!text.endsWith('\n') || text.length > 8192) throw new Error('CALC_OUTPUT')
  const lines = text.slice(0, -1).split('\n')
  if (lines.length !== rows.length) throw new Error('CALC_OUTPUT')
  return rows.map(({ recipe, a, b }, i) => {
    const cells = /^"(-?\d{1,7})","(-?\d{1,7})","(-?(?:0|[1-9]\d{0,13}))"$/.exec(lines[i]!)
    if (!cells || cells[1] !== String(a) || cells[2] !== String(b)) return null
    const observed = BigInt(cells[3]!)
    return observed === recipe.reference(a, b) ? display(observed, recipe.scale) : null
  })
}
