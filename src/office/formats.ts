const csv = 'Text - txt - csv (StarCalc)'
const writer = 'Text (encoded)'

export const recipes = [
  {
    operation: 'text_to_html',
    module: 'writer',
    source: writer,
    target: 'HTML (StarWriter)',
    format: 'html',
    description: 'Export plain lines to a checked HTML preformatted fragment in text.',
  },
  {
    operation: 'text_statistics',
    module: 'writer',
    source: writer,
    target: 'OpenDocument Text Flat XML',
    format: 'fodt',
    description:
      'Count paragraphs, words, characters, nonWhitespace and pages in plain text using Writer.',
  },
  {
    operation: 'tsv_to_csv',
    module: 'calc',
    source: csv,
    target: csv,
    format: 'csv',
    description:
      'Convert a rectangular tab-separated table to quoted CSV in text. All cells are strings.',
  },
  {
    operation: 'tsv_to_html',
    module: 'calc',
    source: csv,
    target: 'HTML (StarCalc)',
    format: 'html',
    description:
      'Export a rectangular tab-separated table of text cells to a checked HTML table in text.',
  },
] as const
export type Recipe = (typeof recipes)[number]
export const stats = ['paragraphs', 'words', 'characters', 'nonWhitespace', 'pages'] as const
export const samples = {
  writer: 'Spring report & budget\n春季复盘  42',
  calc: 'Region\tUnits\tCode\n东馆\t12\t0042\n南馆\t9\tTea, blue',
}
const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"'
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('OFFICE_INVALID')
}

function plain(s: string) {
  const v = s.normalize('NFKC').trim()
  check(
    !/^[=+@'-]|[<>{}\\/@\x00-\x1f\x7f]|\bwww\.|\b[\w-]+\.[a-z]{2,}\b|\b(?:mailto|macro|file|javascript|data|vbscript):|(?:^|\s)[a-z][\w+.-]*:\S|^(?:sub\s|end\s+sub|function\s|#!|%pdf)/iu.test(
      v,
    ),
  )
}

export function prepare(recipe: Recipe, text: string) {
  check(text.length <= 4096 && text.trim() && Buffer.from(text).toString() === text)
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n$/, '')
  check(!/[\p{Cc}\p{Cf}]/u.test(normalized.replace(/[\t\n]/g, '')))
  const lines = normalized.split('\n')
  check(lines.length <= 128)
  if (recipe.module === 'writer') {
    for (const line of lines) {
      check(!line.includes('\t') && (!line || line.trim()))
      plain(line)
    }
    return {
      extension: 'txt',
      content: normalized + '\n',
      inputFilter: writer + ':UTF8,LF,,,',
      exportFilter: recipe.format + ':' + recipe.target,
      lines,
      rows: [] as string[][],
    }
  }
  const rows = lines.map((line) => line.split('\t'))
  const width = rows[0]!.length
  check(width >= 2 && width <= 16)
  for (const row of rows) {
    check(row.length === width && row.some(Boolean))
    for (const cell of row) {
      check(cell === cell.trim() && cell.length <= 512)
      plain(cell)
    }
  }
  // UTF-8 TSV, every column explicitly imported as text (code 2), no formula evaluation.
  const columns = rows[0]!.map((_, i) => String(i + 1) + '/2').join('/')
  return {
    extension: 'tsv',
    content: rows.map((row) => row.map(quote).join('\t')).join('\n') + '\n',
    inputFilter:
      csv + ':9,34,76,1,' + columns + ',0,true,false,false,false,false,0,false,false,false',
    exportFilter:
      recipe.format + ':' + recipe.target + (recipe.format === 'csv' ? ':44,34,76,1,,0,true' : ''),
    lines,
    rows,
  }
}
export type Plan = ReturnType<typeof prepare>
function decoded(value: string) {
  check(!/&(?!quot;|apos;|amp;)/.test(value))
  return value.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&')
}
function htmlPre(raw: string, plan: Plan) {
  const pre = raw.match(/<pre>([\s\S]*?)<\/pre>/g)
  check(pre?.length === 1)
  const fragment = pre[0]!
  const body = fragment.slice(5, -6).replace(/<span lang="[a-zA-Z-]{2,24}">([^<>]*)<\/span>/g, '$1')
  check(!/[<>]/.test(body) && decoded(body) === plan.lines.join('\n'))
  return fragment
}
function htmlTable(raw: string, plan: Plan) {
  const tables = raw.match(/<table\b[^>]*>[\s\S]*?<\/table>/g)
  check(tables?.length === 1)
  const rows = Array.from(tables[0]!.matchAll(/<tr>([\s\S]*?)<\/tr>/g))
  check(rows.length === plan.rows.length)
  const result = rows.map((row, i) => {
    const cells = Array.from(row[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g))
    check(cells.length === plan.rows[i]!.length)
    const data = cells.map((cell, j) => {
      const value = cell[1]!.replace(/<\/?font\b[^>]*>/g, '').replace(/^<br>$/, '')
      check(!/[<>]/.test(value) && decoded(value) === plan.rows[i]![j])
      return '<td>' + value + '</td>'
    })
    return '<tr>' + data.join('') + '</tr>'
  })
  return '<table>' + result.join('') + '</table>'
}

function statistics(raw: string, plan: Plan) {
  const nodes = raw.match(/<meta:document-statistic [^>]*\/>/g)
  check(nodes?.length === 1)
  const result: Record<string, string> = {}
  for (const [i, key] of [
    'paragraph',
    'word',
    'character',
    'non-whitespace-character',
    'page',
  ].entries()) {
    const value = nodes[0]!.match(new RegExp(' meta:' + key + '-count="(0|[1-9][0-9]{0,4})"'))?.[1]
    check(value)
    result[stats[i]!] = value
  }
  const chars = Array.from(plan.lines.join(''))
  check(
    Number(result.paragraphs) === plan.lines.filter(Boolean).length &&
      Number(result.characters) === chars.length &&
      Number(result.nonWhitespace) === chars.filter((c) => !/\s/u.test(c)).length &&
      Number(result.pages) >= 1 &&
      Number(result.pages) <= chars.length + plan.lines.length &&
      Number(result.words) >= 1 &&
      Number(result.words) <= chars.length,
  )
  return result
}

export function verify(recipe: Recipe, plan: Plan, raw: string): Record<string, string> {
  if (recipe.operation === 'text_statistics') return statistics(raw, plan)
  let text: string
  if (recipe.operation === 'tsv_to_csv') {
    const expected =
      plan.rows.map((row) => row.map((s) => (s ? quote(s) : '')).join(',')).join('\n') + '\n'
    check(raw === expected)
    text = raw
  } else text = recipe.module === 'writer' ? htmlPre(raw, plan) : htmlTable(raw, plan)
  check(text.length > 0 && text.length <= 4096)
  return { text }
}
