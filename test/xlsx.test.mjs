import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { learned } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'
import { datasetContract, learnDataset, loadDatasets, runDataset } from '../dist/dataset/index.js'
import { decode } from '../dist/dataset/reader.js'
import { rebind } from '../dist/generate/rebind.js'
import { commands } from '../examples/walkthrough/support.mjs'
import { archive, workbookParts, writeWorkbook } from '../examples/xlsx/workbook.mjs'

const rows = [
  ['编号', '展厅', '价格', '可借'],
  ['001', '兰亭 & 月  ', 10.1, true],
  ['002', '暮雪\n新展', 2.75, false],
]
const expected = { headers: rows[0], rows: rows.slice(1).map((r) => r.map(String)) }
const sheet = 'xl/worksheets/sheet1.xml'
const strings = 'xl/sharedStrings.xml'
const book = 'xl/workbook.xml'
const rels = 'xl/_rels/workbook.xml.rels'
const parts = workbookParts(rows)
const read = async (parts) => decode(await archive(parts), 'xlsx')
function changed(name, from, to) {
  const text = parts[name].replace(from, to)
  assert.notEqual(text, parts[name])
  return { ...parts, [name]: text }
}
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-xlsx-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('XLSX CLI learns a projection and real MCP refuses stale bytes or unapproved calls', async (t) => {
  const root = await folder(t)
  const file = join(root, 'works.xlsx')
  await writeWorkbook(file, rows)
  const { run, read } = commands(root)
  const result = await run(
    'learn-dataset',
    'works.xlsx',
    '--name',
    'details',
    '--column',
    '价格',
    '--column',
    '展厅',
    '--column',
    '可借',
    '--tools',
    'tools',
  )
  assert.equal(result.authorization, 'none')
  assert.equal(result.format, 'xlsx')
  assert.equal(result.automatic, true)
  assert.equal(result.keyColumn, 1)
  assert.deepEqual(result.selected, [3, 2, 4])
  const document = await read('tools/details.json')
  const raw = JSON.stringify(document)
  assert.doesNotMatch(raw, /编号|展厅|价格|可借|兰亭|暮雪|works\.xlsx|sheet1|sharedStrings/)
  assert.ok(!raw.includes(root))
  assert.equal(document.contract.format, 'xlsx')
  await assert.rejects(
    run('call', 'details', '{"key":"001"}', '--only', 'details', '--tools', 'tools'),
    (e) => e.stdout === '' && e.stderr.includes('all required grants'),
  )
  const options = { allowOrigin: [], allowWrite: [], allowDataset: [file], only: ['details'] }
  const original = await readFile(file)
  await withClient(join(root, 'tools'), options, async (client) => {
    const catalog = await client.listTools()
    assert.deepEqual(
      catalog.tools.map((x) => x.name),
      ['details'],
    )
    assert.equal(catalog.tools[0].annotations.readOnlyHint, true)
    assert.deepEqual(await call(client, 'details', { key: '002' }), {
      value_1: '2.75',
      value_2: '暮雪\n新展',
      value_3: 'false',
    })
    await assert.rejects(call(client, 'details', { key: '2' }), /DATASET_NOT_FOUND/)
    await assert.rejects(call(client, 'details', { key: '002', sheet: 'extra' }))
    assert.deepEqual(await readFile(file), original)
    assert.deepEqual((await readdir(root)).sort(), ['tools', 'works.xlsx'])
    await writeFile(file, await archive(changed(strings, '兰亭', '夏夜')))
    await assert.rejects(call(client, 'details', { key: '001' }), /DATASET_CHANGED/)
  })
})

test('shared and inline strings retain values, decimal expansion is exact and column names can reach BL', async () => {
  assert.deepEqual(await read(parts), expected)
  const asInline = changed(
    sheet,
    '<c r="C3"><v>2.75</v></c>',
    '<c r="C3" t="inlineStr"><is><t xml:space="preserve"> 桥 &amp; 雨&#10; </t></is></c>',
  )
  assert.equal((await read(asInline)).rows[1][2], ' 桥 & 雨\n ')
  for (const [value, want] of [
    ['1.23456789012345E-7', '0.000000123456789012345'],
    ['123400.00000', '123400'],
    ['-0.00000', '0'],
    ['-2.001e+02', '-200.1'],
    ['0.00000000000000100', '0.000000000000001'],
    ['999999999999999', '999999999999999'],
  ])
    assert.equal(
      (await read(changed(sheet, '<v>2.75</v>', '<v>' + value + '</v>'))).rows[1][2],
      want,
    )
  const wide = rows.map((r, i) => [
    ...r,
    ...Array.from({ length: 60 }, (_, n) => (i ? '=1+2' : 'field' + n)),
  ])
  const table = await read(workbookParts(wide))
  assert.equal(table.headers.length, 64)
  assert.equal(table.rows[0][63], '=1+2')
})

