import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { compileWat, wasmDemo } from '../examples/wasm/demo.mjs'
import {
  isWasmIdentity,
  learnWasm,
  loadWasmSources,
  runWasm,
  wasmContract,
} from '../dist/wasm/index.js'
import { batch, snapshot } from '../dist/wasm/host.js'
import { call, withClient } from '../dist/client.js'
import { authorizedTools } from '../dist/catalog.js'
import { learned, loadTools, saveTool } from '../dist/capability.js'

const inventory = JSON.parse(await readFile('examples/wasm/examples.json', 'utf8'))
const stock = await compileWat(await readFile('examples/wasm/stock.wat', 'utf8'))
const name = 'available_units'
const input = { inventory: '65', held: '12' }
const row = (inventory, held, expected) => ({ input: { inventory, held }, expected })
const single = '(func (export "items") (param i32) (result i32) local.get 0)'
const units = await compileWat('(module ' + single + ')')

async function fixture(t, bytes = stock) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-wasm-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'test.wasm')
  await writeFile(file, bytes)
  return { file, dir }
}

test('reviewed WAT builds a learned CLI tool and runs a new input over MCP', async () => {
  assert.deepEqual(await wasmDemo(), {
    name,
    exportName: 'available',
    parameters: ['inventory', 'held'],
    candidates: 6,
    training: 2,
    heldOut: 1,
    authorization: 'none',
    result: { result: '53' },
  })
})

test('learning requires explicit confirmation and does not grant access', async (t) => {
  const { file, dir } = await fixture(t)
  const tools = join(dir, 'tools')
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      'dist/cli.js',
      'learn-wasm',
      file,
      '--name',
      name,
      '--examples',
      'examples/wasm/examples.json',
      '--tools',
      tools,
    ]),
    /--confirm-wasm/,
  )
  assert.deepEqual(await readdir(dir), ['test.wasm'])
  const spec = await learnWasm(file, name, inventory)
  const saved = await saveTool(tools, learned({ ...spec, origin: 'file:wasm', path: '/' + name }))
  const stored = await readFile(saved, 'utf8')
  assert.ok(!stored.includes(dir))
  assert.doesNotMatch(stored, /"127"|"83"|"59"|test\.wasm|expected|AGFzbQ/)
  const policy = { allowOrigin: [], allowWrite: [] }
  assert.deepEqual(authorizedTools(await loadTools(tools), policy), [])
  await withClient(tools, { ...policy, allowWasm: [file] }, async (client) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [name],
    )
    await assert.rejects(call(client, name, { ...input, held: '1e1' }), /WASM_INPUT/)
    await writeFile(file, units)
    await assert.rejects(call(client, name, input), /WASM_CHANGED/)
  })
})

test('two matches cannot use the holdout as a tie-breaker, and no match or bad holdout fails', async (t) => {
  const { file } = await fixture(t)
  await assert.rejects(
    learnWasm(file, name, {
      training: [row('4', '2', '2'), row('5', '4', '1')],
      heldOut: [row('8', '4', '4')],
    }),
    /WASM_AMBIGUOUS/,
  ) // subtraction and whole-box division
  await assert.rejects(
    learnWasm(file, name, {
      training: [row('4', '2', '6'), row('5', '4', '9')],
      heldOut: [row('8', '4', '12')],
    }),
    /WASM_AMBIGUOUS/,
  ) // both parameter orders of addition
  await assert.rejects(
    learnWasm(file, name, { ...inventory, training: [row('4', '2', '73'), row('5', '4', '91')] }),
    /WASM_NO_MATCH/,
  )
  await assert.rejects(
    learnWasm(file, name, { ...inventory, heldOut: [row('48', '9', '0')] }),
    /WASM_HOLDOUT_FAILED/,
  )
})

test('sample sets are distinct, consistent, bounded and strictly typed', async (t) => {
  const { file } = await fixture(t)
  const [a, b] = inventory.training
  for (const patch of [
    { training: [a] },
    { training: [a, b, a] },
    { heldOut: [] },
    { heldOut: [a] },
    { heldOut: [{ ...a, input: { inventory: '4' } }] },
    { training: [a, { ...b, expected: a.expected }] },
    { training: [a, row('20', '4', '16')] },
    { training: [a, { ...b, expected: 44 }] },
    { training: [a, row('14', '4.0', '10')] },
    { training: [a, row('14', '-0', '14')] },
    { training: [a, row('14', '03', '11')] },
    { training: [a, { ...b, extra: 'value' }] },
    { training: [a, { ...b, input: { ...b.input, ['__proto__']: '1' } }] },
    { heldOut: [{ input: { inventory: '4', held: '5', extra: '6' }, expected: '-1' }] },
    {
      training: Array.from({ length: 7 }, (_, i) =>
        row(String(i + 12), String(i * 3), String(12 - 2 * i)),
      ),
      heldOut: [a, b],
    },
    { source: 'inline' },
  ])
    await assert.rejects(learnWasm(file, name, { ...inventory, ...patch }), /WASM_EXAMPLES/)
})

