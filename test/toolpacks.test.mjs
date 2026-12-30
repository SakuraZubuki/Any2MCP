import test from 'node:test'
import assert from 'node:assert/strict'
import {
  discoverPacks,
  runPack,
  describePack,
  isPackIdentity,
  packContract,
} from '../dist/toolpacks/index.js'

import { catalog } from '../dist/toolpacks/catalog.js'
import { digest } from '../dist/toolpacks/engine.js'
import { examples } from './fixtures/pack-examples.mjs'

const discovery = await discoverPacks()
const byName = new Map(discovery.tools.map(({ name, contract }) => [name, contract]))

test('each candidate has separate call data and all 22 v0.3 recipes keep their fingerprints', () => {
  const recipes = new Map(
    catalog.flatMap(({ pack, recipes }) => recipes.map((r) => [pack + '_' + r.operation, r])),
  )
  assert.deepEqual([...recipes.keys()].sort(), Object.keys(examples).sort())
  const oldNames = [
    'jq_pretty',
    'jq_compact',
    'jq_keys',
    'jq_array_to_lines',
    'wc_lines',
    'wc_words',
    'wc_bytes',
    'sort_lines',
    'sort_reverse',
    'sort_unique',
    'uniq_adjacent',
    'uniq_repeated',
    'uniq_singletons',
    'tr_ascii_case',
    'tr_squeeze_blanks',
    'expand_tabs',
    'unexpand_leading',
    'fmt_paragraphs',
    'column_align_tsv',
    'plutil_json_to_xml',
    'textutil_plain_to_html',
    'textutil_plain_to_rtf',
  ]
  const fingerprints = Object.fromEntries(
    oldNames.map((name) => [name, digest(JSON.stringify(recipes.get(name)))]),
  )
  assert.equal(
    digest(JSON.stringify(fingerprints)),
    '88c2e9a82cf73c9ca79fdb9e975a9a21e5cfa2b20fc5239133f194e398727ef3',
  )
})

test('report includes every program and withholds unverified operations', () => {
  const { tools, report } = discovery
  assert.equal(tools.length, report.verified)
  assert.equal(byName.size, tools.length)
  const names = report.packs
    .flatMap((p) => p.checks)
    .filter((c) => c.status === 'verified')
    .map((c) => c.name)
  assert.deepEqual([...byName.keys()], names)
  assert.deepEqual(
    new Set(report.packs.map((p) => p.pack)),
    new Set(Object.keys(examples).map((s) => s.split('_')[0])),
  )
  if (process.platform !== 'win32') {
    assert.ok(byName.has('wc_words'))
    assert.ok(byName.has('sort_lines'))
  }
  for (const { name, contract } of tools) {
    assert.ok(isPackIdentity(name, contract))
    assert.ok(!isPackIdentity(name + 'x', contract))
    assert.match(describePack(contract), /stdin/)
    const manifest = JSON.stringify(contract)
    assert.doesNotMatch(manifest, /\/usr\/|\/opt\/|args|command|executable|sample/)
    assert.equal(contract.provider, 'pack')
    assert.deepEqual(packContract.parse(JSON.parse(manifest)), contract)
  }
})

for (const [name, [input, expected]] of Object.entries(examples)) {
  const contract = byName.get(name)
  test(
    'live pack: ' + name,
    { skip: !contract && 'not available or failed its probe on this machine' },
    async () => {
      const { text } = await runPack(contract, input)
      if (typeof expected === 'string') assert.equal(text, expected)
      else assert.match(text, expected)
    },
  )
}

test(
  'reject operation drift, option injection, unreviewed switches and changed program identity',
  { skip: !byName.has('tr_ascii_case') },
  async () => {
    const spec = byName.get('tr_ascii_case')
    const input = { text: '--help\n', direction: 'upper' }
    assert.deepEqual(await runPack(spec, input), { text: '--HELP\n' })
    for (const edited of [
      { ...spec, operation: 'absent' },
      { ...spec, pack: 'unknown' },
      { ...spec, executable: 'other' },
      { ...spec, recipeDigest: '0'.repeat(64) },
      { ...spec, inputs: spec.inputs.slice(0, 1) },
      { ...spec, outputs: [{ name: 'text', min: 0, max: 4095 }] },
      { ...spec, inputs: [spec.inputs[0], { ...spec.inputs[1], choices: ['other'] }] },
    ])
      assert.throws(() => packContract.parse(edited))
    await assert.rejects(runPack({ ...spec, programDigest: '0'.repeat(64) }, input), /changed/)
    for (const data of [
      { ...input, args: [] },
      { ...input, direction: '--help' },
      { ...input, text: 'a\0b' },
      { ...input, text: 'x'.repeat(4097) },
      { ...input, text: '\ud800' },
      { text: 'missing direction' },
    ])
      await assert.rejects(runPack(spec, data))
  },
)

