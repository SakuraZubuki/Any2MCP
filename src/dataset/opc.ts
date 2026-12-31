import { crc32 } from 'node:zlib'
import { fromBufferPromise } from 'yauzl'
import { SaxesParser } from 'saxes'
import { DatasetError } from './reader.js'

const base = 'http://schemas.openxmlformats.org/'
const relationships = base + 'package/2006/relationships'
const document = base + 'officeDocument/2006/relationships'
const main = base + 'spreadsheetml/2006/main'
const type = 'application/vnd.openxmlformats-officedocument.'
const maxBytes = 4 * 1024 * 1024
const content = '[Content_Types].xml'
const rootRels = '_rels/.rels'
const bookRels = 'xl/_rels/workbook.xml.rels'

// Only conventional, internal package parts. Never resolve a relationship
// against a user-controlled filesystem path or a URL.
const root = new Map([
  ['xl/workbook.xml', [document + '/officeDocument', type + 'spreadsheetml.sheet.main+xml']],
  ['docProps/app.xml', [document + '/extended-properties', type + 'extended-properties+xml']],
  [
    'docProps/core.xml',
    [
      relationships + '/metadata/core-properties',
      'application/vnd.openxmlformats-package.core-properties+xml',
    ],
  ],
])
const book = new Map([
  ['xl/worksheets/sheet1.xml', [document + '/worksheet', type + 'spreadsheetml.worksheet+xml']],
  ['xl/sharedStrings.xml', [document + '/sharedStrings', type + 'spreadsheetml.sharedStrings+xml']],
  ['xl/styles.xml', [document + '/styles', type + 'spreadsheetml.styles+xml']],
  ['xl/theme/theme1.xml', [document + '/theme', type + 'theme+xml']],
])
const names = new Set([content, rootRels, bookRels, ...root.keys(), ...book.keys()])

export function check(condition: unknown, reason = 'PACKAGE'): asserts condition {
  if (!condition) throw new DatasetError('XLSX_' + reason)
}

async function archive(bytes: Buffer) {
  check(bytes.length >= 22 && bytes.length <= 512 * 1024)
  const zip = await fromBufferPromise(bytes, { strictFileNames: true, validateEntrySizes: true })
  const parts = new Map<string, Buffer>()
  try {
    check(!zip.comment && zip.entryCount >= 5 && zip.entryCount <= names.size)
    let expanded = 0
    let offset = 0
    for await (const e of zip.eachEntry()) {
      const name = e.fileName
      const mode = (e.externalFileAttributes >>> 16) & 0xf000
      expanded += e.uncompressedSize
      check(expanded <= maxBytes && e.uncompressedSize > 0, 'LIMIT')
      check(
        names.has(name) &&
          !parts.has(name) &&
          e.fileNameRaw.equals(Buffer.from(name)) &&
          (mode === 0 || mode === 0x8000) &&
          !(e.externalFileAttributes & 16) &&
          !e.fileCommentLength &&
          (e.compressionMethod === 0 || e.compressionMethod === 8) &&
          (e.generalPurposeBitFlag & ~0x806) === 0 &&
          e.relativeOffsetOfLocalHeader === offset,
      )
      const local = await zip.readLocalFileHeaderPromise(e)
      check(
        local.fileName.equals(e.fileNameRaw) &&
          local.generalPurposeBitFlag === e.generalPurposeBitFlag &&
          local.compressionMethod === e.compressionMethod &&
          local.crc32 === e.crc32 &&
          local.compressedSize === e.compressedSize &&
          local.uncompressedSize === e.uncompressedSize,
      )
      offset = local.fileDataStart + e.compressedSize
      const data = Buffer.alloc(e.uncompressedSize)
      let pos = 0
      for await (const chunk of await zip.openReadStreamPromise(e)) {
        check(Buffer.isBuffer(chunk) && pos + chunk.length <= data.length, 'LIMIT')
        pos += chunk.copy(data, pos)
      }
      check(pos === data.length && crc32(data) === e.crc32)
      parts.set(name, data)
    }
    // No leading padding, descriptors, extra local members or ZIP64 records.
    check(
      parts.size === zip.entryCount &&
        bytes.readUInt32LE(bytes.length - 22) === 0x06054b50 &&
        bytes.readUInt32LE(bytes.length - 6) === offset &&
        bytes.readUInt32LE(bytes.length - 10) + offset === bytes.length - 22,
    )
    return parts
  } finally {
    zip.close()
  }
}

export type Element = {
  tag: string
  attrs: Record<string, string>
  children: Element[]
  text: string
}

