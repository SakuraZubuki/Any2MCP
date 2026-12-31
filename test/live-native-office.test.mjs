import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { text } from 'node:stream/consumers'
import { SaxesParser } from 'saxes'
import { fromBufferPromise } from 'yauzl'
import { z } from 'zod'
import { readOds } from '../dist/dataset/ods.js'
import { discoverOffice, nativeOfficeText, nativeOfficeRows } from '../dist/live/native-office.js'
import { officeFormats, writerFormats } from '../dist/live/native-office-registry.js'

// Use invented filter and type names. The installed service and directions,
// not a matching substring in the name, must authorize a candidate.
function registry(filters, extraTypes = {}) {
  const types = {
    plain: { MediaType: 'text/plain', Extensions: 'csv txt' },
    page: { MediaType: 'application/pdf', Extensions: 'pdf' },
    letter: {
      MediaType: 'application/vnd.oasis.opendocument.text',
      Extensions: 'odt',
      PreferredFilter: 'Letter Format',
    },
    ...extraTypes,
  }
  const group = (section, rows) => {
    const list = Object.entries(rows)
      .map(
        ([name, props]) =>
          `<node oor:name="${name}" oor:op="replace">${Object.entries(props)
            .map(([k, v]) => `<prop oor:name="${k}"><value>${v}</value></prop>`)
            .join('')}</node>`,
      )
      .join('')
    return `<oor:component-data oor:package="org.openoffice.TypeDetection" oor:name="${section}">
      <node oor:name="${section === 'Filter' ? 'Filters' : 'Types'}">${list}</node>
    </oor:component-data>`
  }
  return Buffer.from(`<oor:data xmlns:oor="http://openoffice.org/2001/registry">
    ${group('Types', types)}${group('Filter', filters)}</oor:data>`)
}

test('Writer declarations must uniquely match the service, type and conversion directions', () => {
  const common = { DocumentService: 'com.sun.star.text.TextDocument', Flags: 'IMPORT EXPORT' }
  const pdf = {
    ...common,
    Type: 'page',
    Flags: 'EXPORT',
    FilterService: 'com.sun.star.comp.PDF.PDFFilter',
  }
  const text = { 'Text (encoded)': { ...common, Type: 'plain' } }
  const good = { ...text, 'Custom Page': pdf, 'Letter Format': { ...common, Type: 'letter' } }
  const formats = writerFormats(registry(good))
  assert.deepEqual(
    formats.map((f) => [f.action, f.filter, f.verified]),
    [
      ['export_pdf', 'Custom Page', 'structure'],
      ['export_odt', 'Letter Format', 'text'],
    ],
  )
  for (const unfit of [
    { Page: pdf },
    { ...text, Page: pdf, Other: pdf },
    { ...text, Page: { ...pdf, DocumentService: 'com.sun.star.drawing.DrawingDocument' } },
    { ...text, 'Letter Format': { ...common, Type: 'letter', Flags: 'EXPORT' } },
    { ...text, 'Page:options': pdf },
    { ...text, Page: { ...pdf, Flags: 'EXPORT INTERNAL' } },
  ])
    assert.deepEqual(writerFormats(registry(unfit)), [])
  assert.throws(() => writerFormats(Buffer.from('<!DOCTYPE data><data/>')))
})

test('Writer accepts bounded Unicode plain text and declines unrelated applications', async () => {
  assert.equal(await discoverOffice('/not-an-office-app', 'inspect'), undefined)
  for (const value of ['预算 42\r\n\tStage B', '字'.repeat(4096), 'A\n'.repeat(127) + 'Z'])
    assert.ok(nativeOfficeText.safeParse(value).success)
  for (const value of [
    '',
    '  ',
    '\u0000',
    'A\u202eB',
    '\ud800',
    'a'.repeat(4097),
    'a\n'.repeat(128),
    'https://example.invalid/',
    'file:///tmp/document',
  ])
    assert.ok(!nativeOfficeText.safeParse(value).success)
})

