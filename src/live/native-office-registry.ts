import { SaxesParser } from 'saxes'

// Only these document families have output validators. The installed Writer
// registry supplies each filter name, service, direction and file type.
const supported = [
  ['pdf', 'application/pdf'],
  ['odt', 'application/vnd.oasis.opendocument.text'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
] as const
type Entry = Map<string, string>
type Section = 'Types' | 'Filter'

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('LIVE_OFFICE_REGISTRY')
}

function declarations(xml: string) {
  const registry = { Types: new Map<string, Entry>(), Filter: new Map<string, Entry>() }
  const wanted = new Set([
    'DocumentService',
    'Type',
    'Flags',
    'FilterService',
    'Extensions',
    'MediaType',
    'PreferredFilter',
  ])
  const parser = new SaxesParser()
  let depth = 0
  let section: Section | undefined
  let group = false
  let name = ''
  let entry: Entry | undefined
  let property: string | undefined
  let value: string | undefined
  parser.on('doctype', () => check(false))
  parser.on('opentag', (tag) => {
    const attrs = tag.attributes
    const key = attrs['oor:name'] ?? ''
    check(++depth <= 64)
    if (depth === 1)
      check(tag.name === 'oor:data' && attrs['xmlns:oor'] === 'http://openoffice.org/2001/registry')
    if (
      depth === 2 &&
      tag.name === 'oor:component-data' &&
      attrs['oor:package'] === 'org.openoffice.TypeDetection' &&
      (key === 'Types' || key === 'Filter')
    )
      section = key
    if (!section) return
    if (depth === 3)
      group = tag.name === 'node' && key === (section === 'Types' ? 'Types' : 'Filters')
    if (depth === 4 && group && tag.name === 'node' && attrs['oor:op'] === 'replace') {
      name = key
      entry = new Map()
    }
    if (depth === 5 && entry && tag.name === 'prop' && wanted.has(key)) property = key
    if (depth === 6 && property) {
      check(tag.name === 'value' && !entry?.has(property))
      value = ''
    }
    if (depth > 6 && property) check(false)
  })
  parser.on('text', (text) => {
    if (value !== undefined) value += text
  })
  parser.on('closetag', () => {
    if (depth === 6 && entry && property && value !== undefined) entry.set(property, value)
    if (depth === 6) value = undefined
    if (depth === 5) property = undefined
    if (depth === 4 && entry && section) {
      // Writer declares a few shared file types in multiple components.
      const prior = registry[section].get(name)
      check(
        !prior || (entry.size === prior.size && [...entry].every(([k, v]) => prior.get(k) === v)),
      )
      registry[section].set(name, entry)
      entry = undefined
    }
    if (depth === 3) group = false
    if (depth === 2) section = undefined
    depth--
  })
  parser.write(xml).close()
  return registry
}

export const textFilter = 'Text (encoded)'
export function writerFormats(bytes: Buffer) {
  const { Types, Filter } = declarations(new TextDecoder('utf8', { fatal: true }).decode(bytes))
  const writer = 'com.sun.star.text.TextDocument'
  const flags = (entry: Entry) => new Set(entry.get('Flags')?.split(/\s+/))
  const input = Filter.get(textFilter)
  const plain = Types.get(input?.get('Type') ?? '')
  if (
    !input ||
    input.get('DocumentService') !== writer ||
    !flags(input).has('IMPORT') ||
    !flags(input).has('EXPORT') ||
    plain?.get('MediaType') !== 'text/plain' ||
    !plain.get('Extensions')?.split(/\s+/).includes('txt')
  )
    return []
  return supported.flatMap(([extension, mediaType]) => {
    const matches = [...Filter].filter(([name, filter]) => {
      const type = Types.get(filter.get('Type') ?? '')
      const permissions = flags(filter)
      if (
        filter.get('DocumentService') !== writer ||
        !permissions.has('EXPORT') ||
        !/^[A-Za-z][A-Za-z0-9 _-]{0,79}$/.test(name) ||
        ['TEMPLATEPATH', 'INTERNAL', 'NOTINFILEDIALOG'].some((f) => permissions.has(f)) ||
        type?.get('MediaType') !== mediaType ||
        type.get('Extensions') !== extension
      )
        return false
      if (extension === 'pdf')
        return filter.get('FilterService') === 'com.sun.star.comp.PDF.PDFFilter'
      return permissions.has('IMPORT') && type.get('PreferredFilter') === name
    })
    if (matches.length !== 1) return []
    return [
      {
        action: 'export_' + extension,
        extension,
        mediaType,
        filter: matches[0]![0],
        verified: extension === 'pdf' ? ('structure' as const) : ('text' as const),
      },
    ]
  })
}

export type WriterFormat = ReturnType<typeof writerFormats>[number]