test(
  'shape restrictions and structured outputs fail closed',
  { skip: !byName.has('jq_pretty') },
  async () => {
    const spec = byName.get('jq_pretty')
    await assert.rejects(runPack(spec, { text: '{not JSON}' }), /Expected one JSON/)
    await assert.rejects(runPack(spec, { text: '{} {}' }), /Expected one JSON/)
    await assert.rejects(
      runPack(spec, { text: JSON.stringify(Array(1600).fill(0)) }),
      /exceeds text/,
    )
    if (byName.has('jq_keys'))
      await assert.rejects(runPack(byName.get('jq_keys'), { text: '[]' }), /shape/)
  },
)

function liveCase(title, required, run) {
  const missing = required.filter((n) => !byName.has(n))
  test(title, { skip: missing.length > 0 && 'unavailable: ' + missing.join(', ') }, () =>
    run((name, input) => runPack(byName.get(name), input).then(({ text }) => text)),
  )
}

liveCase(
  'join and project TSV while preserving empty cells, padding and line endings',
  ['paste_tsv_grid', 'cut_tsv_column'],
  async (call) => {
    const text = await call('paste_tsv_grid', { text: 'A\r\nB\r\n\r\nD\r\nE', columns: '3' })
    assert.equal(text, 'A\tB\t\nD\tE\t\n')
    assert.equal(await call('cut_tsv_column', { text, column: '3' }), '\n\n')
    assert.equal(await call('cut_tsv_column', { text, column: '2' }), 'B\nE\n')
    await assert.rejects(call('paste_tsv_grid', { text: 'A\tB\nC', columns: '2' }), /without tabs/)
    await assert.rejects(call('cut_tsv_column', { text, column: '4' }), /Column missing/)
    await assert.rejects(
      call('cut_tsv_column', { text: 'A\tB\nC', column: '1' }),
      /rectangular TSV/,
    )
    await assert.rejects(call('cut_tsv_column', { text, column: '1-2' }))
  },
)

liveCase(
  'line operations distinguish empty records, missing LF and empty output',
  ['head_lines', 'tail_no_header'],
  async (call) => {
    assert.equal(await call('head_lines', { text: '\n\nthree\nfour', limit: '3' }), '\n\nthree\n')
    assert.equal(await call('tail_no_header', { text: 'header only' }), '')
    assert.equal(await call('tail_no_header', { text: 'header\n\n' }), '\n')
    await assert.rejects(call('head_lines', { text: 'A\rB', limit: '1' }), /LF or CRLF/)
    await assert.rejects(call('head_lines', { text: 'A\nB', limit: '-1' }))
  },
)

liveCase(
  'numeric sorting preserves equal values and refuses ambiguous numbers',
  ['sort_numeric'],
  async (call) => {
    assert.equal(
      await call('sort_numeric', { text: '2.10\n2.1\n-0.01\n0' }),
      '-0.01\n0\n2.10\n2.1\n',
    )
    for (const text of ['1e2', '1,2', '1\t2', '2\n\n4', '9999999999', '1.1234567'])
      await assert.rejects(call('sort_numeric', { text }), /one decimal per line/)
  },
)

liveCase(
  'numbered rows reject the reserved delimiter and output overflow',
  ['nl_lines'],
  async (call) => {
    await assert.rejects(call('nl_lines', { text: '\x1f\x1f\n' }), /delimiter/)
    await assert.rejects(call('nl_lines', { text: '\n'.repeat(700) }), /exceeds text/)
  },
)

liveCase(
  'fold keeps input line boundaries and rejects display controls',
  ['fold_wrap'],
  async (call) => {
    const text = 'top\r\n\r\n' + 'x'.repeat(100)
    assert.equal(
      await call('fold_wrap', { text, width: '80' }),
      'top\n\n' + 'x'.repeat(80) + '\n' + 'x'.repeat(20) + '\n',
    )
    await assert.rejects(call('fold_wrap', { text: 'a\bb', width: '80' }), /display controls/)
  },
)

liveCase(
  'Unicode normalization distinguishes canonical and compatibility forms',
  ['uconv_normalize', 'wc_codepoints'],
  async (call) => {
    const text = '①é🎈'
    const decomposed = await call('uconv_normalize', { text, form: 'NFD' })
    assert.equal(decomposed, '①e\u0301🎈')
    assert.equal(await call('wc_codepoints', { text: decomposed }), '4')
    assert.equal(await call('uconv_normalize', { text: decomposed, form: 'NFC' }), text)
    assert.equal(await call('uconv_normalize', { text: decomposed, form: 'NFKC' }), '1é🎈')
    await assert.rejects(call('uconv_normalize', { text, form: 'Any-Upper' }))
  },
)

liveCase(
  'script conversion accepts only declared targets',
  ['uconv_chinese', 'uconv_kana'],
  async (call) => {
    assert.equal(await call('uconv_chinese', { text: '学习', target: 'traditional' }), '學習')
    assert.equal(await call('uconv_kana', { text: 'さくら', target: 'katakana' }), 'サクラ')
    await assert.rejects(call('uconv_kana', { text: 'カナ', target: 'Latin-ASCII' }))
  },
)
