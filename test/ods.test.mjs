import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call, withClient } from '../dist/client.js'
import { decode } from '../dist/dataset/reader.js'
import { learnDataset, loadDatasets } from '../dist/dataset/index.js'
import { commands } from '../examples/walkthrough/support.mjs'
import { archive, workbookParts, writeWorkbook } from '../examples/ods/workbook.mjs'

const rows = [
  ['编号', '展品', '重量', '上架'],
  ['001', '  青花瓷 & 山水\n画\t卷 ', 12.5, true],
  ['002', '竹简', -2, false],
]
const parts = workbookParts(rows)
const content = 'content.xml',
  manifest = 'META-INF/manifest.xml'
const read = async (data) => decode(await archive(data), 'ods')
const expected = (rows) => ({ headers: rows[0], rows: rows.slice(1).map((row) => row.map(String)) })
function change(from, to, part = content) {
  const next = parts[part].replace(from, to)
  assert.notEqual(next, parts[part])
  return { ...parts, [part]: next }
}

test('ODS CLI and MCP grant only an exact snapshot and projection', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ods-cli-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'private-catalog.ods')
  await writeWorkbook(file, rows)
  const bytes = await readFile(file)
  assert.deepEqual(bytes, await archive(parts))
  const { run, read } = commands(root)
  const name = 'find_piece'
  const r = await run(
    'learn-dataset',
    file,
    '--name',
    name,
    '--column',
    '重量',
    '--column',
    '展品',
    '--tools',
    'tools',
  )
  assert.equal(r.format, 'ods')
  assert.equal(r.authorization, 'none')
  assert.equal(r.automatic, true)
  assert.equal(r.keyColumn, 1)
  assert.deepEqual(r.selected, [3, 2])
  const doc = await read('tools/' + name + '.json')
  assert.equal(doc.contract.format, 'ods')
  assert.doesNotMatch(
    JSON.stringify(doc),
    /编号|展品|重量|竹简|青花瓷|private-catalog|content\.xml|\/Users\//,
  )
  await assert.rejects(
    run('call', name, '{"key":"002"}', '--only', name, '--tools', 'tools'),
    (e) => !e.stdout && e.stderr.includes('all required grants'),
  )
  const grant = { allowOrigin: [], allowWrite: [], allowDataset: [file], only: [name] }
  await withClient(join(root, 'tools'), grant, async (client) => {
    const list = await client.listTools()
    assert.deepEqual(
      list.tools.map((t) => t.name),
      [name],
    )
    assert.equal(list.tools[0].annotations.readOnlyHint, true)
    assert.deepEqual(await call(client, name, { key: '002' }), { value_1: '-2', value_2: '竹简' })
    await assert.rejects(call(client, name, { key: '2' }), /DATASET_NOT_FOUND/)
    await assert.rejects(call(client, name, { key: '002', path: file }))
    assert.deepEqual(await readFile(file), bytes)
    assert.deepEqual((await readdir(root)).sort(), ['private-catalog.ods', 'tools'])
    await writeFile(file, await archive(change('竹简', '翡翠')))
    await assert.rejects(call(client, name, { key: '002' }), /DATASET_CHANGED/)
  })
  await writeFile(file, await archive(change('002', '001')))
  await assert.rejects(learnDataset(file, name), /DATASET_DUPLICATE_KEY/)
  await writeFile(file, await archive(change('上架', '密码')))
  await assert.rejects(loadDatasets([file]), /DATASET_SENSITIVE_COLUMN/)
})

test('ODS preserves explicit whitespace, simple numeric, boolean, blank and bounded repeated values', async () => {
  assert.deepEqual(await read(parts), expected(rows))
  const repeated = change(
    /<table:table-cell office:value-type="float" office:value="-2".*?<\/table:table-row>/,
    '<table:table-cell table:number-columns-repeated="2"/></table:table-row>',
  )
  assert.deepEqual((await read(repeated)).rows[1], ['002', '竹简', '', ''])
  const twice = change(
    '<table:table-row><table:table-cell office:value-type="string"><text:p>002',
    '<table:table-row table:number-rows-repeated="2"><table:table-cell office:value-type="string"><text:p>002',
  )
  assert.deepEqual((await read(twice)).rows[2], rows[2].map(String))
  await assert.rejects(read(change('重量', '展品')), /DATASET_DUPLICATE_COLUMN/)
})

test('ODS rejects formulas, ambiguous display, hidden or merged data, links and second sheets', async () => {
  const wrong = [
    ['<table:table-cell ', '<table:table-cell table:formula="of:=1+1" '],
    ['<table:table-cell ', '<table:table-cell table:number-columns-spanned="2" '],
    ['<table:table-row>', '<table:table-row table:visibility="collapse">'],
    ['<table:table-column ', '<table:table-column table:visibility="filter" '],
    ['<table:table ', '<table:table table:display="false" '],
    ['<table:table ', '<table:table table:style-name="unknown" '],
    ['<office:body>', '<office:scripts><office:script/></office:scripts><office:body>'],
    [
      '<office:body>',
      '<office:automatic-styles xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"><style:style style:name="hidden" style:family="table"><style:table-properties table:display="false"/></style:style></office:automatic-styles><office:body>',
    ],
    ['</office:spreadsheet>', '<table:table table:name="more"/></office:spreadsheet>'],
    [
      '<text:p>竹简',
      '<text:p><text:a xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="https://example.invalid/">竹简</text:a>',
    ],
    ['<text:p>竹简', '<text:p><text:span>竹简</text:span>'],
    ['<text:p>12.5', '<text:p>12.4'],
    ['office:value="-2"', 'office:value="-2" office:string-value="not a number"'],
    ['office:value-type="float"', 'office:value-type="date"'],
    ['office:boolean-value="false"', 'office:boolean-value="true"'],
    ['xmlns:table="urn:oasis', 'xmlns:table="urn:example'],
    ['<table:table-row>', '<table:table-row><table:covered-table-cell/>'],
  ]
  for (const [from, to] of wrong) await assert.rejects(read(change(from, to)), /DATASET_ODS_/, from)
})

