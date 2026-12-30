import type { Example, Recipe } from './catalog.js'

function simpleLines(source: string) {
  return source.slice(0, -1).split('\n')
}
function grid(rows: string[], columns: number) {
  const result: string[] = []
  for (let i = 0; i < rows.length; i += columns) {
    const cells = rows.slice(i, i + columns)
    while (cells.length < columns) cells.push('')
    result.push(cells.join('\t'))
  }
  return result
}
function asTable(rows: string[]) {
  const table = rows.map((row) => row.split('\t'))
  const width = table[0]!.length
  if (width < 2 || table.some((row) => row.length !== width))
    throw new Error('Expected a rectangular TSV table with at least two columns')
  return table
}

// The program performs the transformation. Validate the entire result, including empty fields.
function expectedRows(recipe: Recipe, args: readonly string[], rows: string[]) {
  switch (recipe.lineCheck ?? recipe.operation) {
    case 'numeric':
      if (rows.some((row) => !/^-?\d{1,9}(?:\.\d{1,6})?$/.test(row)))
        throw new Error(
          'Expected one decimal per line with up to nine integer and six fractional digits',
        )
      return rows.slice().sort((a, b) => Number(a) - Number(b))
    case 'rev':
      return rows.map((row) => [...row].reverse().join(''))
    case 'nl':
      if (rows.some((row) => row.includes('\x1f'))) throw new Error('Unsupported line delimiter')
      return rows.map((row, i) => String(i + 1).padStart(4) + '\t' + row)
    case 'head':
      return rows.slice(0, Number(args[1]))
    case 'tail':
      return rows.slice(-Number(args[1]))
    case 'reverse':
      return rows.slice().reverse()
    case 'no_header':
      return rows.slice(1)
    case 'tsv_column': {
      const table = asTable(rows)
      const index = Number(args[1]) - 1
      if (index >= table[0]!.length) throw new Error('Column missing from TSV input')
      return table.map((row) => row[index]!)
    }
    case 'tsv_drop_first':
      return asTable(rows).map((row) => row.slice(1).join('\t'))
    case 'tsv_row':
    case 'tsv_grid':
      if (rows.some((row) => row.includes('\t')))
        throw new Error('Expected one cell per line without tabs')
      return grid(rows, recipe.operation === 'tsv_row' ? rows.length : args.length - 2)
    default:
      throw new Error('Unknown line contract')
  }
}

export function records(recipe: Recipe, example: Example, input: string) {
  const normalized = input.replace(/\r\n/g, '\n')
  if (normalized.includes('\r')) throw new Error('Use LF or CRLF line breaks')
  const stdin = normalized.endsWith('\n') ? normalized : normalized + '\n'
  if (recipe.result === 'wrap') {
    if (/[\x01-\x08\x0b-\x1f\x7f]/.test(stdin)) throw new Error('Unsupported display controls')
    return { stdin }
  }
  const expected = expectedRows(recipe, example.args, simpleLines(stdin))
  return { stdin, expected: expected.length ? expected.join('\n') + '\n' : '' }
}

export function checkWrap(input: string, output: string, width: number) {
  // Each source line must reappear in order. Only added line breaks are permitted.
  if (!output.endsWith('\n')) throw new Error('Incomplete wrapped text')
  const lines = simpleLines(output)
  let index = 0
  for (const row of simpleLines(input)) {
    let joined = ''
    do {
      const current = lines[index++]
      if (current === undefined || (!current && row)) throw new Error('Inconsistent wrapped lines')
      if (/^[ -~]+$/.test(current) && current.length > width)
        throw new Error('Line exceeds selected width')
      joined += current
    } while (joined.length < row.length)
    if (joined !== row) throw new Error('Wrapping changed text')
  }
  if (index !== lines.length) throw new Error('Unexpected extra rows')
}
