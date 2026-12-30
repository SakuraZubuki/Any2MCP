import { writeFile } from 'node:fs/promises'
import { buffer } from 'node:stream/consumers'
import { ZipFile } from 'yazl'

const ns = 'http://schemas.openxmlformats.org/'
const main = ns + 'spreadsheetml/2006/main'
const rel = ns + 'officeDocument/2006/relationships'
const relations = ns + 'package/2006/relationships'
const types = ns + 'package/2006/content-types'
const content = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
const xml = (v) =>
  v
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;')
const letter = (n) => String.fromCharCode(65 + n)
const address = (i) => (i >= 26 ? letter(Math.floor(i / 26) - 1) : '') + letter(i % 26)

// Small deterministic fixtures for demos. Strings, including those beginning
// with '=', are stored only as text, never parsed as expressions.
export function workbookParts(rows) {
  if (!Array.isArray(rows) || rows.length < 3 || !Array.isArray(rows[0])) throw new Error('ROWS')
  const width = rows[0].length
  if (width < 2 || width > 64 || rows.length > 2049 || !rows[0].every((v) => typeof v === 'string'))
    throw new Error('HEADERS')
  const pool = new Map()
  let count = 0
  const data = rows.map((row, i) => {
    if (!Array.isArray(row) || row.length !== width) throw new Error('WIDTH')
    const cells = row.map((value, j) => {
      const ref = address(j) + (i + 1)
      if (typeof value === 'string') {
        count++
        if (!pool.has(value)) pool.set(value, pool.size)
        return '<c r="' + ref + '" t="s"><v>' + pool.get(value) + '</v></c>'
      }
      if (typeof value === 'boolean')
        return '<c r="' + ref + '" t="b"><v>' + Number(value) + '</v></c>'
      if (!Number.isFinite(value)) throw new Error('VALUE')
      return '<c r="' + ref + '"><v>' + value + '</v></c>'
    })
    return '<row r="' + (i + 1) + '">' + cells.join('') + '</row>'
  })
  const strings = [...pool.keys()].map((s) => '<si><t xml:space="preserve">' + xml(s) + '</t></si>')
  return {
    '[Content_Types].xml':
      '<Types xmlns="' +
      types +
      '">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="' +
      content +
      'sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="' +
      content +
      'worksheet+xml"/>' +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="' +
      content +
      'sharedStrings+xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="' +
      relations +
      '"><Relationship Id="rId1" Type="' +
      rel +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':
      '<workbook xmlns="' +
      main +
      '" xmlns:r="' +
      rel +
      '"><sheets><sheet name="Catalog" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="' +
      relations +
      '">' +
      '<Relationship Id="rId1" Type="' +
      rel +
      '/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="' +
      rel +
      '/sharedStrings" Target="sharedStrings.xml"/></Relationships>',
    'xl/sharedStrings.xml':
      '<sst xmlns="' +
      main +
      '" count="' +
      count +
      '" uniqueCount="' +
      pool.size +
      '">' +
      strings.join('') +
      '</sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet xmlns="' +
      main +
      '"><dimension ref="A1:' +
      address(width - 1) +
      rows.length +
      '"/><sheetData>' +
      data.join('') +
      '</sheetData></worksheet>',
  }
}

export async function archive(parts) {
  const zip = new ZipFile()
  const result = buffer(zip.outputStream)
  for (const [name, text] of Object.entries(parts))
    zip.addBuffer(Buffer.from(text), name, { mtime: new Date(2000, 0, 1), forceDosTimestamp: true })
  zip.end()
  return result
}

export async function writeWorkbook(file, rows) {
  await writeFile(file, await archive(workbookParts(rows)), { mode: 0o600, flag: 'wx' })
}
