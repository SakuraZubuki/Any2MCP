import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, readFile, writeFile, symlink, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { nativeDemo } from '../examples/native/demo.mjs'
import {
  loadNativeSources,
  nativeContract,
  isNativeIdentity,
  learnNative,
  runNative,
  validateExamples,
} from '../dist/native/index.js'
import { bridgeDigest } from '../dist/native/host.js'
import { call, withClient } from '../dist/client.js'
import { loadTools } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'

const letters = 'examples/native/LetterDesk.swift'
const stock = 'examples/native/StockDesk.swift'
const samples = JSON.parse(await readFile('examples/native/letters.json', 'utf8'))
const cli = (...args) => promisify(execFile)(process.execPath, ['dist/cli.js', ...args])
const mac = { skip: process.platform !== 'darwin' ? 'AppKit requires macOS' : false }
const emptyPolicy = { allowOrigin: [], allowWrite: [] }
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-native-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('reject unusable or repeated examples before reading or compiling source', async () => {
  const [a, b] = samples.training
  for (const raw of [
    { ...samples, training: [a] },
    { ...samples, training: [a, a] },
    { ...samples, heldOut: [] },
    { ...samples, heldOut: [b] },
    { ...samples, heldOut: [{ input: { text: 'different' }, expected: 'Different' }] },
    { ...samples, training: [a, { ...b, expected: a.expected }] },
    { ...samples, training: [a, { ...b, input: { heading: '\0hidden' } }] },
    { ...samples, source: 'extra' },
  ])
    await assert.rejects(learnNative('missing.swift', 'new_panel', raw), /NATIVE_EXAMPLES/)
  assert.deepEqual(validateExamples(samples).keys, ['heading'])
})

test('source grants only hash reviewed files in order and fail closed on changes', async (t) => {
  const dir = await temporary(t)
  const invalid = join(dir, 'Plain.swift')
  await writeFile(invalid, 'Not compilable. Reading grants must not compile anything.')
  const list = await loadNativeSources([stock, invalid, letters])
  assert.deepEqual(
    Array.from(list.values(), (b) => b.file),
    [resolve(stock), invalid, resolve(letters)],
  )
  const grant = Array.from(list.values())[1]
  assert.equal(list.get(grant.sourceDigest), grant)
  await assert.rejects(loadNativeSources([stock, stock]), /DUPLICATE_NATIVE_SOURCE/)
  await assert.rejects(loadNativeSources(['examples/native/letters.json']), /NATIVE_SOURCE/)
  if (process.platform !== 'win32') {
    const link = join(dir, 'linked.swift')
    await symlink(invalid, link)
    await assert.rejects(loadNativeSources([link]), /NATIVE_SOURCE/)
  }
  const contract = {
    provider: 'native',
    operation: 'check',
    sourceDigest: grant.sourceDigest,
    bridgeDigest,
    layoutDigest: 'a'.repeat(64),
    route: { fields: [[1]], button: [2], output: [3] },
    training: 2,
    heldOut: 1,
    candidates: 2,
    inputs: [{ name: 'text', min: 1, max: 4096 }],
    outputs: [{ name: 'result', min: 1, max: 4096 }],
  }
  assert.ok(isNativeIdentity('check', contract))
  assert.ok(!isNativeIdentity('wrong', contract))
  for (const changed of [
    { source: invalid },
    { command: 'other' },
    { route: { fields: [[1]], button: [1], output: [3] } },
    { training: 1 },
    { heldOut: 0 },
  ])
    assert.throws(() => nativeContract.parse({ ...contract, ...changed }))
  await assert.rejects(runNative(contract, { text: 'x' }, new Map()), /NATIVE_NOT_APPROVED/)
  await assert.rejects(runNative(contract, { text: 'x', filename: stock }, list), /NATIVE_INPUT/)
  await assert.rejects(
    runNative({ ...contract, bridgeDigest: '0'.repeat(64) }, { text: 'x' }, list),
    /NATIVE_CHANGED/,
  )
  await writeFile(invalid, 'Changed after approval')
  await assert.rejects(runNative(contract, { text: 'x' }, list), /NATIVE_CHANGED/)
})

test('CLI requires affirmative source approval before learning', async (t) => {
  const dir = await temporary(t)
  await assert.rejects(
    cli(
      'learn-native',
      stock,
      '--name',
      'units',
      '--examples',
      'examples/native/stock.json',
      '--tools',
      dir,
    ),
    /--confirm-native/,
  )
  assert.deepEqual(await readdir(dir), [])
})