test('Calc follows an unambiguous preferred file type, never registry order or Writer declarations', () => {
  const base = { DocumentService: 'com.sun.star.sheet.SpreadsheetDocument', Flags: 'IMPORT EXPORT' }
  const input = 'Text - txt - csv (StarCalc)'
  const xlsx = {
    Extensions: 'xlsx',
    MediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }
  const filters = {
    [input]: { ...base, Type: 'plain' },
    Classic: { ...base, Type: 'older' },
    Modern: { ...base, Type: 'newer' },
    Writer: { ...base, DocumentService: 'com.sun.star.text.TextDocument', Type: 'letter' },
  }
  const types = {
    plain: { MediaType: 'text/plain', Extensions: 'csv tsv txt' },
    older: { ...xlsx, Preferred: 'false', PreferredFilter: 'Classic' },
    newer: { ...xlsx, Preferred: 'true', PreferredFilter: 'Modern' },
  }
  const get = (f, t) => officeFormats(registry(f, t), 'calc')
  for (const entries of [filters, Object.fromEntries(Object.entries(filters).reverse())]) {
    assert.deepEqual(
      get(entries, types).map((f) => [f.family, f.action, f.filter, f.verified]),
      [['calc', 'export_xlsx', 'Modern', 'cells']],
    )
  }
  assert.deepEqual(get(filters, { ...types, older: { ...types.older, Preferred: 'true' } }), [])
  assert.deepEqual(get(filters, { ...types, newer: { ...types.newer, Preferred: 'false' } }), [])
  assert.deepEqual(get({ ...filters, [input]: { ...filters[input], Flags: 'IMPORT' } }, types), [])
  assert.deepEqual(
    get(filters, { ...types, plain: { MediaType: 'text/plain', Extensions: 'txt' } }),
    [],
  )
})

const rows = [
  ['Code', 'Part', 'Units', 'Cost'],
  ['0042', '纸胶带 "白"', '12', '1.50'],
  ['0007', 'Ink, Blue', '', '4.00'],
  ['0381', 'TRUE', '12,000', ''],
]

test('Calc exposes bounded strings, rejects ambiguous shapes and never treats input as a formula or reference', () => {
  const schema = z.toJSONSchema(nativeOfficeRows)
  assert.deepEqual(
    [
      schema.minItems,
      schema.maxItems,
      schema.items.minItems,
      schema.items.maxItems,
      schema.items.items.maxLength,
    ],
    [1, 128, 2, 16, 512],
  )
  assert.deepEqual(nativeOfficeRows.parse(rows), rows)
  for (const value of [
    'x\tY',
    'x\nY',
    '\u202eABC',
    '\ud800',
    '+3',
    '-2',
    '\u22121',
    ' @SUM()',
    '@cmd',
    '=SUM(A1:B1)',
    '＝１＋１',
    "'005",
    '#Info',
    '[Other]A1',
    'Other!A1',
    '$A$1',
    'data|value',
    'file:///external',
    'https://example.invalid',
    'example.invalid',
    '../path',
    'x'.repeat(513),
    1,
    null,
  ])
    assert.ok(!nativeOfficeRows.safeParse([['Code', value]]).success)
  for (const invalid of [
    [],
    [['A']],
    [Array(17).fill('A')],
    Array(129).fill(['a', 'b']),
    [
      ['A', 'B'],
      ['a', 'b', 'c'],
    ],
    [
      ['A', 'B'],
      ['', ''],
    ],
    [
      ['A', ''],
      ['B', ''],
    ],
    [Array(8).fill('x'.repeat(512))],
    'Code\tName',
  ])
    assert.ok(!nativeOfficeRows.safeParse(invalid).success)
})

const app = process.env.ANY2MCP_NATIVE_OFFICE_APP
const enabled = process.platform === 'darwin' && app
const sample = 'Studio report 42\n春季复盘 23\n\nInk & paper'

test(
  'Writer discovers without running, tests the approved subset and rereads editable documents',
  { skip: !enabled, timeout: 90000 },
  async () => {
    const initial = await discoverOffice(app, 'inspect')
    assert.match(initial.digest, /^[a-f0-9]{64}$/)
    assert.deepEqual(
      initial.formats.filter((f) => f.family === 'writer').map((f) => f.action),
      ['export_pdf', 'export_odt', 'export_docx'],
    )
    assert.deepEqual(initial.actions, [])
    await assert.rejects(initial.convert('export_pdf', sample), /LIVE_OFFICE_ACTION/)
    assert.deepEqual((await discoverOffice(app, 'serve')).actions, [])
    const tested = await discoverOffice(app, 'trial', ['export_docx', 'export_odt'])
    assert.equal(tested.digest, initial.digest)
    assert.deepEqual(tested.actions, ['export_odt', 'export_docx'])
    const service = await discoverOffice(app, 'serve', tested.actions)
    assert.equal(service.digest, tested.digest)
    tested.actions.push('export_pdf')
    await assert.rejects(service.convert('export_pdf', sample), /LIVE_OFFICE_ACTION/)
    await assert.rejects(service.convert('export_odt', ''), /LIVE_OFFICE_TEXT/)
    await assert.rejects(service.convert('export_odt', rows), /LIVE_OFFICE_TEXT/)
    await assert.rejects(service.convert('export_ods', rows), /LIVE_OFFICE_ACTION/)
    for (const action of service.actions) {
      const result = await service.convert(action, '纸张\r\n\nDay 2\tField trip\n')
      assert.equal(result.verified, 'text')
      assert.equal(result.extension, action.slice(7))
      assert.ok(
        result.bytes.includes(action === 'export_odt' ? 'content.xml' : 'word/document.xml'),
      )
    }
  },
)

