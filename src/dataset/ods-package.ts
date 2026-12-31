import { crc32 } from 'node:zlib'
import { SaxesParser } from 'saxes'
import { fromBufferPromise } from 'yauzl'
import { DatasetError } from './reader.js'

const media = 'application/vnd.oasis.opendocument.spreadsheet'
const manifest = 'META-INF/manifest.xml'
const types = new Map([
  ['content.xml', 'text/xml'],
  ['settings.xml', 'text/xml'],
  ['styles.xml', 'text/xml'],
  ['meta.xml', 'text/xml'],
  ['manifest.rdf', 'application/rdf+xml'],
  ['Thumbnails/thumbnail.png', 'image/png'],
  ['Configurations2/', 'application/vnd.sun.xml.ui.configuration'],
])

export function check(ok: unknown, code = 'STRUCTURE'): asserts ok {
  if (!ok) throw new DatasetError('ODS_' + code)
}

// No writes or filename resolution. Require a contiguous archive with one
// matching local header per member, then check actual sizes and CRCs.
async function unpack(bytes: Buffer) {
  check(bytes.length >= 22 && bytes.length <= 512 * 1024, 'LIMIT')
  const zip = await fromBufferPromise(bytes, { strictFileNames: true, validateEntrySizes: true })
  const parts = new Map<string, Buffer>()
  try {
    check(!zip.comment && zip.entryCount >= 3 && zip.entryCount <= types.size + 2, 'PACKAGE')
    let expanded = 0,
      offset = 0,
      central = 0
    for await (const e of zip.eachEntry()) {
      const name = e.fileName
      const directory = name === 'Configurations2/'
      const mode = (e.externalFileAttributes >>> 16) & 0xf000
      expanded += e.uncompressedSize
      central += 46 + e.fileNameLength
      check(
        expanded <= 4 * 1024 * 1024 && (name === 'content.xml' || e.uncompressedSize <= 512 * 1024),
        'LIMIT',
      )
      check(
        (parts.size === 0
          ? name === 'mimetype' && e.compressionMethod === 0
          : name === manifest || types.has(name)) &&
          !parts.has(name) &&
          e.fileNameRaw.equals(Buffer.from(name)) &&
          (mode === 0 || mode === (directory ? 0x4000 : 0x8000)) &&
          (directory
            ? !e.uncompressedSize && !e.compressedSize
            : e.uncompressedSize && !(e.externalFileAttributes & 16)) &&
          !e.extraFieldLength &&
          !e.fileCommentLength &&
          (e.compressionMethod === 0 || e.compressionMethod === 8) &&
          !(e.generalPurposeBitFlag & ~(e.compressionMethod ? 0x80e : 0x800)) &&
          e.relativeOffsetOfLocalHeader === offset,
        'PACKAGE',
      )
      const local = await zip.readLocalFileHeaderPromise(e)
      check(
        local.fileName.equals(e.fileNameRaw) &&
          !local.extraFieldLength &&
          local.generalPurposeBitFlag === e.generalPurposeBitFlag &&
          local.compressionMethod === e.compressionMethod,
        'PACKAGE',
      )
      offset = local.fileDataStart + e.compressedSize
      // LibreOffice streams deflated XML with a signed ZIP data descriptor.
      if (e.generalPurposeBitFlag & 8) {
        check(
          !local.crc32 &&
            !local.compressedSize &&
            !local.uncompressedSize &&
            bytes.readUInt32LE(offset) === 0x08074b50 &&
            bytes.readUInt32LE(offset + 4) === e.crc32 &&
            bytes.readUInt32LE(offset + 8) === e.compressedSize &&
            bytes.readUInt32LE(offset + 12) === e.uncompressedSize,
          'PACKAGE',
        )
        offset += 16
      } else {
        check(
          local.crc32 === e.crc32 &&
            local.compressedSize === e.compressedSize &&
            local.uncompressedSize === e.uncompressedSize,
          'PACKAGE',
        )
      }
      const chunked = Buffer.alloc(e.uncompressedSize)
      let pos = 0
      for await (const chunk of await zip.openReadStreamPromise(e)) {
        check(Buffer.isBuffer(chunk) && pos + chunk.length <= chunked.length, 'LIMIT')
        pos += chunk.copy(chunked, pos)
      }
      check(pos === chunked.length && crc32(chunked) === e.crc32, 'PACKAGE')
      parts.set(name, chunked)
    }
    check(
      parts.size === zip.entryCount &&
        parts.get('mimetype')?.equals(Buffer.from(media)) &&
        parts.has(manifest) &&
        parts.has('content.xml') &&
        offset + central === bytes.length - 22 &&
        bytes.readUInt32LE(bytes.length - 22) === 0x06054b50 &&
        bytes.readUInt32LE(bytes.length - 6) === offset &&
        bytes.readUInt32LE(bytes.length - 10) === central,
      'PACKAGE',
    )
    return parts
  } finally {
    zip.close()
  }
}

