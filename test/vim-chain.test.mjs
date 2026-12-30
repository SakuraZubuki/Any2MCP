import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { learnVim, runVim, vimContract } from '../dist/vim/index.js'
import { commands } from '../dist/vim/engine.js'
import { search } from '../dist/vim/search.js'
import { vimChainDemo } from '../examples/vim-chain/demo.mjs'

const live = {
  skip:
    process.platform !== 'darwin' || !existsSync('/usr/bin/vim')
      ? 'Needs macOS system Vim and anonymous descriptor support'
      : false,
}
const samples = JSON.parse(await readFile('examples/vim-chain/lines.json', 'utf8'))
const single = JSON.parse(await readFile('examples/vim/lines.json', 'utf8'))

test('two-step search must be explicit and bounded. Distinct paths remain ambiguous after memoization', async () => {
  for (const steps of [0, 3, -1, 1.5, '2', null, Infinity])
    await assert.rejects(learnVim('parts', samples, steps), /VIM_STEPS/)
  // A deterministic search-only fixture tests the work bound without spawning hundreds of editors.
  const available = commands.map(() => true)
  let calls = 0
  const env = {
    available,
    apply: async (command, value) => {
      calls++
      return value.includes(':') ? 'same' : command + ':' + value
    },
  }
  await assert.rejects(
    search(
      env,
      [
        { input: 'first', output: 'same' },
        { input: 'second', output: 'same' },
      ],
      2,
    ),
    /VIM_SEARCH_LIMIT/,
  )
  assert.equal(calls, 384)
  calls = 0
  const shared = {
    available,
    apply: async (_, value) => {
      calls++
      return value.toLowerCase() === value ? value + '!' : value.toLowerCase()
    },
  }
  await assert.rejects(
    search(
      shared,
      [
        { input: 'A', output: 'a!' },
        { input: 'B', output: 'b!' },
      ],
      2,
    ),
    /VIM_AMBIGUOUS/,
  )
  assert.equal(calls, 4 * commands.length)
})

test(
  'default discovery remains single-step and a shorter solution wins even when two are allowed',
  live,
  async () => {
    const legacy = await learnVim('sort_parts', single)
    const flexible = await learnVim('sort_parts', single, 2)
    assert.deepEqual(legacy, flexible)
    assert.ok(!('chain' in flexible.contract))
    assert.equal(flexible.contract.command, 'sort_unique')
    await assert.rejects(learnVim('parts', samples), /VIM_NO_MATCH/)
    await assert.rejects(
      learnVim('parts', [...single.slice(0, 2), samples[2]], 2),
      /VIM_HOLDOUT_FAILED/,
    )
  },
)

test(
  'same-length alternatives never use the holdout to decide and an incorrect final example is rejected',
  live,
  async () => {
    const tied = [
      { input: 'ZULU\nALPHA\nZULU', output: 'alpha\nzulu' },
      { input: 'FJORD\nLAKE\nFJORD', output: 'fjord\nlake' },
      samples[2],
    ]
    await assert.rejects(learnVim('parts', tied, 2), /VIM_AMBIGUOUS/)
    await assert.rejects(
      learnVim('parts', [...samples.slice(0, 2), { ...samples[2], output: 'different' }], 2),
      /VIM_HOLDOUT_FAILED/,
    )
  },
)

test(
  'ordered two-command replay rechecks the synthetic witness and never accepts custom commands',
  live,
  async () => {
    const { contract } = await learnVim('parts', samples, 2)
    assert.equal(contract.command, 'lowercase')
    assert.equal(contract.chain.second, 'sort_unique')
    assert.match(contract.chain.witnessDigest, /^[0-9a-f]{64}$/)
    const n = contract.available.filter(Boolean).length
    assert.equal(contract.candidates, n + n * n)
    for (const chain of [
      undefined,
      {},
      { ...contract.chain, second: '%sort u' },
      { ...contract.chain, argument: 'extra' },
      { ...contract.chain, witnessDigest: 'bad' },
    ])
      assert.throws(() => vimContract.parse({ ...contract, chain }))
    assert.throws(() => vimContract.parse({ ...contract, candidates: n }))
    const args = { text: 'VIM: SET SHIFTWIDTH=7:\n:QUIT!\n:quit!\nA | B' }
    assert.deepEqual(await runVim(contract, args), {
      text: ':quit!\na | b\nvim: set shiftwidth=7:',
    })
    for (const changed of [
      { ...contract, command: 'uppercase' },
      { ...contract, chain: { ...contract.chain, second: 'sort_descending' } },
      { ...contract, chain: { ...contract.chain, witnessDigest: '0'.repeat(64) } },
    ])
      await assert.rejects(runVim(changed, args), /VIM_WITNESS_CHANGED/)
    await assert.rejects(runVim(contract, { ...args, command: 'sort_ascending' }), /VIM_INPUT/)
  },
)

test(
  'two successive indent actions are eligible. Result bounds apply to each step',
  live,
  async () => {
    const pairs = ['abc', 'x\ny', '中文'].map((input) => ({
      input,
      output: input
        .split('\n')
        .map((line) => '    ' + line)
        .join('\n'),
    }))
    const { contract } = await learnVim('indent_four', pairs, 2)
    assert.deepEqual([contract.command, contract.chain.second], ['indent_two', 'indent_two'])
    assert.deepEqual(await runVim(contract, { text: 'fresh' }), { text: '    fresh' })
    await assert.rejects(runVim(contract, { text: 'a'.repeat(4095) }), /VIM_OUTPUT/)
  },
)

test(
  'CLI learns a two-step native Vim operation and MCP calls it with new inventory lines',
  live,
  async () => {
    const result = await vimChainDemo()
    assert.deepEqual(result.steps, ['lowercase', 'sort_unique'])
    assert.equal(result.training, 2)
    assert.equal(result.heldOut, 1)
    assert.equal(result.result.text, 'a-01\nkit-02\nslot-9\n')
  },
)
