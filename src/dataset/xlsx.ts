import { attributes, check, openSpreadsheet, type Element } from './opc.js'
import { DatasetError, maxColumns, maxRows, normalized, sensitive, type Table } from './reader.js'

function single(node: Element, tag: string) {
  check(node.children.length === 1 && node.children[0]!.tag === tag, 'STRUCTURE')
  return node.children[0]!
}
function sections(node: Element, names: string[]) {
  const out = new Map<string, Element>()
  for (const item of node.children) {
    check(names.includes(item.tag) && !out.has(item.tag), 'STRUCTURE')
    out.set(item.tag, item)
  }
  return out
}
function off(s?: string) {
  return s === undefined || s === '0' || s === 'false'
}
function positive(value?: string) {
  return (
    value === undefined ||
    (/^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) && Number(value) > 0)
  )
}

function workbook(node: Element, id: string) {
  const parts = sections(node, [
    'fileVersion',
    'workbookPr',
    'workbookProtection',
    'bookViews',
    'sheets',
    'definedNames',
    'calcPr',
  ])
  const group = parts.get('sheets')
  check(group && group.children.length === 1, 'SHEET')
  const sheet = single(group, 'sheet')
  attributes(sheet, ['name', 'sheetId', 'state', 'r:id'])
  check(
    sheet.attrs['r:id'] === id &&
      sheet.attrs.name &&
      /^[1-9]\d*$/.test(sheet.attrs.sheetId ?? '') &&
      (!Object.hasOwn(sheet.attrs, 'state') || sheet.attrs.state === 'visible') &&
      !sheet.children.length,
    'SHEET',
  )
  const views = parts.get('bookViews')
  if (views) {
    const view = single(views, 'workbookView')
    check(
      !view.children.length &&
        (view.attrs.visibility ?? 'visible') === 'visible' &&
        (view.attrs.activeTab ?? '0') === '0',
      'SHEET',
    )
  }
  for (const [name, item] of parts) {
    if (name !== 'sheets' && name !== 'bookViews') check(!item.children.length, 'STRUCTURE')
    if (name === 'workbookProtection') attributes(item, [])
  }
}

function styles(node: Element) {
  const items = sections(node, [
    'numFmts',
    'fonts',
    'fills',
    'borders',
    'cellStyleXfs',
    'cellXfs',
    'cellStyles',
    'dxfs',
    'tableStyles',
    'colors',
  ])
  for (const group of ['numFmts', 'dxfs', 'tableStyles'])
    check(!items.get(group)?.children.length, 'STYLE')
  for (const group of ['cellStyleXfs', 'cellXfs']) {
    const item = items.get(group)
    if (!item) continue
    const xf = single(item, 'xf')
    check(
      !xf.children.length &&
        ['fontId', 'borderId', 'fillId', 'numFmtId', 'xfId'].every(
          (key) => (xf.attrs[key] ?? '0') === '0',
        ),
      'STYLE',
    )
  }
  const fonts = items.get('fonts')
  if (fonts) {
    const f = sections(single(fonts, 'font'), [
      'sz',
      'name',
      'color',
      'family',
      'scheme',
      'charset',
    ])
    const color = f.get('color')
    check(!color || (color.attrs.theme === '1' && Object.keys(color.attrs).length === 1), 'STYLE')
    check(positive(f.get('sz')?.attrs.val), 'STYLE')
  }
  const fills = items.get('fills')
  if (fills) {
    const first = fills.children[0]
    check(first && first.tag === 'fill', 'STYLE')
    const pattern = single(first, 'patternFill')
    check(!pattern.children.length && (pattern.attrs.patternType ?? 'none') === 'none', 'STYLE')
  }
  if (items.has('cellStyles'))
    check(off(single(items.get('cellStyles')!, 'cellStyle').attrs.hidden), 'STYLE')
}