test('dataset column checks, explicit keys, digest grants and snapshot rotation apply to XLSX', async (t) => {
  const root = await folder(t)
  const first = join(root, 'one.xlsx'),
    second = join(root, 'two.xlsx')
  const a = [
    ['item', 'hall', 'price'],
    ['A1', 'North', 10],
    ['A2', 'West', 11],
  ]
  await writeWorkbook(first, a)
  await writeWorkbook(second, [
    ['price', 'item', 'hall'],
    [10, 'A1', 'North'],
    [12, 'A2', 'East'],
  ])
  await assert.rejects(learnDataset(first, 'price'), /DATASET_AMBIGUOUS_KEY/)
  const spec = await learnDataset(first, 'price', { key: 'item', columns: ['price'] })
  const { contract } = spec
  assert.equal(contract.automatic, false)
  for (const name of ['file', 'sheet', 'formula', 'range'])
    assert.equal(datasetContract.safeParse({ ...contract, [name]: 'extra' }).success, false)
  const tool = learned({ ...spec, origin: 'file:dataset', path: '/price' })
  const datasets = await loadDatasets([first, second])
  const pair = [[...datasets.keys()].join('=')]
  const checked = { tasks: [{ original: { tools: [tool] } }], grants: { datasets } }
  await assert.rejects(rebind(checked, pair), /REFRESH_SNAPSHOT_COLUMNS/)
  const updates = await rebind(checked, pair, true)
  const next = updates.get(tool.evidence.fingerprint).contract
  assert.equal(next.keyColumn, 2)
  assert.deepEqual(next.selected, [1])
  assert.deepEqual(await runDataset(contract, { key: 'A2' }, datasets), { value: '11' })
  assert.deepEqual(await runDataset(next, { key: 'A2' }, datasets), { value: '12' })
  await assert.rejects(
    runDataset(next, { key: 'A2' }, await loadDatasets([first])),
    /DATASET_NOT_APPROVED/,
  )
  const data = join(root, 'bad.xlsx')
  for (const [records, code] of [
    [
      [
        ['id', 'hall'],
        ['A1', 'North'],
        ['A1', 'East'],
      ],
      'DUPLICATE_KEY',
    ],
    [
      [
        ['id', 'hall'],
        [1, 'North'],
        ['1', 'East'],
      ],
      'DUPLICATE_KEY',
    ],
    [[['id', 'hall', 'ＨＡＬＬ'], ...a.slice(1)], 'DUPLICATE_COLUMN'],
    [[['id', 'hall', '邮箱'], ...a.slice(1)], 'SENSITIVE_COLUMN'],
  ]) {
    await writeFile(data, await archive(workbookParts(records)))
    await assert.rejects(learnDataset(data, 'lookup', { columns: ['hall'] }), {
      message: 'DATASET_' + code,
    })
  }
})

test('one visible explicit rectangle rejects hidden data, formulas, missing or ambiguous cells and non-default styles', async () => {
  for (const [name, from, to] of [
    [book, 'sheetId="1"', 'sheetId="1" state="hidden"'],
    [book, 'sheetId="1"', 'sheetId="1" state="veryHidden"'],
    [book, '</sheets>', '<sheet sheetId="2" name="Other" r:id="rId2"/></sheets>'],
    [
      book,
      '</workbook>',
      '<definedNames><definedName name="Other">A2</definedName></definedNames></workbook>',
    ],
    [book, 'r:id="rId1"', 'r:id="rId2"'],
    [sheet, '<row r="2">', '<row r="2" hidden="1">'],
    [sheet, '<row r="2">', '<row r="2" ht="0">'],
    [sheet, '<sheetData>', '<cols><col min="3" max="3" hidden="true"/></cols><sheetData>'],
    [sheet, '<sheetData>', '<sheetFormatPr zeroHeight="1"/><sheetData>'],
    [sheet, '<sheetData>', '<sheetViews><sheetView showZeros="0"/></sheetViews><sheetData>'],
    [sheet, '</worksheet>', '<mergeCells><mergeCell ref="B2:C2"/></mergeCells></worksheet>'],
    [sheet, '</worksheet>', '<autoFilter ref="A1:D3"/></worksheet>'],
    [sheet, '</worksheet>', '<hyperlinks/></worksheet>'],
    [sheet, '<v>2.75</v>', '<f>1+1</f><v>2.75</v>'],
    [sheet, '<c r="C3">', '<c r="C3" s="1">'],
    [sheet, 'r="C3"', 'r="C2"'],
    [sheet, '<row r="3">', '<row r="4">'],
    [sheet, '<c r="C3"><v>2.75</v></c>', ''],
    [sheet, 'A1:D3', 'A1:B2'],
    [sheet, '<c r="A1" t="s">', '<c r="A1" t="n">'],
    [sheet, '<c r="C3">', '<c r="C3" t="d">'],
    [sheet, 't="b"><v>1', 't="b"><v>2'],
    [sheet, '<v>0</v>', '<v>99</v>'],
    [strings, '兰亭', '_x0020_兰亭'],
    [strings, '</sst>', '<si><t>unused</t></si></sst>'],
    [strings, 'count="8"', 'count="7"'],
    [strings, '<si>', '<si><r><t>extra</t></r>'],
  ])
    await assert.rejects(read(changed(name, from, to)), /^Error: DATASET_XLSX_[A-Z]+$/)
  for (const raw of [
    '1e309',
    '1e15',
    '001',
    '-1.2345678901234567',
    'NaN',
    'Infinity',
    '9007199254740993',
  ])
    await assert.rejects(
      read(changed(sheet, '<v>2.75</v>', '<v>' + raw + '</v>')),
      /DATASET_XLSX_NUMBER/,
    )
})

