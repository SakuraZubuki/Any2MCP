import { z } from 'zod'

export const operand = z.string().regex(/^(?:0|-?[1-9]\d{0,5})$/)
export const result = z.string().regex(/^(?:0|-?[1-9]\d{0,11})$/)
export const letter = (i: number) => String.fromCharCode(65 + i)
export const index = (s: string) => s.charCodeAt(0) - 65
export function requireSheet(ok: unknown, reason = 'FORMULA'): asserts ok {
  if (!ok) throw new Error('SHEET_' + reason)
}

type Expr =
  | { kind: 'number'; decimal: string }
  | { kind: 'ref'; column: number }
  | { kind: 'op'; op: string; args: Expr[] }
const rounds = ['ROUND', 'ROUNDUP', 'ROUNDDOWN']
const aggregates = ['MIN', 'MAX', 'SUM']
const comparisons = ['<', '>', '<=', '>=', '=', '<>']
const op = (op: string, ...args: Expr[]): Expr => ({ kind: 'op', op, args })
const ref = (column: number): Expr => ({ kind: 'ref', column })

// Parse the entire formula. References are to one record, not addresses in
// any document available to the desktop application. No formula string or
// workbook metadata is passed through to the application.
export function parseFormula(source: string, row: number, width: number) {
  requireSheet(source.length > 0 && source.length <= 256 && /^[ -~]+$/.test(source))
  const tokens = source.toUpperCase().match(/\$?[A-Z]+[0-9]*|[0-9]+|>=|<=|<>|[^ ]/g) ?? []
  requireSheet(tokens.length > 0 && tokens.length <= 96)
  let pos = 0
  const peek = () => tokens[pos] ?? ''
  function take(s: string) {
    if (peek() !== s) return false
    pos++
    return true
  }
  const need = (s: string) => requireSheet(take(s))
  const refs = new Set<number>()
  function address(s: string) {
    const m = /^\$?([A-P])([1-9][0-9]?)$/.exec(s)
    requireSheet(m && Number(m[2]) === row, 'REFERENCE')
    const col = index(m[1]!)
    requireSheet(col < width, 'REFERENCE')
    refs.add(col)
    return col
  }
  function atom(): Expr {
    if (take('(')) {
      const e = sum()
      need(')')
      return e
    }
    if (take('-')) return op('NEG', atom())
    const s = peek()
    requireSheet(s)
    pos++
    if (/^(?:0|[1-9]\d{0,5})$/.test(s)) return { kind: 'number', decimal: s }
    if (!take('(')) return ref(address(s))
    if (s === 'IF') {
      const l = sum()
      const cmp = peek()
      requireSheet(comparisons.includes(cmp))
      pos++
      const r = sum()
      need(',')
      const yes = sum()
      need(',')
      const no = sum()
      need(')')
      return op('IF', op(cmp, l, r), yes, no)
    }
    if (rounds.includes(s)) {
      const x = sum()
      need(',')
      need('0')
      need(')')
      return op(s, x)
    }
    if (s === 'ABS') {
      const x = sum()
      need(')')
      return op(s, x)
    }
    requireSheet(aggregates.includes(s))
    const args: Expr[] = []
    do {
      const a = sum()
      if (take(':')) {
        requireSheet(a.kind === 'ref')
        const last = address(peek())
        pos++
        requireSheet(last >= a.column, 'REFERENCE')
        for (let j = a.column; j <= last; j++) {
          refs.add(j)
          args.push(ref(j))
        }
      } else args.push(a)
      requireSheet(args.length <= 16)
    } while (take(','))
    need(')')
    return op(s, ...args)
  }
  function product(): Expr {
    let a = atom()
    while (peek() === '*' || peek() === '/') {
      const name = peek()
      pos++
      a = op(name, a, atom())
    }
    return a
  }
  function sum(): Expr {
    let a = product()
    while (peek() === '+' || peek() === '-') {
      const name = peek()
      pos++
      a = op(name, a, product())
    }
    return a
  }
  const expr = sum()
  requireSheet(pos === tokens.length)
  return { expr, refs: [...refs].sort((a, b) => a - b) }
}

function bounded(n: bigint) {
  requireSheet(n >= -999999999999n && n <= 999999999999n, 'RANGE')
  return n
}
const abs = (n: bigint) => (n < 0n ? -n : n)
// Division must be integral, except directly inside an explicit round at
// zero decimal places. Ties round away from zero, with no binary floats.
export function evaluate(e: Expr, get: (column: number) => bigint): bigint {
  const visit = (node: Expr) => evaluate(node, get)
  if (e.kind === 'ref') return get(e.column)
  if (e.kind === 'number') return BigInt(e.decimal)
  const { op: name, args } = e
  const first = args[0]!
  if (rounds.includes(name)) {
    if (first.kind !== 'op' || first.op !== '/') return visit(first)
    const a = visit(first.args[0]!),
      b = visit(first.args[1]!)
    requireSheet(b !== 0n, 'DIVIDE')
    const n = a / b,
      rem = abs(a % b)
    if (!rem || name === 'ROUNDDOWN' || (name === 'ROUND' && rem * 2n < abs(b))) return n
    return bounded(n + (a < 0n === b < 0n ? 1n : -1n))
  }
  const a = visit(first)
  if (name === 'IF') return visit(args[a ? 1 : 2]!)
  if (name === 'NEG') return -a
  if (name === 'ABS') return abs(a)
  if (aggregates.includes(name))
    return args.slice(1).reduce((n, part) => {
      const m = visit(part)
      return name === 'SUM' ? bounded(n + m) : name === 'MIN' ? (n < m ? n : m) : n > m ? n : m
    }, a)
  const b = visit(args[1]!)
  switch (name) {
    case '+':
      return bounded(a + b)
    case '-':
      return bounded(a - b)
    case '*':
      return bounded(a * b)
    case '/':
      requireSheet(b !== 0n && a % b === 0n, 'DIVIDE')
      return a / b
    case '<':
      return BigInt(a < b)
    case '>':
      return BigInt(a > b)
    case '<=':
      return BigInt(a <= b)
    case '>=':
      return BigInt(a >= b)
    case '=':
      return BigInt(a === b)
    case '<>':
      return BigInt(a !== b)
    default:
      throw new Error('SHEET_FORMULA')
  }
}

// Emit OpenFormula tokens from the closed grammar only.
export function render(expr: Expr, row: number): string {
  if (expr.kind === 'ref') return '[.' + letter(expr.column) + row + ']'
  if (expr.kind === 'number') return operand.parse(expr.decimal)
  const { op: name, args } = expr
  const parts = args.map((a) => render(a, row))
  if (name === 'NEG') return '(-' + parts[0] + ')'
  if (rounds.includes(name)) return name + '(' + parts[0] + ';0)'
  if (aggregates.includes(name) || name === 'ABS' || name === 'IF')
    return name + '(' + parts.join(';') + ')'
  requireSheet(['+', '-', '*', '/', ...comparisons].includes(name))
  return '(' + parts[0] + name + parts[1] + ')'
}