function xml(bytes: Buffer, namespace: string | undefined, tag: string, template = false) {
  const parser = new SaxesParser({ xmlns: true })
  const stack: Element[] = []
  let result: Element | undefined
  let nodes = 0
  function reject(): never {
    throw new DatasetError('XLSX_XML')
  }
  parser.on('error', reject)
  parser.on('doctype', reject)
  parser.on('processinginstruction', reject)
  parser.on('cdata', reject)
  parser.on('comment', reject)
  parser.on('xmldecl', (decl) => {
    if (decl.version !== '1.0' || (decl.encoding && !/^utf-8$/i.test(decl.encoding))) reject()
  })
  parser.on('opentag', (node) => {
    check(
      ++nodes <= 160000 && stack.length < 24 && Object.keys(node.attributes).length <= 40,
      'LIMIT',
    )
    if (namespace && node.uri !== namespace) reject()
    if (namespace === main) {
      check(!['formula', 'formula1', 'formula2', 'definedName'].includes(node.local), 'FORMULA')
      if (node.local === 'f') {
        // Only a plain direct cell formula in the sole worksheet may pass
        // through to the dedicated template reader. Datasets never opt in.
        check(
          template &&
            !Object.keys(node.attributes).length &&
            stack.map((part) => part.tag).join('/') === 'worksheet/sheetData/row/c',
          'FORMULA',
        )
      }
    }
    const attrs: Element['attrs'] = Object.create(null)
    for (const a of Object.values(node.attributes)) {
      if (!namespace || a.uri === 'http://www.w3.org/2000/xmlns/') continue
      if (!a.uri) attrs[a.local] = a.value
      else if (a.uri === document && a.local === 'id' && node.local === 'sheet')
        attrs['r:id'] = a.value
      else if (a.name === 'xml:space' && node.local === 't') attrs[a.name] = a.value
      else reject()
    }
    const item: Element = { tag: node.local, attrs, children: [], text: '' }
    const parent = stack.at(-1)
    if (!parent) result = item
    else if (namespace) parent.children.push(item)
    stack.push(item)
  })
  parser.on('closetag', () => {
    stack.pop()
  })
  parser.on('text', (text) => {
    const item = stack.at(-1)
    if (!item || !namespace) return
    if (template && item.tag === 'f') {
      item.text += text
      check(item.text.length <= 256, 'FORMULA')
    } else if (item.tag === 't' || item.tag === 'v') {
      item.text += text
      check(item.text.length <= 4096, 'LIMIT')
    } else if (text.trim()) reject()
  })
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close()
  check(result && result.tag === tag && stack.length === 0, 'XML')
  return result
}

export function attributes(node: Element, names: string[]) {
  check(
    Object.keys(node.attrs).every((k) => names.includes(k)),
    'STRUCTURE',
  )
}

function declarations(parts: Map<string, Buffer>, types: Element) {
  const expected = new Map([...root, ...book].filter(([name]) => parts.has(name)))
  const defaults = new Map([
    ['rels', 'application/vnd.openxmlformats-package.relationships+xml'],
    ['xml', 'application/xml'],
  ])
  for (const item of types.children) {
    check(!item.children.length)
    const a = item.attrs
    if (item.tag === 'Default') {
      attributes(item, ['ContentType', 'Extension'])
      check(a.Extension && defaults.has(a.Extension) && defaults.get(a.Extension) === a.ContentType)
      defaults.delete(a.Extension)
    } else {
      attributes(item, ['PartName', 'ContentType'])
      check(item.tag === 'Override' && a.PartName?.startsWith('/'))
      const name = a.PartName!.slice(1)
      check(a.ContentType && expected.get(name)?.[1] === a.ContentType)
      expected.delete(name)
    }
  }
  check(!expected.size && !defaults.has('rels'))
}

function links(parts: Map<string, Buffer>, entries: Element, allowed: typeof book) {
  const expected = new Map([...allowed].filter(([name]) => parts.has(name)))
  const ids = new Set<string>()
  let worksheet: string | undefined
  for (const item of entries.children) {
    attributes(item, ['Id', 'Target', 'TargetMode', 'Type'])
    const { Id, Target, TargetMode, Type } = item.attrs
    check(
      item.tag === 'Relationship' &&
        !item.children.length &&
        Id &&
        /^[A-Za-z_][A-Za-z0-9_.-]{0,95}$/.test(Id) &&
        !ids.has(Id) &&
        Target &&
        Type &&
        (TargetMode === undefined || TargetMode === 'Internal'),
    )
    const path = Target.startsWith('/') ? Target.slice(1) : (allowed === book ? 'xl/' : '') + Target
    check(expected.get(path)?.[0] === Type)
    if (path === 'xl/worksheets/sheet1.xml') worksheet = Id
    ids.add(Id)
    expected.delete(path)
  }
  check(!expected.size)
  return worksheet
}

export async function openSpreadsheet(bytes: Buffer, mode: 'dataset' | 'template' = 'dataset') {
  const parts = await archive(bytes)
  const get = (name: string, tag: string, ns = main) => {
    const data = parts.get(name)
    check(data)
    return xml(data, ns, tag, mode === 'template' && name === 'xl/worksheets/sheet1.xml')
  }
  declarations(parts, get(content, 'Types', base + 'package/2006/content-types'))
  links(parts, get(rootRels, 'Relationships', relationships), root)
  const sheetId = links(parts, get(bookRels, 'Relationships', relationships), book)
  check(sheetId)
  // Non-tabular parts are parsed under the same limits, then discarded.
  for (const [part, tag] of [
    ['docProps/app.xml', 'Properties'],
    ['docProps/core.xml', 'coreProperties'],
    ['xl/theme/theme1.xml', 'theme'],
  ] as const) {
    const data = parts.get(part)
    if (data) xml(data, undefined, tag)
  }
  return {
    sheetId,
    workbook: get('xl/workbook.xml', 'workbook'),
    sheet: get('xl/worksheets/sheet1.xml', 'worksheet'),
    styles: parts.has('xl/styles.xml') ? get('xl/styles.xml', 'styleSheet') : undefined,
    strings: parts.has('xl/sharedStrings.xml') ? get('xl/sharedStrings.xml', 'sst') : undefined,
  }
}