test('contract, grants, argument shape, wiring and synthetic witness are checked again', async (t) => {
  const { file, dir } = await fixture(t)
  const { contract: c } = await learnWasm(file, name, inventory)
  assert.equal(isWasmIdentity(name, c), true)
  assert.equal(isWasmIdentity('other', c), false)
  for (const patch of [
    { file },
    { parameters: ['inventory', 'inventory'] },
    { parameters: ['held'] },
    { parameters: ['stock', 'held'] },
    { inputs: c.inputs.toReversed() },
    { exportName: 'bad-name' },
    { candidates: 3 },
    { heldOut: 0 },
    { training: 7, heldOut: 2 },
    { outputs: [{ name: 'output', min: 1, max: 11 }] },
    { sourceDigest: 'x' },
  ])
    assert.ok(!wasmContract.safeParse({ ...c, ...patch }).success)
  const other = join(dir, 'units.wasm')
  await writeFile(other, units)
  const grants = await loadWasmSources([other, file])
  assert.deepEqual(
    [...grants.values()].map((src) => src.file),
    [other, file],
  )
  assert.equal(grants.get(c.sourceDigest).file, file)
  await assert.rejects(loadWasmSources([file, file]), /DUPLICATE_WASM_SOURCE/)
  await assert.rejects(runWasm(c, input, await loadWasmSources([other])), /WASM_NOT_APPROVED/)
  for (const patch of [
    { parameters: ['held', 'inventory'] },
    { exportName: 'received' },
    { witnessDigest: '0'.repeat(64) },
  ]) {
    await assert.rejects(runWasm({ ...c, ...patch }, input, grants), /WASM_WITNESS/)
  }
  for (const patch of [
    { candidates: 4 },
    { exportName: 'unknown' },
    { exportName: 'dozens_to_items' },
  ]) {
    await assert.rejects(runWasm({ ...c, ...patch }, input, grants), /WASM_CONTRACT/)
  }
  for (const bad of [
    {},
    { ...input, another: '2' },
    ...['2147483648', '-2147483649', '01', '-0', '+1', '1.1', '1e1', '3 ', '', '\n', 4].map(
      (held) => ({ ...input, held }),
    ),
  ])
    await assert.rejects(runWasm(c, bad, grants), /WASM_INPUT/)
  assert.deepEqual(await runWasm(c, { inventory: '-2147483648', held: '1' }, grants), {
    result: '2147483647',
  })
  await writeFile(file, units)
  await assert.rejects(runWasm(c, input, grants), /WASM_CHANGED/)
})

test('the same module learns unit conversion and whole-box division, and reports traps', async (t) => {
  const { file } = await fixture(t)
  const grants = await loadWasmSources([file])
  const dozen = (n) => ({ input: { dozens: String(n) }, expected: String(n * 12) })
  const { contract: c } = await learnWasm(file, 'convert', {
    training: [dozen(2), dozen(3)],
    heldOut: [dozen(5), dozen(8)],
  })
  assert.equal(c.exportName, 'dozens_to_items')
  assert.equal(c.candidates, 1)
  assert.deepEqual(await runWasm(c, { dozens: '17' }, grants), { result: '204' })
  const { contract: boxes } = await learnWasm(file, 'boxes', {
    training: [row('20', '6', '3'), row('127', '83', '1')],
    heldOut: [row('74', '15', '4')],
  })
  assert.equal(boxes.exportName, 'full_boxes')
  await assert.rejects(runWasm(boxes, { inventory: '8', held: '0' }, grants), /WASM_TRAP/)
  assert.deepEqual(await runWasm(boxes, { inventory: '74', held: '6' }, grants), { result: '12' })
})