// Check the actual XLSX cell types independently of Calc's own CSV exporter.
// Only the synthetic file produced above is read. Rich strings can have
// several text runs if the font changes between Chinese and English.
async function checkXlsx(bytes) {
  const archive = await fromBufferPromise(bytes)
  const parts = new Map()
  try {
    for await (const e of archive.eachEntry()) {
      if (!['xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml'].includes(e.fileName)) continue
      assert.ok(e.uncompressedSize < 65536)
      parts.set(e.fileName, await text(await archive.openReadStreamPromise(e)))
    }
  } finally {
    archive.close()
  }
  const strings = []
  const parser = new SaxesParser()
  parser.on('opentag', ({ name }) => {
    if (name === 'si') strings.push('')
  })
  parser.on('text', (value) => {
    if (strings.length) strings[strings.length - 1] += value
  })
  parser.write(parts.get('xl/sharedStrings.xml')).close()
  const sheet = parts.get('xl/worksheets/sheet1.xml')
  assert.doesNotMatch(sheet, /<f[\s>]/)
  const cells = [...sheet.matchAll(/<c r="([A-P]\d+)"[^>]* t="s"><v>(\d+)<\/v><\/c>/g)]
  const expected = rows.flatMap((row, i) =>
    row.flatMap((value, j) => (value ? [[String.fromCharCode(65 + j) + (i + 1), value]] : [])),
  )
  assert.deepEqual(
    cells.map(([, ref, index]) => [ref, strings[Number(index)]]),
    expected,
  )
}

test(
  'Calc reopens the exact spreadsheet and retains Chinese, quotes, blank fields and leading zeroes',
  { skip: !enabled, timeout: 90000 },
  async () => {
    const tested = await discoverOffice(app, 'trial', ['export_ods', 'export_xlsx'])
    assert.deepEqual(tested.actions, ['export_ods', 'export_xlsx'])
    const server = await discoverOffice(app, 'serve', tested.actions)
    assert.equal(server.digest, tested.digest)
    await assert.rejects(server.convert('export_ods', 'A\tB'), /LIVE_OFFICE_ROWS/)
    await assert.rejects(server.convert('export_xlsx', [['A', '=1+1']]), /LIVE_OFFICE_ROWS/)
    await assert.rejects(server.convert('export_docx', sample), /LIVE_OFFICE_ACTION/)
    for (const action of tested.actions) {
      const result = await server.convert(action, rows)
      assert.equal(result.verified, 'cells')
      assert.equal(result.extension, action.slice(7))
      if (result.extension === 'ods') {
        const table = await readOds(result.bytes)
        assert.deepEqual([table.headers, ...table.rows], rows)
      } else await checkXlsx(result.bytes)
    }
  },
)

test(
  'Writer emits a structured PDF and an optional independent reader checks its actual text',
  { skip: !enabled, timeout: 60000 },
  async (t) => {
    const tested = await discoverOffice(app, 'trial', ['export_pdf'])
    assert.deepEqual(tested.actions, ['export_pdf'])
    const result = await tested.convert('export_pdf', sample)
    assert.equal(result.extension, 'pdf')
    assert.equal(result.verified, 'structure')
    assert.equal(result.bytes.subarray(0, 5).toString(), '%PDF-')
    if (process.env.ANY2MCP_NATIVE_PDF_CHECK !== '1') return
    const root = await mkdtemp(join(tmpdir(), 'writer-readback-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const raw = execFileSync(
      '/usr/bin/sandbox-exec',
      [
        '-p',
        '(version 1)(allow default)(deny network*)',
        '/opt/homebrew/bin/pdftotext',
        '-enc',
        'UTF-8',
        '-nopgbrk',
        '-',
        '-',
      ],
      {
        cwd: root,
        env: { HOME: root, TMPDIR: root + '/', LANG: 'en_US.UTF-8' },
        input: result.bytes,
        encoding: 'utf8',
        timeout: 10000,
        maxBuffer: 16384,
      },
    )
    assert.equal(raw.replace(/\s+/g, ' ').trim(), sample.replace(/\s+/g, ' '))
  },
)
