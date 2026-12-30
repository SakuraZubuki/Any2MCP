import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { lspDemo } from '../examples/lsp/demo.mjs'
import { discoverLsp, isLspIdentity, lspContract, runLsp } from '../dist/lsp/index.js'
import { address, languages, operations, profiles, uri, version } from '../dist/lsp/model.js'
import { Frames, capabilities, receive } from '../dist/lsp/transport.js'
import { checkText, render } from '../dist/lsp/text.js'
import { authorizedTools } from '../dist/catalog.js'
import { learned } from '../dist/capability.js'

const app = '/Applications/Visual Studio Code.app/Contents/Resources/app'
const installed =
  process.platform === 'darwin' &&
  (await readFile(app + '/package.json', 'utf8')
    .then((s) => JSON.parse(s).version === version)
    .catch(() => false))
const live = { skip: installed ? false : 'Needs macOS stable VS Code ' + version }
const spec = {
  provider: 'lsp',
  version,
  language: 'json',
  operation: 'format',
  ...profiles.json,
  witnessDigest: '0'.repeat(64),
  inputs: [{ name: 'text', min: 1, max: 4096 }],
  outputs: [{ name: 'text', min: 1, max: 4096 }],
}
const sample = { text: '{"count":8}' }

test('LSP identity binds the negotiated tool address, fixed program and schema', async () => {
  assert.ok(isLspIdentity('lsp_json_format', '/json/format', spec))
  assert.ok(!isLspIdentity('lsp_css_format', '/json/format', spec))
  assert.ok(!isLspIdentity('lsp_json_format', '/json/symbols', spec))
  for (const patch of [
    { language: 'typescript' },
    { operation: 'executeCommand' },
    { server: 'custom' },
    { inputs: [] },
    { outputs: [{ name: 'result', min: 1, max: 4096 }] },
    { operation: 'symbols' },
    { version: '0.0.1' },
    { programDigest: '0'.repeat(64) },
    { serverVersion: '0.1.2' },
    { witnessDigest: 'none' },
    { args: [] },
  ])
    assert.ok(!lspContract.safeParse({ ...spec, ...patch }).success)
  await assert.rejects(runLsp({ ...spec, language: 'other' }, sample), /LSP_CONTRACT/)
  await assert.rejects(runLsp(spec, { ...sample, uri: 'file:///sample' }), /LSP_INPUT/)
  await assert.rejects(runLsp(spec, { text: '{"$schema":"example"}' }), /LSP_INPUT/)
})

test('discovery requires separate consent and leaves no artifacts on refusal', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-lsp-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(
    promisify(execFile)(process.execPath, ['dist/cli.js', 'discover-lsp', '--tools', dir]),
    /--confirm-lsp/,
  )
  assert.deepEqual(await readdir(dir), [])
})

test('only the local document grammar is supported', () => {
  for (const [language, valid, invalid] of [
    [
      'json',
      '{"title":"库存📦","bins":[3,2]}',
      [
        '{"$ref":"item"}',
        '{"schema":"https://example.invalid"}',
        '{"x":"file:///tmp/sample"}',
        '{"x":"\\u0024schema"}',
        '{"a":1,"a":2}',
        '[1e999]',
        'invalid',
        'null',
        '{"key":3,}',
        '['.repeat(18) + '0' + ']'.repeat(18),
      ],
    ],
    [
      'css',
      '.stock {color: green; margin:0 auto;}\ndiv{width:20px;}',
      [
        '@import "other.css";',
        'p { background:url(pic); }',
        'p {color:var(--tone)}',
        'p{}',
        'p::before{color: blue;}',
        'p{color: red;} extra',
      ],
    ],
    [
      'html',
      '<section><p>库存</p></section>',
      [
        '<script>0</script>',
        '<img src="sample">',
        '<p style="color:red">text</p>',
        '<p>broken',
        '<p><div></p></div>',
        '<main>https://example.invalid</main>',
        '<style>div {}</style>',
      ],
    ],
  ]) {
    assert.equal(checkText(language, valid), true)
    for (const text of [
      ...invalid,
      '',
      valid + '\0',
      valid + '\r',
      valid + '\ud800',
      valid + ' '.repeat(4096),
    ])
      assert.equal(checkText(language, text), false)
  }
})