test('ODS bounds repetitions, XML nesting and inflated data before expanding values', async () => {
  for (const [from, to] of [
    ['text:c="2"', 'text:c="999999999999"'],
    ['table:number-columns-repeated="4"', 'table:number-columns-repeated="65"'],
    ['<table:table-cell ', '<table:table-cell table:number-columns-repeated="999999999" '],
    ['<table:table-row>', '<table:table-row table:number-rows-repeated="2049">'],
    ['竹简', '<text:s text:c="4096"/>a'],
    ['竹简', '<text:s>'.repeat(25) + '</text:s>'.repeat(25)],
    ['竹简', 'x'.repeat(4 * 1024 * 1024)],
  ])
    await assert.rejects(read(change(from, to)), /DATASET_ODS_LIMIT/)
  const tooMuch = change('竹简', '<text:s text:c="4096"/>')
  tooMuch[content] = tooMuch[content].replace(
    /<table:table-row>(?=[^>]*><text:p>002)/,
    '<table:table-row table:number-rows-repeated="1200">',
  )
  await assert.rejects(read(tooMuch), /DATASET_ODS_LIMIT/)
})

test('ODS rejects noncanonical ZIP, damaged records, macros and dangerous XML in any recognized part', async () => {
  for (const data of [
    { ...parts, mimetype: 'application/zip' },
    { ...parts, 'Basic/script.xml': '<xml/>' },
    { ...parts, 'Pictures/extra.png': 'extra' },
    { ...parts, 'styles.xml': '<xml/>' },
    change('text/xml', 'application/octet-stream', manifest),
    change('manifest:full-path="content.xml"', 'manifest:full-path="/"', manifest),
    change(
      'manifest:media-type="text/xml"/>',
      'manifest:media-type="text/xml"><manifest:encryption-data/></manifest:file-entry>',
      manifest,
    ),
    change(
      '<office:document-content',
      '<!DOCTYPE doc [<!ENTITY test "x">]><office:document-content',
    ),
    change(
      '<manifest:manifest',
      '<?xml-stylesheet href="file:///ignored" ?><manifest:manifest',
      manifest,
    ),
    change('竹简', '<![CDATA[竹简]]>'),
  ])
    await assert.rejects(read(data), /DATASET_ODS_/)
  const bytes = await archive(parts)
  for (const offset of [6, 14, 30, bytes.indexOf(parts.mimetype), bytes.length - 22]) {
    const corrupted = Buffer.from(bytes)
    corrupted[offset] ^= 1
    await assert.rejects(decode(corrupted, 'ods'), /DATASET_ODS_PACKAGE/)
  }
})

test('ODS verifies auxiliary XML even when it is declared in the manifest', async () => {
  const names =
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"'
  const doc = change(
    '</manifest:manifest>',
    '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>',
    manifest,
  )
  function styles(body) {
    return {
      ...doc,
      'styles.xml':
        '<office:document-styles ' +
        names +
        ' office:version="1.3"><office:styles>' +
        body +
        '</office:styles></office:document-styles>',
    }
  }
  assert.deepEqual(
    await read(styles('<style:style style:name="Default" style:family="table-cell"/>')),
    expected(rows),
  )
  for (const body of [
    '<style:style style:family="table-cell" style:name="Default"><style:table-cell-properties style:cell-protect="hidden-and-protected"/></style:style>',
    '<style:background-image xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="https://example.invalid/"/>',
    '<style:style style:family="table-row" style:name="invisible"/>',
    '<office:scripts/>',
    '<?unsafe instruction?>',
  ])
    await assert.rejects(read(styles(body)), /DATASET_ODS_/)
})

test(
  'Independent headless Calc export agrees with synthetic fixture and rejects descriptor corruption',
  { skip: process.env.ANY2MCP_ODS_REFERENCE !== '1' },
  async (t) => {
    const { referenceWorkbook, referenceRows } = await import('../examples/ods/reference.mjs')
    const reference = await referenceWorkbook()
    assert.deepEqual(await decode(reference, 'ods'), expected(referenceRows))
    assert.deepEqual(await read(workbookParts(referenceRows)), expected(referenceRows))
    const root = await mkdtemp(join(tmpdir(), 'calc-export-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const file = join(root, 'exported.ods')
    await writeFile(file, reference, { flag: 'wx', mode: 0o600 })
    await commands(root).run(
      'learn-dataset',
      file,
      '--name',
      'part_width',
      '--column',
      'width',
      '--tools',
      'tools',
    )
    const grant = { allowOrigin: [], allowWrite: [], allowDataset: [file], only: ['part_width'] }
    await withClient(join(root, 'tools'), grant, async (client) => {
      assert.deepEqual(await call(client, 'part_width', { key: '002' }), { value: '9.125' })
    })
    const offset = reference.indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]))
    if (offset >= 0) {
      reference[offset + 4] ^= 1
      await assert.rejects(decode(reference, 'ods'), /DATASET_ODS_PACKAGE/)
    }
  },
)