test('a new three-input component needs no adapter and can use all 72 wirings', async (t) => {
  const functions = Array.from(
    { length: 12 },
    (_, i) =>
      '(func (export "count' +
      i +
      '") (param i32 i32 i32) (result i32) local.get 0 i32.const ' +
      (i + 2) +
      ' i32.mul local.get 1 i32.sub local.get 2 i32.add)',
  )
  const { file } = await fixture(t, await compileWat('(module ' + functions.join('\n') + ')'))
  const sample = (pallets, broken, loose) => ({
    input: { broken: String(broken), loose: String(loose), pallets: String(pallets) },
    expected: String(12 * pallets - broken + loose),
  })
  const { contract } = await learnWasm(file, 'count_cases', {
    training: Array.from({ length: 7 }, (_, i) => sample(20 + i, 3 + 2 * i, 5 + i)),
    heldOut: [sample(7, 4, 2)],
  })
  assert.deepEqual(contract.parameters, ['pallets', 'broken', 'loose'])
  assert.equal(contract.candidates, 72)
  assert.equal(contract.exportName, 'count10')
  assert.deepEqual(await runWasm(contract, sample(3, 2, 7).input, await loadWasmSources([file])), {
    result: '41',
  })
})

test('reject unsupported structures, instructions, types and oversized or malformed files at grant time', async (t) => {
  const { file, dir } = await fixture(t)
  const alias = join(dir, 'alias.wasm')
  await symlink(file, alias)
  await assert.rejects(loadWasmSources([alias]), /WASM_SOURCE/)
  for (const mod of [
    '(import "math" "identity" (func (param i32) (result i32))) ' + single,
    '(memory 1) ' + single,
    '(table 1 funcref) ' + single,
    '(global i32 (i32.const 3)) ' + single,
    '(func $setup) (start $setup) ' + single,
    '(func (export "fraction") (param f64) (result f64) local.get 0)',
    '(func (export "many") (param i32 i32 i32 i32) (result i32) local.get 0)',
    '(func (export "two") (param i32) (result i32 i32) local.get 0 local.get 0)',
    '(func (export "extra") (param i32) (result i32) (local i32) local.get 0)',
    '(func (export "repeat") (param i32) (result i32) (loop nop) local.get 0)',
    '(func (export "call_item") (param i32) (result i32) local.get 0 call 1) ' + single,
    '(func (export "large") (param i32) (result i32) local.get 0 ' + 'i32.eqz '.repeat(128) + ')',
    Array.from({ length: 13 }, (_, i) => single.replace('items', 'items' + i)).join(' '),
    single.replace('items', 'constructor'),
  ]) {
    await writeFile(file, await compileWat('(module ' + mod + ')'))
    await assert.rejects(loadWasmSources([file]), /WASM_UNSUPPORTED/)
  }
  for (const bytes of [
    Buffer.alloc(8),
    stock.slice(0, -1),
    Buffer.concat([stock, Buffer.from([0, 1, 0])]),
    Buffer.concat([stock.subarray(0, 8), Buffer.from([1, 128, 128, 128, 128, 128, 1])]),
  ]) {
    await writeFile(file, bytes)
    await assert.rejects(loadWasmSources([file]), /WASM_UNSUPPORTED/)
  }
  await writeFile(file, Buffer.alloc(16385))
  await assert.rejects(loadWasmSources([file]), /WASM_SOURCE/)
})

test('batch and concurrency limits apply before starting extra workers', async (t) => {
  const { file } = await fixture(t)
  const source = await snapshot(file)
  const request = { name: 'available', args: [37, 8] }
  await assert.rejects(batch(source, Array(505).fill(request)), /WASM_LIMIT/)
  const running = Array.from({ length: 4 }, () => batch(source, [request]))
  await assert.rejects(batch(source, [request]), /WASM_BUSY/)
  assert.deepEqual(await Promise.all(running), [[29], [29], [29], [29]])
  assert.deepEqual(await batch(source, [request]), [29])
})

test('a training match which traps on the fixed probes cannot be learned', async (t) => {
  const module = await compileWat(
    '(module (func (export "packs") (param i32) (result i32) i32.const 100 local.get 0 i32.const 23 i32.sub i32.div_s))',
  )
  const { file } = await fixture(t, module)
  const sample = (n) => ({
    input: { perBox: String(n) },
    expected: String(Math.trunc(100 / (n - 23))),
  })
  await assert.rejects(
    learnWasm(file, 'packs', { training: [sample(33), sample(43)], heldOut: [sample(48)] }),
    /WASM_PROBE_FAILED/,
  )
})
