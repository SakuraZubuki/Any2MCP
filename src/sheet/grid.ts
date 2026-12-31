import { createHash } from 'node:crypto'
import { letter, parseFormula, render, evaluate, result, requireSheet, operand } from './formula.js'
export const digest = (v: unknown) =>
  createHash('sha256')
    .update(Buffer.isBuffer(v) ? v : JSON.stringify(v))
    .digest('hex')

export type Template = {
  headers: string[]
  rows: { cells: ({ value: string } | { formula: string; cache?: string })[] }[]
}
export type Column = { formula?: ReturnType<typeof parseFormula>; leaves: number[] }
export type Row = { values: string[]; formulas: (ReturnType<typeof parseFormula> | undefined)[] }
export type Program = {
  columns: Column[]
  inputs: number[]
  outputs: number[]
  graphDigest: string
}

export function program(t: Template): Program {
  const width = t.headers.length
  requireSheet(width >= 2 && width <= 16 && t.rows.length && t.rows.length <= 32, 'SIZE')
  const columns: Column[] = t.rows[0]!.cells.map((c) => ({
    formula: 'formula' in c ? parseFormula(c.formula, 2, width) : undefined,
    leaves: [],
  }))
  const inputs: number[] = [],
    outputs: number[] = []
  columns.forEach((c, i) => (c.formula ? outputs : inputs).push(i))
  requireSheet(
    inputs.length > 0 && inputs.length <= 6 && outputs.length > 0 && outputs.length <= 10,
    'SIZE',
  )
  for (const [r, row] of t.rows.entries()) {
    requireSheet(row.cells.length === width, 'SIZE')
    row.cells.forEach((c, i) => {
      const expected = columns[i]!.formula
      if ('value' in c) requireSheet(!expected && operand.safeParse(c.value).success, 'LAYOUT')
      else
        requireSheet(
          expected &&
            JSON.stringify(parseFormula(c.formula, r + 2, width)) === JSON.stringify(expected),
          'LAYOUT',
        )
    })
  }
  const stack = new Set<number>(),
    complete = new Set<number>()
  const visit = (i: number): number[] => {
    const c = columns[i]!
    if (complete.has(i)) return c.leaves
    requireSheet(!stack.has(i), 'CYCLE')
    stack.add(i)
    c.leaves = c.formula ? [...new Set(c.formula.refs.flatMap(visit))].sort((a, b) => a - b) : [i]
    stack.delete(i)
    complete.add(i)
    return c.leaves
  }
  columns.forEach((_, i) => visit(i))
  return { inputs, outputs, columns, graphDigest: digest(columns) }
}

export function calculate(p: Program, inputs: Map<number, string>, outputs: number[]): Row {
  const values = new Map<number, bigint>()
  const read = (i: number): bigint => {
    if (values.has(i)) return values.get(i)!
    const f = p.columns[i]!.formula
    const v = f ? evaluate(f.expr, read) : BigInt(operand.parse(inputs.get(i)))
    values.set(i, v)
    return v
  }
  function compute(i: number) {
    if (values.has(i)) return
    const col = p.columns[i]!
    col.formula?.refs.forEach(compute)
    read(i)
  }
  outputs.forEach(compute)
  // Only the dependency closure is materialised, including both arms of IF.
  return {
    values: p.columns.map((_, i) => String(values.get(i) ?? 0n)),
    formulas: p.columns.map((c, i) => (values.has(i) ? c.formula : undefined)),
  }
}
export function original(p: Program, t: Template) {
  const conflicts: { column: string; row: number }[] = []
  let cached = 0
  const rows = t.rows.map(({ cells }, i) => {
    const inputs = new Map<number, string>()
    cells.forEach((c, j) => {
      if ('value' in c) inputs.set(j, c.value)
    })
    const row = calculate(p, inputs, p.outputs)
    cells.forEach((c, j) => {
      if ('cache' in c && c.cache !== undefined) {
        cached++
        if (row.values[j] !== c.cache) conflicts.push({ column: letter(j), row: i + 2 })
      }
    })
    return row
  })
  return { rows, cached, conflicts }
}

export function sheetBatch(rows: readonly Row[]) {
  requireSheet(rows.length && rows.length <= 48, 'BATCH')
  const width = rows[0]!.values.length
  requireSheet(width >= 2 && width <= 16, 'BATCH')
  const data = rows
    .map(({ values, formulas }, i) => {
      requireSheet(values.length === width && formulas.length === width, 'BATCH')
      return (
        '<table:table-row>' +
        values
          .map((v, j) => {
            const f = formulas[j]
            if (!f)
              return (
                '<table:table-cell office:value-type="float" office:value="' +
                operand.parse(v) +
                '"/>'
              )
            const code = render(f.expr, i + 1)
              .replaceAll('<', '&lt;')
              .replaceAll('>', '&gt;')
            requireSheet(/^[A-Z0-9.()=+*/;[\]&a-z-]+$/.test(code))
            return '<table:table-cell table:formula="of:=' + code + '"/>'
          })
          .join('') +
        '</table:table-row>'
      )
    })
    .join('')
  return (
    '<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.spreadsheet"><office:body><office:spreadsheet><table:table table:name="Checks">' +
    data +
    '</table:table></office:spreadsheet></office:body></office:document>'
  )
}
export function checkedSheet(rows: readonly Row[], text: string) {
  requireSheet(text.endsWith('\n') && text.length <= 16384, 'RESULT')
  const lines = text.slice(0, -1).split('\n')
  requireSheet(lines.length === rows.length, 'RESULT')
  return rows.map(({ values }, i) => {
    const cells = lines[i]!.split(',')
    requireSheet(cells.length === values.length, 'RESULT')
    return cells.map((s, j) => {
      requireSheet(result.safeParse(values[j]).success && s === '"' + values[j] + '"', 'RESULT')
      return s.slice(1, -1)
    })
  })
}
