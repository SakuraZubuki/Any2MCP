import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { discoverOffice, nativeOfficeText } from '../dist/live/native-office.js'
import { writerFormats } from '../dist/live/native-office-registry.js'

// Use invented filter and type names. The installed service and directions,
// not a matching substring in the name, must authorize a candidate.
function registry(filters) {
  const types = {
    plain: { MediaType: 'text/plain', Extensions: 'csv txt' },
    page: { MediaType: 'application/pdf', Extensions: 'pdf' },
    letter: {
      MediaType: 'application/vnd.oasis.opendocument.text',
      Extensions: 'odt',
      PreferredFilter: 'Letter Format',
    },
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

const app = process.env.ANY2MCP_NATIVE_OFFICE_APP
const enabled = process.platform === 'darwin' && app
const sample = 'Studio report 42\n春季复盘 23\n\nInk & paper'

test(
  'Writer discovers without running, tests the approved subset and rereads editable documents',
  { skip: !enabled, timeout: 90000 },
  async () => {
    const initial = await discoverOffice(app, 'inspect')
    assert.match(initial.digest, /^[a-f0-9]{64}$/)
    assert.deepEqual(initial.candidates, ['export_pdf', 'export_odt', 'export_docx'])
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