const frame = (msg) => {
  const body = Buffer.from(JSON.stringify(msg))
  return Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body])
}
test('framing counts UTF-8 bytes and rejects oversized or incomplete messages', () => {
  const parser = new Frames()
  const a = { jsonrpc: '2.0', id: 1, result: '库存📦' },
    b = { ...a, id: 2, result: null }
  const bytes = Buffer.concat([frame(a), frame(b)])
  const messages = []
  for (const byte of bytes) messages.push(...parser.push(Buffer.from([byte])))
  parser.finish()
  assert.deepEqual(messages, [a, b])
  for (const bytes of [
    Buffer.from('Content-Length: 300000\r\n\r\n'),
    Buffer.from('Content-Length: 1\r\n\r\n!'),
    Buffer.from('Content-Length: -1\r\n\r\n'),
    Buffer.alloc(129),
    Buffer.alloc(1024 * 1024 + 1),
    Buffer.concat(Array(81).fill(frame(b))),
  ]) {
    assert.throws(() => new Frames().push(bytes), /LSP_PROTOCOL/)
  }
  const short = new Frames()
  short.push(frame(a).subarray(0, -1))
  assert.throws(() => short.finish(), /LSP_PROTOCOL/)
})

test('LSP negotiation requires supported sync and encoding, and ignores unadvertised operations', () => {
  const capabilitiesOf = (patch) =>
    capabilities({ capabilities: { textDocumentSync: 2, ...patch } })
  assert.deepEqual(
    capabilitiesOf({
      documentFormattingProvider: true,
      documentSymbolProvider: false,
      hoverProvider: true,
    }),
    ['format'],
  )
  assert.deepEqual(capabilitiesOf({ foldingRangeProvider: true, documentSymbolProvider: true }), [
    'symbols',
    'folds',
  ])
  assert.deepEqual(capabilitiesOf({ documentFormattingProvider: 'yes' }), [])
  for (const patch of [{ positionEncoding: 'utf-8' }, { textDocumentSync: 0 }])
    assert.throws(() => capabilitiesOf(patch), /LSP_CAPABILITY/)
})

test('only the expected reply and matching diagnostics are accepted, never server requests', () => {
  const doc = uri('css')
  let value
  const pending = { id: 1, resolve: (r) => (value = r), reject: () => {} }
  const diagnostic = {
    jsonrpc: '2.0',
    method: 'textDocument/publishDiagnostics',
    params: { uri: doc, diagnostics: [] },
  }
  assert.equal(receive(diagnostic, doc, pending), pending)
  for (const message of [
    { jsonrpc: '2.0', id: 2, result: [] },
    { jsonrpc: '2.0', id: 1, error: {} },
    { ...diagnostic, params: { uri: uri('json'), diagnostics: [] } },
    { jsonrpc: '2.0', id: 1, method: 'workspace/configuration', params: {} },
    { jsonrpc: '2.0', id: 1, method: 'workspace/applyEdit', params: {} },
  ])
    assert.throws(() => receive(message, doc, pending), /LSP_PROTOCOL/)
  assert.equal(value, undefined)
  assert.equal(receive({ jsonrpc: '2.0', id: 1, result: 'ok' }, doc, pending), undefined)
  assert.equal(value, 'ok')
})