function layout(sheet: Element) {
  const parts = sections(sheet, [
    'sheetPr',
    'dimension',
    'sheetViews',
    'sheetFormatPr',
    'cols',
    'sheetData',
    'pageMargins',
  ])
  const props = parts.get('sheetPr')
  if (props) {
    check(off(props.attrs.filterMode), 'HIDDEN')
    const children = sections(props, ['outlinePr', 'pageSetUpPr', 'tabColor'])
    for (const item of children.values()) check(!item.children.length, 'STRUCTURE')
  }
  const views = parts.get('sheetViews')
  if (views) {
    const view = single(views, 'sheetView')
    check((view.attrs.showZeros ?? '1') !== '0' && view.attrs.showZeros !== 'false', 'HIDDEN')
    for (const child of view.children)
      check(['pane', 'selection'].includes(child.tag) && !child.children.length, 'STRUCTURE')
  }
  const format = parts.get('sheetFormatPr')
  if (format) {
    check(
      !format.children.length &&
        off(format.attrs.zeroHeight) &&
        positive(format.attrs.defaultRowHeight) &&
        positive(format.attrs.defaultColWidth) &&
        positive(format.attrs.baseColWidth),
      'HIDDEN',
    )
  }
  let last = 0
  for (const col of parts.get('cols')?.children ?? []) {
    attributes(col, ['min', 'max', 'width', 'customWidth', 'bestFit', 'hidden', 'style'])
    const min = Number(col.attrs.min),
      max = Number(col.attrs.max)
    check(
      col.tag === 'col' &&
        !col.children.length &&
        Number.isInteger(min) &&
        Number.isInteger(max) &&
        min > last &&
        max >= min &&
        max <= maxColumns &&
        off(col.attrs.hidden) &&
        positive(col.attrs.width) &&
        (col.attrs.style ?? '0') === '0',
      'HIDDEN',
    )
    last = max
  }
  check(!parts.get('pageMargins')?.children.length, 'STRUCTURE')
  return parts
}

function plain(node: Element) {
  const item = single(node, 't')
  attributes(item, ['xml:space'])
  check(
    !item.children.length &&
      ['preserve', 'default'].includes(item.attrs['xml:space'] ?? 'default') &&
      !/_x[\da-f]{4}_/i.test(item.text),
    'TEXT',
  )
  return item.text
}
function shared(node?: Element) {
  if (!node) return []
  attributes(node, ['count', 'uniqueCount'])
  check(
    node.children.length <= 65536 &&
      node.children.length > 0 &&
      (node.attrs.uniqueCount ?? String(node.children.length)) === String(node.children.length),
    'STRINGS',
  )
  const records = node.children.map((item) => {
    check(item.tag === 'si', 'STRINGS')
    return plain(item)
  })
  check(new Set(records).size === records.length, 'STRINGS')
  return records
}

// Move the decimal point in the stored representation. Never round a cell
// through a binary float or interpret it as a formatted date or currency.
function decimal(raw: string) {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[Ee]([+-]?\d{1,3}))?$/.exec(raw)
  check(raw.length <= 64 && match, 'NUMBER')
  const digits = match[2]! + (match[3] ?? '')
  const exponent = Number(match[4] ?? 0)
  const position = match[2]!.length + exponent
  const significant = digits.replace(/^0+/, '').replace(/0+$/, '')
  check(Math.abs(exponent) <= 308 && significant.length <= 15, 'NUMBER')
  if (!significant.length) return '0'
  const left =
    digits.slice(0, Math.max(position, 0)).padEnd(Math.max(0, position), '0').replace(/^0+/, '') ||
    '0'
  const right = ('0'.repeat(Math.max(0, -position)) + digits.slice(Math.max(position, 0))).replace(
    /0+$/,
    '',
  )
  check(left.length <= 15 && right.length <= 308, 'NUMBER')
  return match[1]! + left + (right ? '.' + right : '')
}

function column(index: number) {
  const letter = (i: number) => String.fromCharCode(i + 65)
  return (index >= 26 ? letter(Math.floor(index / 26) - 1) : '') + letter(index % 26)
}

type Mode = 'dataset' | 'template'
type TemplateCell = { value: string } | { formula: string; cache?: string }
type Template = { headers: string[]; rows: { cells: TemplateCell[] }[] }

