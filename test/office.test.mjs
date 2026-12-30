import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { locate } from '../dist/office/engine.js'
import { prepare, verify, recipes, samples } from '../dist/office/formats.js'
import {
  discoverOffice,
  isOfficeIdentity,
  officeContract,
  runOffice,
} from '../dist/office/index.js'
import { call, withClient } from '../dist/client.js'

const recipe = (name) => recipes.find((r) => r.operation === name)
const csv = recipe('tsv_to_csv')
const html = recipe('tsv_to_html')
const pre = recipe('text_to_html')
const stats = recipe('text_statistics')
const sample = { name: 'text', min: 1, max: 4096 }
const spec = {
  version: '24.8.1',
  programDigest: 'a'.repeat(64),
  registryDigest: 'b'.repeat(64),
  provider: 'office',
  operation: csv.operation,
  sourceFilter: csv.source,
  targetFilter: csv.target,
  inputs: [sample],
  outputs: [sample],
}

test('only fixed Office declarations, plain text and rectangular literal cells are supported', async () => {
  assert.ok(isOfficeIdentity('office_tsv_to_csv', spec))
  assert.ok(!isOfficeIdentity('office_text_to_html', spec))
  for (const modified of [
    { path: 'input.tsv' },
    { operation: 'exec' },
    { sourceFilter: 'XML' },
    { targetFilter: 'CSV' },
    { inputs: [] },
    { outputs: [{ ...sample, max: 5 }] },
  ])
    assert.throws(() => officeContract.parse({ ...spec, ...modified }))
  for (const item of [
    'file:///sample',
    'https://example.test',
    'www.example.test',
    'macro:sample',
    '/tmp/private',
    '..\\data',
    'C:\\Books',
    '<b>report</b>',
    '%PDF-1.4',
    'Sub Calculate()',
    '=A1+2',
    '+123',
    '-234',
    '@member',
    '＝SUM(A2)',
    '\u0000bad',
    '\u200B=1',
    '--version',
  ]) {
    assert.throws(() => prepare(pre, item))
    assert.throws(() => prepare(csv, 'code\t' + item))
  }
  for (const text of [
    'Column',
    'x\ty\nz',
    'x\t \ny\t',
    'A\tB\n\t',
    'X\t' + 'x'.repeat(513),
    'A\t'.repeat(18),
  ])
    assert.throws(() => prepare(csv, text))
  await assert.rejects(runOffice(spec, { text: 'A\tB', filename: 'file.tsv' }), /OFFICE_INPUT/)
  await assert.rejects(runOffice(spec, { text: 'A\t=7+1' }), /OFFICE_INPUT/)
  await assert.rejects(
    runOffice({ ...spec, command: 'anything' }, { text: 'A\tB' }),
    /OFFICE_CONTRACT/,
  )
})

test('independent checks cover CSV quoting, HTML text equivalence, character counts and limits', () => {
  const source = 'Item\tNote\n004\tA, B\n8\tSay "yes"'
  const plan = prepare(csv, source)
  const result = '"Item","Note"\n"004","A, B"\n"8","Say ""yes"""\n'
  assert.deepEqual(verify(csv, plan, result), { text: result })
  assert.throws(() => verify(csv, plan, result.replace('004', '4')))
  assert.throws(() => verify(csv, plan, result + 'unexpected\n'))
  const fragment = '<pre><span lang="en-US">Hi &amp; Tea</span></pre>'
  const lines = prepare(pre, 'Hi & Tea')
  assert.equal(verify(pre, lines, '<head></head>' + fragment).text, fragment)
  assert.throws(() => verify(pre, lines, fragment.replace('Tea', 'Tea<script>')))
  assert.throws(() => verify(pre, lines, fragment.replace('Tea', 'Coffee')))
  const table = prepare(html, 'X\tY')
  const raw = '<table><tr><td align="left">X</td><td>Y</td></tr></table>'
  assert.equal(verify(html, table, raw).text, '<table><tr><td>X</td><td>Y</td></tr></table>')
  assert.throws(() => verify(html, table, raw.replace('Y', 'X')))
  const stat =
    '<meta:document-statistic meta:page-count="1" meta:paragraph-count="1" meta:word-count="3" meta:character-count="8" meta:non-whitespace-character-count="6"/>'
  assert.equal(verify(stats, lines, stat).words, '3')
  assert.throws(() => verify(stats, lines, stat.replace('="8"', '="10"')))
  const full = 'x'.repeat(4096)
  assert.throws(() => verify(pre, prepare(pre, full), '<pre>' + full + '</pre>'))
})

