import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { readTemplate, readWorkbook } from '../dist/dataset/xlsx.js'
import { archive, workbookParts } from '../examples/xlsx/workbook.mjs'

const worksheet = 'xl/worksheets/sheet1.xml'
const book = 'xl/workbook.xml'
const headers = ['单价', '数量', '总计']
const base = workbookParts([headers, [999999, 0, 123], [-999999, 1, 456]])
function replace(parts, file, before, after) {
  const xml = parts[file].replace(before, after)
  assert.notEqual(xml, parts[file])
  return { ...parts, [file]: xml }
}
const modify = (before, after, parts = base) => replace(parts, worksheet, before, after)
const read = async (parts) => readTemplate(await archive(parts))
const formula = (contents) => modify('<v>123</v>', contents)
const reject = async (parts) => assert.rejects(read(parts), /^Error: DATASET_[A-Z_]+$/)

test('a template retains decoded formula text, including whitespace, without trusting caches', async () => {
  const parts = modify(
    '<v>456</v>',
    '<f>A3*B3</f><v>-999999999999</v>',
    formula('<f> IF(A2&lt;B2,0,A2&#42;B2) </f><v>0</v>'),
  )
  const bytes = await archive(parts)
  const original = Buffer.from(bytes)
  const template = {
    headers,
    rows: [
      {
        cells: [
          { value: '999999' },
          { value: '0' },
          { formula: ' IF(A2<B2,0,A2*B2) ', cache: '0' },
        ],
      },
      {
        cells: [{ value: '-999999' }, { value: '1' }, { formula: 'A3*B3', cache: '-999999999999' }],
      },
    ],
  }
  await Promise.all([
    readTemplate(bytes).then((result) => assert.deepEqual(result, template)),
    assert.rejects(readWorkbook(bytes), /DATASET_XLSX_FORMULA/),
  ])
  assert.deepEqual(bytes, original)
  assert.equal(
    (await read(formula('<f>A2</f><v>999999999999</v>'))).rows[0].cells[2].cache,
    '999999999999',
  )
  for (const ending of ['', '<v/>', '<v></v>']) {
    const text = '1'.repeat(256)
    const t = await read(formula('<f>' + text + '</f>' + ending))
    assert.deepEqual(t.rows[0].cells[2], { formula: text })
  }
})

test('only direct attribute-free plain formulas and an optional following plain numeric cache', async () => {
  for (const cell of [
    '',
    '<f/>',
    '<f> </f>',
    '<f>=A2</f>',
    '<f> =A2</f>',
    '<f>' + '1'.repeat(257) + '</f>',
    '<f t="shared">A2</f>',
    '<f ref="C2:C3" t="array">A2</f>',
    '<f xml:space="preserve">A2</f>',
    '<f><t>A2</t></f>',
    '<f>A2<v/></f>',
    '<f><![CDATA[A2]]></f>',
    '<f>A2</f><f>A3</f>',
    '<v>4</v><f>A2</f>',
    '<f>A2</f><v>4</v><v>5</v>',
    '<f>A2</f><v t="n">1</v>',
    '<f>A2</f><v><t>3</t></v>',
    '<f>A2</f><is/>',
    '<v><f>A2</f></v>',
    '<formula>A2</formula>',
    '<formula1>A2</formula1>',
  ])
    await reject(formula(cell))
  for (const type of ['str', 'b', 'inlineStr', 'd', 's', 'e']) {
    await reject(modify('<c r="C2">', '<c r="C2" t="' + type + '">', formula('<f>A2</f><v>1</v>')))
  }
  await reject(modify('<sheetData>', '<sheetData><f>A2</f>'))
  await reject(modify('<v>0</v>', '<f>A2</f>'))
  await reject(
    replace(
      base,
      book,
      '</workbook>',
      '<definedNames><definedName name="x">A2</definedName></definedNames></workbook>',
    ),
  )
  await reject(replace(base, book, '</workbook>', '<calcPr><f>A2</f></calcPr></workbook>'))
})

