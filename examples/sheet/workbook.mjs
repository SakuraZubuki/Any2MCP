import { writeFile } from 'node:fs/promises'
import { archive, workbookParts } from '../xlsx/workbook.mjs'

const namespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const letter = (index) => String.fromCharCode(65 + index)
const escapeText = (text) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;')

function body(value) {
  if (Number.isSafeInteger(value)) return '<v>' + value + '</v>'
  if (!value || typeof value.formula !== 'string' || !value.formula)
    throw new Error('TEMPLATE_CELL')
  const formula = '<f>' + escapeText(value.formula) + '</f>'
  if (value.cache === undefined) return formula
  if (!Number.isSafeInteger(value.cache)) throw new Error('TEMPLATE_CACHE')
  return formula + '<v>' + value.cache + '</v>'
}

// Build only synthetic fixtures from trusted constants. Do not compute the
// formulas or invent cached answers. Only explicit formula objects create <f>.
export function templateParts(headers, rows) {
  if (
    !Array.isArray(headers) ||
    headers.length < 2 ||
    headers.length > 16 ||
    !Array.from(headers).every((h) => typeof h === 'string')
  )
    throw new Error('TEMPLATE_HEADERS')
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 32) throw new Error('TEMPLATE_ROWS')

  // Reuse the plain XLSX writer's relationships and shared string table.
  // Its minimum two data rows are replaced by the complete formula worksheet.
  const blank = headers.map(() => 0)
  const parts = workbookParts([headers, blank, blank])
  const strings = [...new Set(headers)]
  const first = headers.map(
    (header, i) => '<c r="' + letter(i) + '1" t="s"><v>' + strings.indexOf(header) + '</v></c>',
  )
  const data = Array.from(rows, (row, index) => {
    if (!Array.isArray(row) || row.length !== headers.length) throw new Error('TEMPLATE_WIDTH')
    const number = index + 2
    const cells = Array.from(row, (v, i) => '<c r="' + letter(i) + number + '">' + body(v) + '</c>')
    return '<row r="' + number + '">' + cells.join('') + '</row>'
  })
  parts['xl/worksheets/sheet1.xml'] =
    '<worksheet xmlns="' +
    namespace +
    '"><dimension ref="A1:' +
    letter(headers.length - 1) +
    (rows.length + 1) +
    '"/><sheetData><row r="1">' +
    first.join('') +
    '</row>' +
    data.join('') +
    '</sheetData></worksheet>'
  return parts
}

export async function writeTemplate(file, headers, rows) {
  await writeFile(file, await archive(templateParts(headers, rows)), { mode: 0o600, flag: 'wx' })
}
