import { attrs, check, content, type Element } from './ods-package.js'
import { DatasetError, maxColumns, maxRows, type Table } from './reader.js'

function count(value: string | undefined, limit: number) {
  if (value === undefined) return 1
  check(/^[1-9]\d{0,3}$/.test(value) && Number(value) <= limit, 'LIMIT')
  return Number(value)
}

function single(n: Element, tag: string) {
  check(n.children.length === 1 && n.children[0]!.tag === tag)
  return n.children[0]!
}
function sections(n: Element, tags: string[]) {
  const result = new Map<string, Element>()
  for (const child of n.children) {
    check(tags.includes(child.tag) && !result.has(child.tag))
    result.set(child.tag, child)
  }
  return result
}
function dimension(value: string | undefined) {
  check(
    value && /^\d{1,4}(?:\.\d{1,6})?(?:cm|mm|in|pt)$/.test(value) && parseFloat(value) > 0,
    'STYLE',
  )
}

// Only simple visible sheet/axis dimensions and Calc's literal text style.
// An unknown reference cannot silently inherit a different style.
function styles(root?: Element) {
  const refs = new Map<string, string>([['Default', 'table-cell']])
  if (root) attrs(root)
  for (const n of root?.children ?? []) {
    const name = n.attrs['style:name']
    check(name && !refs.has(name), 'STYLE')
    if (n.tag === 'number:text-style') {
      attrs(n, 'style:name')
      const child = single(n, 'number:text-content')
      attrs(child)
      check(!child.children.length, 'STYLE')
      refs.set(name, 'text')
      continue
    }
    check(n.tag === 'style:style', 'STYLE')
    const family = n.attrs['style:family']
    check(family, 'STYLE')
    refs.set(name, family)
    if (family === 'table-cell') {
      attrs(n, 'style:name', 'style:family', 'style:parent-style-name', 'style:data-style-name')
      check(
        !n.children.length &&
          n.attrs['style:parent-style-name'] === 'Default' &&
          refs.get(n.attrs['style:data-style-name'] ?? '') === 'text',
        'STYLE',
      )
      continue
    }
    attrs(n, 'style:name', 'style:family', 'style:master-page-name')
    check((n.attrs['style:master-page-name'] ?? 'Default') === 'Default', 'STYLE')
    const props = single(n, 'style:' + family + '-properties')
    check(!props.children.length, 'STYLE')
    if (family === 'table') {
      attrs(props, 'table:display', 'style:writing-mode')
      check((props.attrs['table:display'] ?? 'true') === 'true', 'STYLE')
    } else if (family === 'table-column') {
      attrs(props, 'fo:break-before', 'style:column-width')
      dimension(props.attrs['style:column-width'])
    } else {
      check(family === 'table-row', 'STYLE')
      attrs(props, 'fo:break-before', 'style:row-height', 'style:use-optimal-row-height')
      dimension(props.attrs['style:row-height'])
    }
  }
  return (n: Element, family: string) => {
    if (family === 'table-row' || family === 'table-column')
      check((n.attrs['table:visibility'] ?? 'visible') === 'visible', 'HIDDEN')
    const ref = n.attrs['table:style-name']
    if (ref !== undefined) check(refs.get(ref) === family, 'STYLE')
    const cell = n.attrs['table:default-cell-style-name']
    if (cell !== undefined) check(refs.get(cell) === 'table-cell', 'STYLE')
  }
}

function cell(n: Element, header: boolean) {
  check(n.tag === 'table:table-cell', 'CELL')
  attrs(
    n,
    'table:number-columns-repeated',
    'table:style-name',
    'office:value-type',
    'calcext:value-type',
    'office:value',
    'office:boolean-value',
  )
  const type = n.attrs['office:value-type']
  check((n.attrs['calcext:value-type'] ?? type) === type && (!header || type === 'string'), 'TYPE')
  const number = n.attrs['office:value'],
    boolean = n.attrs['office:boolean-value']
  if (
    type === undefined &&
    !header &&
    !n.children.length &&
    number === undefined &&
    boolean === undefined
  )
    return ''
  const p = single(n, 'text:p')
  attrs(p)
  check(
    p.children.every((c) => !c.children.length),
    'TEXT',
  )
  if (type === 'string') {
    check(number === undefined && boolean === undefined, 'TYPE')
    return p.text
  }
  if (type === 'float') {
    check(
      number !== undefined &&
        boolean === undefined &&
        /^-?(0|[1-9]\d*)(?:\.\d+)?$/.test(number) &&
        number.replace(/[.-]/g, '').length <= 15 &&
        p.text === number,
      'NUMBER',
    )
    return number
  }
  check(
    type === 'boolean' &&
      number === undefined &&
      (boolean === 'true' || boolean === 'false') &&
      p.text === boolean.toUpperCase(),
    'TYPE',
  )
  return boolean
}