test('body inputs and caches require canonical integers; ordinary dataset semantics stay unchanged', async () => {
  for (const raw of [
    '',
    '-0',
    '-01',
    '00',
    '01',
    '+1',
    ' 2',
    '2 ',
    '2.0',
    '1e2',
    '0.4',
    'NaN',
    '1000000',
    '-1000000',
  ]) {
    await reject(modify('<v>123</v>', '<v>' + raw + '</v>'))
    if (raw && !['1000000', '-1000000'].includes(raw))
      await reject(formula('<f>A2</f><v>' + raw + '</v>'))
  }
  for (const raw of ['1000000000000', '-1000000000000'])
    await reject(formula('<f>A2</f><v>' + raw + '</v>'))
  for (const typed of ['123', '', true, 1.5, '=1+2']) {
    const parts = workbookParts([
      ['X', 'Y'],
      [1, typed],
      [2, 123],
    ])
    await reject(parts)
    assert.equal((await readWorkbook(await archive(parts))).rows[0][1], String(typed))
  }
})

test('single visible dense rectangle with string headers and 1..32 body rows by 2..16 columns', async () => {
  function matrix(width, height) {
    return workbookParts([
      Array.from({ length: width }, (_, i) => 'field' + i),
      ...Array.from({ length: height }, () => Array(width).fill(1)),
    ])
  }
  const upper = await read(matrix(16, 32))
  assert.equal(upper.rows.length, 32)
  assert.equal(upper.rows[31].cells.length, 16)
  await reject(matrix(17, 2))
  await reject(matrix(2, 33))
  const lower = modify('A1:B3', 'A1:B2', modify(/<row r="3">.*?<\/row>/, '', matrix(2, 2)))
  assert.equal((await read(lower)).rows.length, 1)
  await reject(modify(/<row r="2">.*?<\/row>/, '', lower))
  await reject(modify('<c r="A1" t="s">', '<c r="A1" t="n">'))
  await reject(modify('r="C2"', 'r="B2"'))
  await reject(modify('<row r="2">', '<row r="2" hidden="1">'))
  await reject(modify('<sheetData>', '<cols><col min="2" max="2" hidden="1"/></cols><sheetData>'))
  await reject(modify('</worksheet>', '<mergeCells/></worksheet>'))
  await reject(replace(base, book, '<sheet name=', '<sheet state="hidden" name='))
  for (const names of [
    ['a', 'Ａ'],
    ['x', ''],
    ['x', '密码'],
  ])
    await reject(workbookParts([names, [1, 2], [2, 3]]))
  for (const extra of [
    'xl/vbaProject.bin',
    'xl/worksheets/sheet2.xml',
    'xl/externalLinks/externalLink1.xml',
  ])
    await reject({ ...base, [extra]: 'unsupported' })
  await reject(modify('<worksheet ', '<!DOCTYPE worksheet><worksheet '))
  await reject(replace(base, '_rels/.rels', 'Target="', 'TargetMode="External" Target="'))
})

// Independent writers generate only a synthetic matrix, entirely in memory.
const sample = String.raw`
import sys
if sys.path and not sys.path[0]:
    sys.path.pop(0)
import io
out=io.BytesIO()
labels=['单价', '数量', '总计']
if sys.argv[1] == 'openpyxl':
    from openpyxl import Workbook
    book=Workbook()
    book.active.append(labels)
    book.active.append([19, 10, '=A2*B2'])
    book.save(out)
else:
    from xlsxwriter import Workbook
    with Workbook(out, {'in_memory': True}) as book:
        sheet=book.add_worksheet()
        sheet.write_row(0,0,labels)
        sheet.write_row(1,0,[19,10])
        sheet.write_formula(1,2,'=A2*B2',None,190)
sys.stdout.buffer.write(out.getvalue())
`
for (const writer of ['openpyxl', 'xlsxwriter'])
  test(
    'one real ' + writer + ' formula row with independently encoded headers and cache',
    {
      skip:
        process.env.ANY2MCP_XLSX_REFERENCE !== '1' &&
        'opt in with ANY2MCP_XLSX_REFERENCE=1 and both Python writers',
    },
    async () => {
      const { stdout } = await promisify(execFile)('python3', ['-B', '-c', sample, writer], {
        encoding: 'buffer',
        timeout: 10000,
      })
      const total =
        writer === 'openpyxl' ? { formula: 'A2*B2' } : { formula: 'A2*B2', cache: '190' }
      assert.deepEqual(await readTemplate(stdout), {
        headers,
        rows: [{ cells: [{ value: '19' }, { value: '10' }, total] }],
      })
      await assert.rejects(readWorkbook(stdout), /DATASET_XLSX_FORMULA/)
    },
  )