function table<T>(
  sheet: Element,
  strings: Element | undefined,
  mode: Mode,
  read: (cell: Element, asValue: () => string) => T,
) {
  const parts = layout(sheet)
  const data = parts.get('sheetData')
  const template = mode === 'template'
  check(
    data &&
      data.children.length >= (template ? 2 : 3) &&
      data.children.length <= (template ? 33 : maxRows + 1),
    'LIMIT',
  )
  const width = data.children[0]!.children.length
  check(
    width >= 2 && width <= (template ? 16 : maxColumns) && data.children.length * width <= 65536,
    'LIMIT',
  )
  const dimension = parts.get('dimension')
  if (dimension)
    check(
      !dimension.children.length &&
        dimension.attrs.ref === 'A1:' + column(width - 1) + data.children.length,
      'RECTANGLE',
    )
  const pool = shared(strings)
  const used = new Set<number>()
  let refs = 0
  let size = 0
  function value(c: Element, header: boolean) {
    const type = c.attrs.t ?? 'n'
    check(!header || type === 'inlineStr' || type === 's', 'HEADER')
    if (type === 'inlineStr') return plain(single(c, 'is'))
    const item = single(c, 'v')
    check(!item.children.length && !Object.keys(item.attrs).length, 'VALUE')
    const text = item.text
    if (type === 's') {
      const i = Number(text)
      check(Number.isInteger(i) && String(i) === text && i >= 0 && i < pool.length, 'STRINGS')
      refs++
      used.add(i)
      return pool[i]!
    }
    if (type === 'b') {
      check(text === '0' || text === '1', 'VALUE')
      return text === '1' ? 'true' : 'false'
    }
    check(type === 'n', 'VALUE')
    return decimal(text)
  }
  function asText(c: Element, header: boolean) {
    const text = value(c, header)
    size += Buffer.byteLength(text)
    check(size <= 4 * 1024 * 1024, 'LIMIT')
    return text
  }
  function readRow<R>(row: Element, r: number, convert: (cell: Element) => R) {
    attributes(row, ['r', 'spans', 'hidden', 'ht', 'customHeight', 's', 'customFormat'])
    check(
      row.tag === 'row' && row.attrs.r === String(r + 1) && row.children.length === width,
      'RECTANGLE',
    )
    check(
      off(row.attrs.hidden) &&
        positive(row.attrs.ht) &&
        (row.attrs.s ?? '0') === '0' &&
        off(row.attrs.customFormat),
      'HIDDEN',
    )
    return row.children.map((cell, i) => {
      attributes(cell, ['r', 's', 't'])
      check(cell.tag === 'c' && cell.attrs.r === column(i) + (r + 1), 'RECTANGLE')
      check((cell.attrs.s ?? '0') === '0', 'STYLE')
      return convert(cell)
    })
  }
  const headers = readRow(data.children[0]!, 0, (c) => asText(c, true))
  if (template) {
    const names = headers.map(normalized)
    check(new Set(names).size === names.length && !names.some(sensitive), 'HEADER')
  }
  const rows = data.children
    .slice(1)
    .map((row, i) => readRow(row, i + 1, (c) => read(c, () => asText(c, false))))
  check(
    used.size === pool.length && (strings?.attrs.count ?? String(refs)) === String(refs),
    'STRINGS',
  )
  return { headers, rows }
}

async function read<T>(
  bytes: Buffer,
  mode: Mode,
  convert: (cell: Element, asValue: () => string) => T,
) {
  try {
    const result = await openSpreadsheet(bytes, mode)
    workbook(result.workbook, result.sheetId)
    if (result.styles) styles(result.styles)
    return table(result.sheet, result.strings, mode, convert)
  } catch (error) {
    if (error instanceof DatasetError) throw error
    throw new DatasetError('XLSX_PACKAGE')
  }
}

export async function readWorkbook(bytes: Buffer): Promise<Table> {
  return read(bytes, 'dataset', (_cell, asValue) => asValue())
}

// Return raw decoded formula text and any cached integer separately. Neither
// evaluating a formula nor trusting its cached answer belongs in the reader.
function templateCell(cell: Element): TemplateCell {
  check((cell.attrs.t ?? 'n') === 'n', 'VALUE')
  const [first, cache] = cell.children
  check(first && !first.children.length && !Object.keys(first.attrs).length, 'VALUE')
  if (first.tag === 'v') {
    check(cell.children.length === 1 && /^(?:0|-?[1-9]\d{0,5})$/.test(first.text), 'NUMBER')
    return { value: first.text }
  }
  const formula = first.text
  check(
    first.tag === 'f' && cell.children.length <= 2 && formula.trim() && !/^\s*=/.test(formula),
    'FORMULA',
  )
  if (!cache) return { formula }
  check(cache.tag === 'v' && !cache.children.length && !Object.keys(cache.attrs).length, 'VALUE')
  if (!cache.text) return { formula }
  check(/^(?:0|-?[1-9]\d{0,11})$/.test(cache.text), 'NUMBER')
  return { formula, cache: cache.text }
}

export async function readTemplate(bytes: Buffer): Promise<Template> {
  const { headers, rows } = await read(bytes, 'template', templateCell)
  return { headers, rows: rows.map((cells) => ({ cells })) }
}