test('package reader rejects unknown parts, external references, macros, XML directives, wrong namespaces and corrupt archives', async () => {
  for (const name of [
    'xl/vbaProject.bin',
    'xl/externalLinks/externalLink1.xml',
    'xl/worksheets/sheet2.xml',
    'xl/worksheets/_rels/sheet1.xml.rels',
    'customXml/item1.xml',
  ])
    await assert.rejects(read({ ...parts, [name]: 'unsupported' }), /DATASET_XLSX_PACKAGE/)
  for (const [name, from, to] of [
    ['[Content_Types].xml', 'spreadsheetml.sheet.main+xml', 'ms-excel.sheet.macroEnabled.main+xml'],
    ['_rels/.rels', 'Target="', 'TargetMode="External" Target="'],
    [rels, 'worksheets/sheet1.xml', 'unlisted/sheet.xml'],
    [rels, 'Id="rId2"', 'Id="rId1"'],
    [book, '<workbook ', '<!DOCTYPE workbook><workbook '],
    [sheet, '<worksheet ', '<?example ignored?><worksheet '],
    [strings, 'spreadsheetml/2006/main', 'spreadsheetml/2006/other'],
    [strings, '兰亭', '&unknown;'],
  ])
    await assert.rejects(read(changed(name, from, to)), /DATASET_XLSX_(XML|PACKAGE)/)
  const valid = await archive(parts)
  await assert.rejects(decode(valid.subarray(0, valid.length - 1), 'xlsx'), /DATASET_XLSX_PACKAGE/)
  await assert.rejects(decode(Buffer.alloc(30), 'xlsx'), /DATASET_XLSX_PACKAGE/)
  const bad = Buffer.from(valid)
  bad[30] = 65
  await assert.rejects(decode(bad, 'xlsx'), /DATASET_XLSX_PACKAGE/)
})

test('compressed input, expanded XML, referenced text, cell size and sheet geometry have separate bounds', async (t) => {
  const root = await folder(t)
  const file = join(root, 'large.xlsx')
  await writeFile(file, Buffer.alloc(512 * 1024 + 1))
  await assert.rejects(learnDataset(file, 'lookup'), /DATASET_SOURCE/)
  await assert.rejects(
    read({ ...parts, [strings]: ' '.repeat(4 * 1024 * 1024) }),
    /DATASET_XLSX_LIMIT/,
  )
  await assert.rejects(read(changed(strings, '兰亭', 'A'.repeat(4097))), /DATASET_XLSX_LIMIT/)
  const repeated = [
    ['id', 'label'],
    ...Array.from({ length: 1025 }, (_, i) => [i, 'A'.repeat(4096)]),
  ]
  await assert.rejects(read(workbookParts(repeated)), /DATASET_XLSX_LIMIT/)
  await assert.rejects(
    read(changed(sheet, '</sheetData>', '<row/>'.repeat(2047) + '</sheetData>')),
    /DATASET_XLSX_LIMIT/,
  )
  await assert.rejects(
    read(changed(sheet, '</row>', '<c/>'.repeat(61) + '</row>')),
    /DATASET_XLSX_LIMIT/,
  )
})

for (const writer of ['openpyxl', 'xlsxwriter'])
  test(
    'independent ' + writer + ' export matches the source matrix',
    {
      skip:
        process.env.ANY2MCP_XLSX_REFERENCE !== '1' &&
        'opt in with ANY2MCP_XLSX_REFERENCE=1 and both Python writers',
    },
    async (t) => {
      const root = await folder(t)
      const file = join(root, 'from-writer.xlsx')
      const { stdout } = await promisify(execFile)(
        'python3',
        ['-B', 'examples/xlsx/reference.py', writer],
        { encoding: 'buffer', timeout: 10000 },
      )
      assert.deepEqual(await decode(stdout, 'xlsx'), expected)
      await writeFile(file, stdout)
      const { contract } = await learnDataset(file, 'item', { columns: ['展厅', '价格', '可借'] })
      assert.deepEqual(await runDataset(contract, { key: '001' }, await loadDatasets([file])), {
        value_1: '兰亭 & 月  ',
        value_2: '10.1',
        value_3: 'true',
      })
    },
  )
