import test from 'node:test'
import assert from 'node:assert/strict'
import {
  discoverPacks,
  runPack,
  describePack,
  isPackIdentity,
  packContract,
} from '../dist/toolpacks/index.js'

// These expectations use new inputs. Replaying only catalog probe outputs would fail this test.
const examples = {
  jq_pretty: [{ text: '{"z":"雪","a":2}' }, '{\n  "a": 2,\n  "z": "雪"\n}'],
  jq_compact: [{ text: '{  "x": 4, "y": null  }' }, '{"x":4,"y":null}'],
  jq_keys: [{ text: '{"x":{},"aa":false}' }, '["aa","x"]'],
  jq_array_to_lines: [{ text: '[1,[2],null,"雪"]' }, '1\n[2]\nnull\n"雪"'],
  wc_lines: [{ text: 'first\nsecond\nthird' }, '2'],
  wc_words: [{ text: 'This   is\na\ttest.' }, '4'],
  wc_bytes: [{ text: '☀️ 🎈' }, '11'],
  tr_ascii_case: [{ text: 'Acme 咖啡', direction: 'lower' }, 'acme 咖啡'],
  tr_squeeze_blanks: [{ text: 'one \t two\nthree' }, 'one two\nthree'],
  sort_lines: [{ text: 'c\nz\nc\nb\n' }, 'b\nc\nc\nz\n'],
  sort_reverse: [{ text: 'b\nc\nz\n' }, 'z\nc\nb\n'],
  sort_unique: [{ text: 'b\nc\nb\n' }, 'b\nc\n'],
  uniq_adjacent: [{ text: 'x\nx\ny\nx\n' }, 'x\ny\nx\n'],
  uniq_singletons: [{ text: 'x\nx\ny\nz\nz\n' }, 'y\n'],
  uniq_repeated: [{ text: 'x\nx\ny\nz\nz\n' }, 'x\nz\n'],
  expand_tabs: [{ text: '\tQ\n', width: '4' }, '    Q\n'],
  unexpand_leading: [{ text: '         Z\n' }, '\t Z\n'],
  fmt_paragraphs: [{ text: 'More\nitems\n' }, 'More items\n'],
  column_align_tsv: [{ text: 'x\t4\nxyz\t5\n' }, /^x +4\nxyz +5\n$/],
  plutil_json_to_xml: [{ text: '{"title":"Study"}' }, /<string>Study<\/string>/],
  textutil_plain_to_html: [{ text: 'A <B> 转换' }, /A &lt;B&gt; 转换/],
  textutil_plain_to_rtf: [{ text: 'Cedar Hill' }, /Cedar Hill/],
}
const discovery = await discoverPacks()
const byName = new Map(discovery.tools.map(({ name, contract }) => [name, contract]))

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