function sheet(root: Element): Table {
  const sectionsByName = sections(root, [
    'office:scripts',
    'office:font-face-decls',
    'office:automatic-styles',
    'office:body',
  ])
  const scripts = sectionsByName.get('office:scripts')
  if (scripts) {
    attrs(scripts)
    check(!scripts.children.length, 'SCRIPT')
  }
  const fonts = sectionsByName.get('office:font-face-decls')
  if (fonts) {
    attrs(fonts)
    for (const font of fonts.children) {
      check(font.tag === 'style:font-face' && !font.children.length, 'STYLE')
      attrs(font, 'style:name', 'svg:font-family', 'style:font-family-generic', 'style:font-pitch')
    }
  }
  const verify = styles(sectionsByName.get('office:automatic-styles'))
  const body = sectionsByName.get('office:body')
  check(body, 'SHEET')
  attrs(body)
  const spreadsheet = single(body, 'office:spreadsheet')
  attrs(spreadsheet)
  const items = sections(spreadsheet, [
    'table:calculation-settings',
    'table:table',
    'table:named-expressions',
  ])
  const calculation = items.get('table:calculation-settings')
  if (calculation) {
    attrs(
      calculation,
      'table:automatic-find-labels',
      'table:use-regular-expressions',
      'table:use-wildcards',
      'table:null-year',
    )
    check(!calculation.children.length, 'SHEET')
  }
  const expressions = items.get('table:named-expressions')
  if (expressions) {
    attrs(expressions)
    check(!expressions.children.length, 'SHEET')
  }
  const table = items.get('table:table')
  check(table && table.attrs['table:name']?.trim(), 'SHEET')
  attrs(table, 'table:name', 'table:style-name')
  verify(table, 'table')
  const rows: string[][] = []
  let width = 0,
    total = 0
  for (const n of table.children) {
    if (n.tag === 'table:table-column') {
      check(!rows.length && !n.children.length, 'COLUMN')
      attrs(
        n,
        'table:style-name',
        'table:number-columns-repeated',
        'table:default-cell-style-name',
        'table:visibility',
      )
      verify(n, 'table-column')
      width += count(n.attrs['table:number-columns-repeated'], maxColumns)
      check(width <= maxColumns, 'LIMIT')
      continue
    }
    check(n.tag === 'table:table-row' && width >= 2, 'ROW')
    attrs(
      n,
      'table:style-name',
      'table:number-rows-repeated',
      'table:default-cell-style-name',
      'table:visibility',
    )
    verify(n, 'table-row')
    const repeat = count(n.attrs['table:number-rows-repeated'], maxRows)
    check(
      (rows.length || repeat === 1) &&
        rows.length + repeat <= maxRows + 1 &&
        (rows.length + repeat) * width <= 65536,
      'LIMIT',
    )
    const row: string[] = []
    for (const current of n.children) {
      const copies = count(current.attrs['table:number-columns-repeated'], width)
      check(row.length + copies <= width, 'LIMIT')
      verify(current, 'table-cell')
      const value = cell(current, !rows.length)
      total += Buffer.byteLength(value) * copies * repeat
      check(total <= 4 * 1024 * 1024, 'LIMIT')
      for (let i = 0; i < copies; i++) row.push(value)
    }
    check(row.length === width, 'ROW')
    for (let i = 0; i < repeat; i++) rows.push(row.slice())
  }
  const headers = rows.shift()
  check(headers && rows.length >= 2, 'ROW')
  return { headers, rows }
}
export async function readOds(bytes: Buffer): Promise<Table> {
  try {
    return sheet(await content(bytes))
  } catch (error) {
    if (error instanceof DatasetError) throw error
    throw new DatasetError('ODS_PACKAGE')
  }
}