const odf = 'urn:oasis:names:tc:opendocument:xmlns:'
const rdfMeta = 'http://docs.oasis-open.org/ns/office/1.2/meta/'
const namespaces = new Map<string, string>([
  ...['office', 'style', 'text', 'table', 'manifest', 'meta', 'config'].map(
    (p): [string, string] => [p, odf + p + ':1.0'],
  ),
  ['number', odf + 'datastyle:1.0'],
  ['svg', odf + 'svg-compatible:1.0'],
  ['fo', odf + 'xsl-fo-compatible:1.0'],
  ['draw', odf + 'drawing:1.0'],
  ['calcext', 'urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0'],
  ['loext', 'urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0'],
  ['rdf', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'],
  ['ns0', rdfMeta + 'pkg#'],
])
export type Element = {
  tag: string
  attrs: Record<string, string>
  children: Element[]
  text: string
}
export function attrs(n: Element, ...names: string[]) {
  check(Object.keys(n.attrs).every((k) => names.includes(k)))
}

function xml(bytes: Buffer, rootTag: string) {
  const parser = new SaxesParser({ xmlns: true })
  const stack: Element[] = []
  let count = 0,
    characters = 0
  let root: Element | undefined
  function reject(): never {
    throw new DatasetError('ODS_XML')
  }
  parser.on('error', reject)
  parser.on('doctype', reject)
  parser.on('processinginstruction', reject)
  parser.on('cdata', reject)
  parser.on('comment', reject)
  parser.on('xmldecl', (d) => {
    if (d.version !== '1.0' || (d.encoding && !/^utf-8$/i.test(d.encoding))) reject()
  })
  function append(n: Element, s: string) {
    characters += s.length
    check(n.text.length + s.length <= 4096 && characters <= 4 * 1024 * 1024, 'LIMIT')
    n.text += s
  }
  parser.on('opentag', (node) => {
    check(
      ++count <= 160000 && stack.length < 24 && Object.keys(node.attributes).length <= 96,
      'LIMIT',
    )
    check(namespaces.get(node.prefix) === node.uri, 'XML')
    const n: Element = { tag: node.name, attrs: Object.create(null), children: [], text: '' }
    for (const a of Object.values(node.attributes)) {
      if (a.prefix === 'xmlns') continue
      check(namespaces.get(a.prefix) === a.uri && a.value.length <= 4096, 'XML')
      n.attrs[a.name] = a.value
    }
    const parent = stack.at(-1)
    if (parent) {
      parent.children.push(n)
      if (rootTag === 'office:document-content' && parent.tag === 'text:p') {
        if (n.tag === 'text:s') {
          attrs(n, 'text:c')
          const length = n.attrs['text:c'] ?? '1'
          check(/^[1-9]\d{0,3}$/.test(length) && Number(length) <= 4096, 'LIMIT')
          append(parent, ' '.repeat(Number(length)))
        } else {
          attrs(n)
          check(n.tag === 'text:tab' || n.tag === 'text:line-break')
          append(parent, n.tag === 'text:tab' ? '\t' : '\n')
        }
      }
    } else {
      check(!root && n.tag === rootTag, 'XML')
      root = n
    }
    stack.push(n)
  })
  parser.on('text', (s) => {
    const n = stack.at(-1)
    if (
      n &&
      (n.tag === 'text:p' ||
        rootTag === 'office:document-styles' ||
        rootTag === 'office:document-meta' ||
        n.tag === 'config:config-item')
    )
      append(n, s)
    else check(!s.trim(), 'XML')
  })
  parser.on('closetag', () => {
    stack.pop()
  })
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close()
  check(root, 'XML')
  return root
}

function checkManifest(parts: Map<string, Buffer>) {
  const root = xml(parts.get(manifest)!, 'manifest:manifest')
  attrs(root, 'manifest:version')
  const version = root.attrs['manifest:version']
  check(version === '1.2' || version === '1.3' || version === '1.4', 'VERSION')
  const expected = new Set(['/', ...Array.from(parts.keys()).filter((name) => types.has(name))])
  for (const n of root.children) {
    const name = n.attrs['manifest:full-path']
    check(
      n.tag === 'manifest:file-entry' && !n.children.length && name && expected.delete(name),
      'MANIFEST',
    )
    attrs(n, 'manifest:full-path', 'manifest:media-type', 'manifest:version')
    check(
      n.attrs['manifest:media-type'] === (name === '/' ? media : types.get(name)) &&
        (!('manifest:version' in n.attrs) || n.attrs['manifest:version'] === version),
      'MANIFEST',
    )
  }
  check(!expected.size, 'MANIFEST')
  return version
}

// These auxiliary parts never contribute data. Accept the passive subset of
// Calc's default export, with no XLink, event handlers or external resources.
const styleTags = new Set(
  (
    'office:document-styles office:font-face-decls office:styles office:automatic-styles office:master-styles ' +
    'style:font-face style:default-style style:table-cell-properties style:paragraph-properties style:text-properties style:graphic-properties style:tab-stops style:style ' +
    'style:page-layout style:page-layout-properties style:header-style style:header-footer-properties style:footer-style style:background-image style:master-page style:header style:header-left style:header-first style:footer style:footer-left style:footer-first style:region-left style:region-right ' +
    'number:number-style number:number draw:marker loext:theme loext:theme-colors loext:color text:p text:sheet-name text:page-number text:s text:title text:date text:time text:page-count'
  ).split(' '),
)
function validateStyle(n: Element) {
  check(styleTags.has(n.tag), 'STYLE')
  for (const [k, v] of Object.entries(n.attrs)) {
    if (k === 'office:version') continue
    check(
      /^(style|fo|draw|svg|number|loext|text):/.test(k) &&
        !/hidden|visibility|formula|condition|protect|url|href|script|link|event|action|source/.test(
          k,
        ) &&
        !/(?:url\s*\(|:\/\/|(?:file|data|javascript):)/i.test(v),
      'STYLE',
    )
    if (k === 'style:display') check(/^style:(header|footer)-(first|left)$/.test(n.tag), 'STYLE')
  }
  if (n.tag === 'style:style' || n.tag === 'style:default-style') {
    const family = n.attrs['style:family']
    check(family === 'graphic' || family === 'table-cell', 'STYLE')
    if (family === 'table-cell') {
      if (n.tag === 'style:default-style') {
        attrs(n, 'style:family')
        for (const c of n.children) {
          check(!c.children.length, 'STYLE')
          if (c.tag === 'style:table-cell-properties') attrs(c, 'fo:wrap-option')
          else if (c.tag === 'style:paragraph-properties') attrs(c, 'style:tab-stop-distance')
          else {
            check(
              c.tag === 'style:text-properties' &&
                Object.keys(c.attrs).every((k) =>
                  /^(fo|style):(country|language|font-name|font-size)(-asian|-complex)?$/.test(k),
                ),
              'STYLE',
            )
            for (const [name, size] of Object.entries(c.attrs))
              if (name.includes('font-size'))
                check(/^\d{1,3}(?:\.\d+)?pt$/.test(size) && parseFloat(size) > 0, 'STYLE')
          }
        }
      } else if (n.attrs['style:name'] === 'Default') {
        attrs(n, 'style:name', 'style:family')
        check(!n.children.length, 'STYLE')
      }
    }
  }
  for (const child of n.children) validateStyle(child)
}
function validateMetadata(n: Element) {
  if (n.tag === 'office:document-settings' || n.tag === 'office:document-meta') {
    attrs(n, 'office:version')
  } else if (n.tag === 'meta:document-statistic') {
    attrs(n, 'meta:table-count', 'meta:cell-count', 'meta:object-count')
    check(
      (n.attrs['meta:table-count'] ?? '1') === '1' && (n.attrs['meta:object-count'] ?? '0') === '0',
      'METADATA',
    )
  } else if (n.tag === 'config:config-item') {
    attrs(n, 'config:name', 'config:type')
    const kind = n.attrs['config:type']
    check(
      !n.children.length &&
        (kind === 'boolean'
          ? /^(true|false)$/.test(n.text)
          : kind === 'short' || kind === 'int' || kind === 'long'
            ? /^-?\d+$/.test(n.text)
            : (kind === 'string' || kind === 'base64Binary') &&
              (!n.text || (n.attrs['config:name'] === 'CodeName' && /^[\w ]+$/.test(n.text)))),
      'METADATA',
    )
    if (n.attrs['config:name'] === 'ShowZeroValues') check(n.text === 'true', 'METADATA')
  } else if (
    [
      'config:config-item-set',
      'config:config-item-map-named',
      'config:config-item-map-entry',
    ].includes(n.tag)
  ) {
    attrs(n, 'config:name')
    check(!/[/:\\]/.test((n.attrs['config:name'] ?? '').replace(/^ooo:/, '')), 'METADATA')
  } else {
    check(['office:settings', 'office:meta', 'meta:generator'].includes(n.tag), 'METADATA')
    attrs(n)
  }
  for (const c of n.children) validateMetadata(c)
}
function validateRdf(root: Element, parts: Map<string, Buffer>) {
  attrs(root)
  const internal = (name?: string) =>
    !!name &&
    ['styles.xml', 'content.xml', 'meta.xml', 'settings.xml'].includes(name) &&
    parts.has(name)
  for (const n of root.children) {
    attrs(n, 'rdf:about')
    const about = n.attrs['rdf:about']
    check(n.tag === 'rdf:Description' && (about === '' || internal(about)), 'RDF')
    for (const child of n.children) {
      attrs(child, 'rdf:resource')
      const resource = child.attrs['rdf:resource']
      check(
        !child.children.length &&
          ((child.tag === 'ns0:hasPart' && internal(resource)) ||
            (child.tag === 'rdf:type' &&
              [
                'odf#StylesFile',
                'odf#ContentFile',
                'odf#MetadataFile',
                'odf#SettingsFile',
                'pkg#Document',
              ].some((t) => resource === rdfMeta + t))),
        'RDF',
      )
    }
  }
}

export async function content(bytes: Buffer) {
  const parts = await unpack(bytes)
  const version = checkManifest(parts)
  for (const [name, data] of parts) {
    if (name === 'Thumbnails/thumbnail.png')
      check(data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), 'PACKAGE')
    if (name === 'manifest.rdf') validateRdf(xml(data, 'rdf:RDF'), parts)
    if (name === 'styles.xml' || name === 'settings.xml' || name === 'meta.xml') {
      const root = xml(data, 'office:document-' + name.slice(0, -4))
      check(root.attrs['office:version'] === version, 'VERSION')
      if (name === 'styles.xml') validateStyle(root)
      else validateMetadata(root)
    }
  }
  const root = xml(parts.get('content.xml')!, 'office:document-content')
  attrs(root, 'office:version')
  check(root.attrs['office:version'] === version, 'VERSION')
  return root
}
