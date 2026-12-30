import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { vimDemo } from '../examples/vim/demo.mjs'
import { bridgeDigest, commands, withVim } from '../dist/vim/engine.js'
import { isVimIdentity, learnVim, runVim, vimContract } from '../dist/vim/index.js'

const live = {
  skip:
    process.platform !== 'darwin' || !existsSync('/usr/bin/vim')
      ? 'Needs macOS system Vim and an anonymous data descriptor'
      : false,
}
const examples = JSON.parse(await readFile('examples/vim/lines.json', 'utf8'))
const spec = {
  provider: 'vim',
  operation: 'unique_lines',
  command: 'sort_unique',
  training: 2,
  heldOut: 1,
  version: '9.1.1752',
  programDigest: '0'.repeat(64),
  bridgeDigest,
  candidates: commands.length,
  available: commands.map(() => true),
  inputs: [{ name: 'text', min: 1, max: 4096 }],
  outputs: [{ name: 'text', min: 0, max: 4096 }],
}

test('Vim contracts only accept fixed action IDs, fields and evidence', async () => {
  assert.ok(isVimIdentity('unique_lines', spec))
  assert.ok(!isVimIdentity('different', spec))
  for (const patch of [
    { command: '%sort u' },
    { filename: 'input.txt' },
    { source: 'payload' },
    { args: ['-c'] },
    { inputs: [] },
    { training: 1 },
    { heldOut: 0 },
    { candidates: 1 },
    { available: spec.available.map(() => false) },
  ])
    assert.throws(() => vimContract.parse({ ...spec, ...patch }))
  await assert.rejects(runVim({ ...spec, command: 'unknown' }, { text: 'X' }), /VIM_CONTRACT/)
  for (const args of [
    {},
    { text: 'a', command: 'uppercase' },
    { text: 'a', path: 'tmp' },
    { text: 'x\r\n' },
    { text: '\0' },
    { text: '\x1b' },
    { text: 'x'.repeat(4097) },
  ])
    await assert.rejects(runVim(spec, args), /VIM_INPUT/)
  await assert.rejects(
    runVim({ ...spec, bridgeDigest: '0'.repeat(64) }, { text: 'abc' }),
    /VIM_CHANGED/,
  )
})

test('Vim learning requires approval and independent examples', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-vim-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      'dist/cli.js',
      'learn-vim',
      '--name',
      'my_action',
      '--examples',
      'examples/vim/lines.json',
      '--tools',
      dir,
    ]),
    /--confirm-vim/,
  )
  assert.deepEqual(await readdir(dir), [])
  const [a, b, c] = examples
  for (const raw of [
    [a, b],
    [a, b, a],
    [a, { ...b, output: a.output }, c],
    [a, b, { ...c, command: 'extra' }],
  ])
    await assert.rejects(learnVim('do_work', raw), /VIM_EXAMPLES/)
})

test(
  'system Vim receives literal Unicode text through an independent pipe and preserves line endings',
  live,
  async () => {
    await withVim(async (app) => {
      const source = 'vim: set shiftwidth=9:\n:quit!\n:sort\nfoo | bar\n🏔️ e\u0301\n'
      const lines = source.slice(0, -1).split('\n')
      assert.equal(
        await app.apply('indent_two', source),
        lines.map((line) => '  ' + line + '\n').join(''),
      )
      assert.equal(await app.apply('reverse_lines', source), lines.reverse().join('\n') + '\n')
      assert.equal(await app.apply('sort_numeric', 'ID-9\nID-20\nID-1'), 'ID-20\nID-9\nID-1')
      assert.equal(await app.apply('uppercase', '中文\na\tB 👩‍🔬 e\u0301'), '中文\nA\tB 👩‍🔬 E\u0301')
      assert.equal(await app.apply('trim_left', '  A\n\tB\n\n C'), 'A\nB\n\nC')
      assert.equal(await app.apply('trim_right', 'a  \nb\t'), 'a\nb')
      assert.equal(await app.apply('sort_unique', 'c\nb\nc\na\na'), 'a\nb\nc')
      assert.equal(await app.apply('unindent_two', '    one\n   two'), '  one\n two')
      assert.equal(await app.apply('uppercase', 'a'.repeat(4096)), 'A'.repeat(4096))
      await assert.rejects(app.apply('indent_two', 'a'.repeat(4096)), /VIM_OUTPUT/)
      await assert.rejects(app.apply('unknown', 'a'), /VIM_UNKNOWN_ACTION/)
    })
  },
)

test('a holdout cannot break ties and a changed answer is rejected', live, async () => {
  const ambiguous = [
    { input: 'c\na', output: 'a\nc' },
    { input: 'd\nb', output: 'b\nd' },
    examples[2],
  ]
  await assert.rejects(learnVim('ambiguous', ambiguous), /VIM_AMBIGUOUS/)
  const [a, b, c] = examples
  await assert.rejects(
    learnVim('mismatch', [a, b, { ...c, output: 'different' }]),
    /VIM_HOLDOUT_FAILED/,
  )
  await assert.rejects(
    learnVim('unknown', [{ ...a, output: 'not in these lines' }, b, c]),
    /VIM_NO_MATCH/,
  )
})

test(
  'learned actions pin binary, version, bridge and the tested set of operations',
  live,
  async () => {
    const { contract } = await learnVim('caps', [
      { input: 'Red fox', output: 'RED FOX' },
      { input: 'Inside', output: 'INSIDE' },
      { input: 'Rain', output: 'RAIN' },
    ])
    assert.equal(contract.command, 'uppercase')
    assert.doesNotMatch(
      JSON.stringify(contract),
      /Red fox|Inside|Rain|\/usr\/bin|\/dev\/fd|normal!/,
    )
    assert.deepEqual(await runVim(contract, { text: 'New sample' }), { text: 'NEW SAMPLE' })
    const available = [...contract.available]
    const i = commands.indexOf('lowercase')
    available[i] = !available[i]
    for (const patch of [
      { version: '0.0.0' },
      { programDigest: '1'.repeat(64) },
      { bridgeDigest: '2'.repeat(64) },
      { available, candidates: available.filter(Boolean).length },
    ])
      await assert.rejects(runVim({ ...contract, ...patch }, { text: 'sample' }), /VIM_CHANGED/)
  },
)

test(
  'CLI learns with system Vim and MCP sorts unseen stock IDs without opening a window',
  live,
  async () => {
    const demo = await vimDemo()
    assert.equal(demo.command, 'sort_unique')
    assert.equal(demo.training, 2)
    assert.equal(demo.heldOut, 1)
    assert.equal(demo.result.text, 'A-03\nB-12\nC-02\n')
  },
)