test('an invalid explicit location cannot fall back to an unrelated installation', async (t) => {
  const old = process.env.ANY2MCP_SOFFICE
  t.after(() => {
    if (old === undefined) delete process.env.ANY2MCP_SOFFICE
    else process.env.ANY2MCP_SOFFICE = old
  })
  process.env.ANY2MCP_SOFFICE = 'relative/path/to/soffice'
  const rejected = await discoverOffice()
  assert.equal(rejected.report.status, 'unavailable')
  assert.equal(rejected.tools.length, 0)
  process.env.ANY2MCP_SOFFICE = process.execPath
  await assert.rejects(runOffice(spec, { text: 'A\tB' }), /OFFICE_CHANGED/)
  const root = await mkdtemp(join(tmpdir(), 'office-location-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  process.env.ANY2MCP_SOFFICE = join(root, 'missing', 'soffice')
  assert.equal((await discoverOffice()).report.status, 'missing')
})

test('learn-office and MCP run installed Writer and Calc with fresh profiles and no manifest data', async (t) => {
  const app = await locate().catch(() => null)
  if (!app) return t.skip('No supported local Writer and Calc installation')
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-office-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tools = join(dir, 'tools')
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['dist/cli.js', 'learn-office', '--tools', tools],
    {
      env: { ...process.env, ANY2MCP_SOFFICE: app.executable, TMPDIR: dir },
    },
  )
  assert.doesNotMatch(stdout, /Spring report|Tea, blue|春季复盘|0042|LibreOfficeDev\.app/)
  assert.deepEqual(await readdir(dir), ['tools'])
  const enabled = []
  for (const file of await readdir(tools)) {
    const json = await readFile(join(tools, file), 'utf8')
    const tool = JSON.parse(json)
    enabled.push(tool.name)
    assert.doesNotMatch(
      json,
      /Spring report|Tea, blue|春季复盘|0042|LibreOfficeDev\.app|soffice\.bin|any2mcp-office-/,
    )
    assert.ok(!json.includes(app.executable))
    assert.ok(isOfficeIdentity(tool.name, tool.contract))
    if (tool.name === 'office_tsv_to_csv') {
      assert.equal(tool.contract.programDigest, app.programDigest)
      assert.equal(tool.contract.registryDigest, app.registryDigest)
      for (const patch of [
        { registryDigest: '0'.repeat(64) },
        { programDigest: '0'.repeat(64) },
        { version: '0.0' },
      ])
        await assert.rejects(
          runOffice({ ...tool.contract, ...patch }, { text: samples.calc }),
          /OFFICE_CHANGED/,
        )
    }
  }
  assert.ok(enabled.length > 0)
  t.diagnostic(enabled.join(', '))
  const policy = { allowOrigin: [], allowWrite: [], allowOffice: true }
  await withClient(tools, policy, async (client) => {
    const listed = await client.listTools()
    assert.equal(listed.tools.length, enabled.length)
    assert.ok(listed.tools.every((tool) => tool.annotations.readOnlyHint))
    const input = '编号\t图书\t备注\n0007\t回声\tA, B\n0008\tCity\tTea & Milk'
    if (enabled.includes('office_tsv_to_csv')) {
      const result = await call(client, 'office_tsv_to_csv', { text: input })
      assert.equal(
        result.text,
        '"编号","图书","备注"\n"0007","回声","A, B"\n"0008","City","Tea & Milk"\n',
      )
      await assert.rejects(
        call(client, 'office_tsv_to_csv', { text: 'Item\t=1+1' }),
        /OFFICE_INPUT/,
      )
    }
    if (enabled.includes('office_tsv_to_html')) {
      const result = await call(client, 'office_tsv_to_html', { text: input })
      assert.match(result.text, /<td>0007<\/td><td>回声<\/td>/)
      assert.match(result.text, /<td>Tea &amp; Milk<\/td>/)
      assert.doesNotMatch(result.text, /meta|data-sheets|file:|style=/)
    }
    if (enabled.includes('office_text_to_html')) {
      const result = await call(client, 'office_text_to_html', { text: '春季报告\nWriter & Calc' })
      assert.match(result.text, /^<pre>/)
      assert.match(result.text, /Writer &amp; Calc/)
      assert.doesNotMatch(result.text, /LibreOffice|<head>/)
    }
    if (enabled.includes('office_text_statistics')) {
      const result = await call(client, 'office_text_statistics', {
        text: 'First report\n\nBlue cup',
      })
      assert.deepEqual(result, {
        paragraphs: '2',
        words: '4',
        characters: '20',
        nonWhitespace: '18',
        pages: '1',
      })
    }
  })
})