test(
  'AppKit learns different layouts using CLI demonstrations and MCP replays fresh inputs',
  mac,
  async (t) => {
    let result
    try {
      result = await nativeDemo()
    } catch (e) {
      if (String(e.stderr).includes('NATIVE_UNAVAILABLE'))
        return t.skip('Swift compiler or SDK unavailable')
      throw e
    }
    assert.deepEqual(result.learned, [
      { name: 'upper_heading', candidates: 2, training: 2, heldOut: 1 },
      { name: 'available_units', candidates: 8, training: 2, heldOut: 1 },
    ])
    assert.deepEqual(result.results, {
      upper_heading: { result: 'APRIL DAYS' },
      available_units: { result: '53' },
    })
  },
)

test(
  'the holdout cannot decide a tie. Mismatch and changing AppKit controls stop discovery.',
  mac,
  async (t) => {
    const ambiguous = {
      training: [
        { input: { heading: 'a b' }, expected: 'A B' },
        { input: { heading: 'c d' }, expected: 'C D' },
      ],
      heldOut: samples.heldOut,
    }
    try {
      await learnNative(letters, 'ambiguous', ambiguous)
      assert.fail('Two buttons match the training examples')
    } catch (e) {
      if (e.message === 'NATIVE_UNAVAILABLE') return t.skip('Swift compiler or SDK unavailable')
      assert.match(e.message, /NATIVE_AMBIGUOUS/)
    }
    await assert.rejects(
      learnNative(letters, 'mismatch', {
        ...samples,
        heldOut: [{ ...samples.heldOut[0], expected: 'unrelated' }],
      }),
      /NATIVE_HOLDOUT_FAILED/,
    )
    const dir = await temporary(t)
    const changing = join(dir, 'Varying.swift')
    await writeFile(
      changing,
      (await readFile(letters, 'utf8')).replace('title: "全大写"', 'title: UUID().uuidString'),
    )
    await assert.rejects(learnNative(changing, 'unstable', samples), /NATIVE_LAYOUT_CHANGED/)
  },
)

test(
  'nested AppKit path is structural, separately authorized, and pinned to the approved Swift bytes',
  mac,
  async (t) => {
    const dir = await temporary(t)
    const source = join(dir, 'Warehouse.swift')
    await writeFile(source, await readFile(stock))
    const tools = join(dir, 'tools')
    let status
    try {
      status = await cli(
        'learn-native',
        source,
        '--confirm-native',
        '--name',
        'remaining',
        '--examples',
        'examples/native/stock.json',
        '--tools',
        tools,
      )
    } catch (e) {
      if (String(e.stderr).includes('NATIVE_UNAVAILABLE'))
        return t.skip('Swift compiler or SDK unavailable')
      throw e
    }
    assert.equal(JSON.parse(status.stdout).authorization, 'none')
    const [tool] = await loadTools(tools)
    const raw = JSON.stringify(tool)
    assert.doesNotMatch(
      raw,
      /Warehouse|StockDesk|\.swift|预留量|分配预留|subtract|已计算|"127"|"83"|"74"|"59"|expected/,
    )
    const { contract } = tool
    assert.deepEqual(
      contract.inputs.map((f) => f.name),
      ['held', 'inventory'],
    )
    assert.deepEqual(contract.route, {
      fields: [
        [0, 0, 1],
        [0, 0, 0],
      ],
      button: [0, 1, 1],
      output: [0, 2, 1],
    })
    assert.deepEqual(authorizedTools([tool], emptyPolicy), [])
    const wrong = await loadNativeSources([letters])
    assert.deepEqual(authorizedTools([tool], emptyPolicy, new Map(), wrong), [])
    const args = { held: '17', inventory: '92' }
    await withClient(tools, { ...emptyPolicy, allowNative: [source] }, async (client) => {
      const { tools: listed } = await client.listTools()
      assert.equal(listed.length, 1)
      assert.equal(listed[0].outputSchema.properties.result.maxLength, 4096)
      assert.deepEqual(await call(client, 'remaining', args), { result: '75' })
      await assert.rejects(
        call(client, 'remaining', { ...args, held: 'invalid' }),
        /NATIVE_EMPTY_RESULT/,
      )
      await writeFile(source, '// different source. Must not compile after grant.')
      await assert.rejects(call(client, 'remaining', args), /NATIVE_CHANGED/)
    })
  },
)