const range = (start, end) => ({
  start: { line: 0, character: start },
  end: { line: 0, character: end },
})
test('formatter verifies UTF-16 boundaries, non-overlap and preserved content', () => {
  const doc = '{"📦":7}'
  const apply = (raw) => render('json', 'format', doc, raw)
  const edit = (s, e, newText) => ({ range: range(s, e), newText })
  assert.equal(apply([edit(6, 6, ' '), edit(1, 1, '\n  ')]), '{\n  "📦": 7}')
  for (const edits of [
    [edit(3, 3, ' ')],
    [edit(14, 14, ' ')],
    [edit(1, 6, ' '), edit(5, 7, ' ')],
    [edit(6, 6, ' '), edit(6, 6, ' ')],
    [edit(6, 7, '5')],
    [edit(6, 6, ' '.repeat(4096))],
    [edit(6, 6, '\0')],
    null,
  ])
    assert.throws(() => apply(edits), /LSP_OUTPUT/)
  assert.throws(() => render('json', 'format', '{"a":"b c"}', [edit(7, 8, '')]), /LSP_OUTPUT/)
})

test('symbol output strips details and refuses external locations and invalid folding positions', () => {
  const symbol = {
    name: 'x',
    kind: 16,
    range: range(1, 6),
    selectionRange: range(1, 4),
    detail: 'synthetic',
  }
  const result = render('json', 'symbols', '{"x":4}', [symbol])
  assert.deepEqual(JSON.parse(result), [{ name: 'x', kind: 16, line: 0, character: 1 }])
  assert.throws(
    () => render('json', 'symbols', '{"x":4}', [{ ...symbol, selectionRange: range(0, 4) }]),
    /LSP_OUTPUT/,
  )
  assert.throws(
    () =>
      render('html', 'symbols', '<p></p>', [
        { name: 'p', kind: 8, location: { uri: uri('css'), range: range(0, 7) } },
      ]),
    /LSP_OUTPUT/,
  )
  for (const endLine of [0, 2])
    assert.throws(() => render('json', 'folds', '[\n]', [{ startLine: 0, endLine }]), /LSP_OUTPUT/)
})

test(
  'three real language servers verify nine operations, scopes and new documents',
  live,
  async () => {
    const { tools, report } = await discoverLsp()
    assert.equal(tools.length, 9, JSON.stringify(report))
    const catalog = tools.map((tool) => learned({ ...tool, origin: 'editor:lsp' }))
    const policy = { allowOrigin: [], allowWrite: [] }
    assert.deepEqual(authorizedTools(catalog, policy), [])
    const allowed = authorizedTools(catalog, { ...policy, allowLsp: ['css'] })
    assert.deepEqual(
      allowed.map((t) => t.name),
      ['lsp_css_format', 'lsp_css_symbols', 'lsp_css_folds'],
    )
    assert.doesNotMatch(
      JSON.stringify(catalog),
      /untitled|Applications|server\.mjs|stock|bins|order|Desk|TypeScript/,
    )
    for (const language of languages) {
      const [text, first] = {
        json: ['{\n"label":"货架📦"\n}', 'label'],
        css: ['.active{\ncolor:green;\n}', '.active'],
        html: ['<article>\n<p>Chair</p>\n</article>', 'article'],
      }[language]
      for (const operation of operations) {
        const { name } = address(language, operation)
        const tool = catalog.find((t) => t.name === name)
        const value = await runLsp(tool.contract, { text })
        if (operation === 'format') assert.match(value.text, /\n  \S/)
        else if (operation === 'symbols') assert.equal(JSON.parse(value.result)[0].name, first)
        else assert.deepEqual(JSON.parse(value.result), [{ startLine: 0, endLine: 1 }])
      }
    }
    await assert.rejects(runLsp(spec, sample), /LSP_CHANGED/)
  },
)

test(
  'CLI discovery and stdio MCP return real Unicode, CSS positions and HTML folds',
  live,
  async () => {
    const { discovered, results } = await lspDemo()
    assert.equal(discovered, 9)
    assert.deepEqual(JSON.parse(results.lsp_json_format), { title: '货架 📦', available: 8 })
    assert.deepEqual(
      results.lsp_css_symbols.map((s) => [s.name, s.line]),
      [
        ['.inStock', 0],
        ['.sold', 1],
      ],
    )
    assert.deepEqual(results.lsp_html_folds, [{ startLine: 0, endLine: 2 }])
  },
)
