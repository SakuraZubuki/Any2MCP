import { writeFile } from 'node:fs/promises'
import { buffer } from 'node:stream/consumers'
import { ZipFile } from 'yazl'

const type = 'application/vnd.oasis.opendocument.spreadsheet'
const urn = 'urn:oasis:names:tc:opendocument:xmlns:'
const xml = '<?xml version="1.0" encoding="UTF-8"?>'
const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
function cell(value) {
  let kind,
    attribute = '',
    text
  if (typeof value === 'string') {
    if (value.length > 4096 || /[\x00-\x08\x0b-\x1f\x7f\p{Cs}]/u.test(value))
      throw new Error('ODS_TEXT')
    kind = 'string'
    text = escape(value).replace(/ +|\n|\t/g, (t) =>
      t === '\n'
        ? '<text:line-break/>'
        : t === '\t'
          ? '<text:tab/>'
          : '<text:s text:c="' + t.length + '"/>',
    )
  } else if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    /^-?\d+(?:\.\d+)?$/.test(String(value)) &&
    String(value).replace(/[.-]/g, '').length <= 15
  ) {
    kind = 'float'
    attribute = ' office:value="' + value + '"'
    text = String(value)
  } else if (typeof value === 'boolean') {
    kind = 'boolean'
    attribute = ' office:boolean-value="' + value + '"'
    text = String(value).toUpperCase()
  } else throw new Error('ODS_VALUE')
  return (
    '<table:table-cell office:value-type="' +
    kind +
    '"' +
    attribute +
    '><text:p>' +
    text +
    '</text:p></table:table-cell>'
  )
}

export function workbookParts(rows) {
  if (!Array.isArray(rows) || rows.length < 3 || rows.length > 2049 || !Array.isArray(rows[0]))
    throw new Error('ODS_ROWS')
  const width = rows[0].length
  if (
    width < 2 ||
    width > 64 ||
    rows.length * width > 65536 ||
    !rows[0].every((h) => typeof h === 'string' && h.trim())
  )
    throw new Error('ODS_HEADERS')
  const table = rows
    .map((row) => {
      if (!Array.isArray(row) || row.length !== width) throw new Error('ODS_WIDTH')
      return '<table:table-row>' + row.map(cell).join('') + '</table:table-row>'
    })
    .join('')
  const namespaces = ['office', 'table', 'text']
    .map((p) => ' xmlns:' + p + '="' + urn + p + ':1.0"')
    .join('')
  return {
    mimetype: type,
    'content.xml':
      xml +
      '<office:document-content' +
      namespaces +
      ' office:version="1.3"><office:body><office:spreadsheet><table:table table:name="Catalog"><table:table-column table:number-columns-repeated="' +
      width +
      '"/>' +
      table +
      '</table:table></office:spreadsheet></office:body></office:document-content>',
    'META-INF/manifest.xml':
      xml +
      '<manifest:manifest xmlns:manifest="' +
      urn +
      'manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="' +
      type +
      '" manifest:version="1.3"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>',
  }
}

export async function archive(parts) {
  const zip = new ZipFile()
  const result = buffer(zip.outputStream)
  for (const [name, content] of Object.entries(parts)) {
    zip.addBuffer(Buffer.from(content), name, {
      mtime: new Date(2000, 0, 1),
      forceDosTimestamp: true,
      compress: name !== 'mimetype',
    })
  }
  zip.end()
  return result
}

export async function writeWorkbook(file, rows) {
  const bytes = await archive(workbookParts(rows))
  await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
}
