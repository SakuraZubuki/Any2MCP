import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { authorizedTools } from '../dist/catalog.js'
import { learned } from '../dist/capability.js'
import {
  calcContract,
  calcDecimal,
  describeCalc,
  discoverCalc,
  isCalcIdentity,
  runCalc,
} from '../dist/calc/index.js'
import {
  checkedRows,
  document,
  formulaDigest,
  recipes,
  row,
  sample,
  sandbox,
} from '../dist/calc/catalog.js'
import { matches, snapshot } from '../dist/calc/host.js'
import { locate } from '../dist/office/engine.js'
import { calcDemo } from '../examples/calc/demo.mjs'
import { validation } from '../examples/calc/validation.mjs'

const live = {
  skip:
    process.platform === 'darwin' &&
    existsSync('/usr/bin/sandbox-exec') &&
    (await locate().catch(() => null))
      ? false
      : 'Needs local LibreOffice Calc and the macOS network-denial policy',
  timeout: 90000,
}
const profile = {
  version: '26.8.0.0.alpha0',
  programDigest: '1'.repeat(64),
  registryDigest: '2'.repeat(64),
  isolationDigest: '3'.repeat(64),
  async calculate(rows) {
    return rows.map(() => '0')
  },
}
const tools = (await discoverCalc(async () => profile)).tools
const abs = tools.find((t) => t.name === 'calc_abs')
const multiply = tools.find((t) => t.name === 'calc_multiply')

test('sixteen fixed contracts pin argument order, environment and formula metadata', async () => {
  assert.equal(tools.length, 16)
  assert.deepEqual(Object.keys(validation).sort(), tools.map((t) => t.name).sort())
  assert.equal(new Set(recipes.map(formulaDigest)).size, recipes.length)
  assert.equal(recipes.filter((r) => r.arity === 1).length, 10)
  for (const t of tools) {
    assert.ok(isCalcIdentity(t.name, t.path, t.contract))
    assert.match(describeCalc(t.contract), /LibreOffice Calc/)
  }
  assert.equal(isCalcIdentity('calc_other', abs.path, abs.contract), false)
  assert.equal(isCalcIdentity(abs.name, '/other', abs.contract), false)
  for (const patch of [
    { formula: 'SUM' },
    { file: 'custom.fods' },
    { args: [] },
    { operation: 'round_up' },
    { sourceFilter: 'external' },
    { inputs: multiply.contract.inputs },
    { outputs: [] },
    { heldOut: 0 },
    { samples: 1 },
    { formulaDigest: 'f'.repeat(64) },
    { isolationDigest: 'bad' },
    { programDigest: 'x' },
  ])
    assert.equal(calcContract.safeParse({ ...abs.contract, ...patch }).success, false)
  assert.ok(
    !calcContract.safeParse({
      ...multiply.contract,
      inputs: [...multiply.contract.inputs].reverse(),
    }).success,
  )
  for (const prop of ['version', 'programDigest', 'registryDigest', 'isolationDigest'])
    assert.equal(matches({ ...profile, [prop]: 'changed' }, profile), false)
  await assert.rejects(
    runCalc({ ...abs.contract, formulaDigest: 'f'.repeat(64) }, { value: '2' }),
    /CALC_CONTRACT/,
  )
})

test('only bounded signed decimal strings can enter the temporary numeric cells', async () => {
  for (const value of ['0', '0.000', '42', '-9999.999', '9999.999', '-0.001', '0.001'])
    assert.ok(calcDecimal.safeParse(value).success)
  for (const value of [
    '',
    '+1',
    '-0',
    '-0.0',
    '01',
    '.1',
    '-2.',
    '-10000',
    '10000',
    '1.0001',
    '1e3',
    '1 2',
    '2\n',
    ' 42',
    '12\0',
    '1,2',
    '=A1',
    'file:///sample',
    '<tag>',
    '@sum',
    '+A1',
    '-A1',
    0,
    false,
    null,
  ]) {
    assert.equal(calcDecimal.safeParse(value).success, false)
    await assert.rejects(runCalc(abs.contract, { value }), /CALC_INPUT/)
  }
  await assert.rejects(runCalc(multiply.contract, { value: '1' }), /CALC_INPUT/)
  await assert.rejects(runCalc(abs.contract, { value: '2', extra: '3' }), /CALC_INPUT/)
})

test('fixed ODF templates contain scalar integer operands and row-local references only', () => {
  const calls = recipes.flatMap((r) => [sample(r, 0), sample(r, 1)])
  const xml = document(calls)
  assert.equal(xml.match(/office:value-type="float" office:value="-?\d+"/g).length, 64)
  assert.equal(xml.match(/table:formula="of:=/g).length, 32)
  assert.doesNotMatch(
    xml,
    /<text:|office:scripts|xlink:|href=|https?:|file:|macro:|DOCTYPE|ENTITY|#/,
  )
  assert.match(sandbox, /deny network\*/)
  for (const [i, formula] of [...xml.matchAll(/table:formula="of:=([^"]+)"/g)].entries()) {
    const refs = [...formula[1].matchAll(/\[\.[AB](\d+)\]/g)]
    assert.ok(refs.length > 0 && refs.every((m) => m[1] === String(i + 1)))
  }
  const valid = sample(recipes[0], 0)
  assert.throws(() => document([...calls, valid]), /CALC_ROWS/)
  assert.throws(() => document([{ ...valid, a: '12' }]), /CALC_CELL/)
  assert.throws(() => document([{ ...valid, b: 10000000n }]), /CALC_CELL/)
  assert.throws(
    () => document([{ ...valid, recipe: { ...valid.recipe, formula: '1' } }]),
    /CALC_FORMULA/,
  )
  assert.throws(() => row({ ...valid.recipe }, '3'), /CALC_INPUT/)
})

test('row validation rejects stale inputs, changed outputs, error strings and extra cells', () => {
  const item = row(recipes[0], '-2.5')
  assert.deepEqual(checkedRows([item], '"-2500","0","2500"\n'), ['2.5'])
  for (const line of [
    '"2500","0","2500"',
    '"-2500","1","2500"',
    '"-2500","0","2499"',
    '"-2500","0","#VALUE!"',
    '"-2500","0","2.5e3"',
    '"-2500","0","2500","1"',
  ])
    assert.deepEqual(checkedRows([item], line + '\n'), [null])
  assert.throws(() => checkedRows([item], 'bad'), /CALC_OUTPUT/)
  assert.throws(() => checkedRows([item], '\n\n'), /CALC_OUTPUT/)
})

test('discovery refuses a missing environment, changed installation or failed holdout', async () => {
  const missing = await discoverCalc(async () => undefined)
  assert.equal(missing.report.status, 'missing')
  assert.deepEqual(missing.tools, [])
  const bad = await discoverCalc(async () => {
    throw new Error('private detail')
  })
  assert.equal(bad.report.status, 'unavailable')
  assert.doesNotMatch(JSON.stringify(bad), /private detail/)
  let reads = 0
  const changed = await discoverCalc(async () =>
    ++reads === 1 ? profile : { ...profile, registryDigest: 'f'.repeat(64) },
  )
  assert.equal(changed.report.status, 'changed')
  assert.deepEqual(changed.tools, [])
  const partial = await discoverCalc(async () => ({
    ...profile,
    async calculate(rows) {
      return rows.map((_, i) => (i === (rows.length === 32 ? 0 : 1) ? null : '0'))
    },
  }))
  assert.equal(partial.report.status, 'partial')
  assert.equal(partial.report.verified, 14)
  assert.equal(partial.report.checks[0].status, 'mismatch')
  assert.equal(partial.report.checks[1].status, 'holdout-mismatch')
})

test('independent Calc and Office grants never imply one another', () => {
  const catalog = tools.map((t) => learned({ ...t, origin: 'cli:calc' }))
  assert.doesNotMatch(
    JSON.stringify(catalog),
    /\.fods|INT\(|TRUNC\(|\.app|sandbox-exec|profile|--headless|-0\.375/,
  )
  const policy = { allowOrigin: [], allowWrite: [] }
  assert.deepEqual(authorizedTools(catalog, policy), [])
  assert.deepEqual(authorizedTools(catalog, { ...policy, allowOffice: true }), [])
  assert.deepEqual(
    authorizedTools(catalog, { ...policy, allowCalc: true, only: ['calc_abs'] }).map((t) => t.name),
    ['calc_abs'],
  )
})

test(
  'real isolated Calc checks 16 new inputs, rounding ties and fixed-point limits in one batch',
  live,
  async () => {
    const app = await snapshot()
    const calls = recipes.map((r) => {
      const [input] = validation['calc_' + r.operation]
      return r.arity === 1 ? row(r, input.value) : row(r, input.left, input.right)
    })
    const expected = recipes.map((r) => validation['calc_' + r.operation][1].value)
    const extra = [
      ['round_up', '-0.001', '0', '0'],
      ['round_up', '1.001', '0', '2'],
      ['round_down', '-0.001', '0', '-1'],
      ['round', '-1.5', '0', '-2'],
      ['multiply', '-9999.999', '9999.999', '-99999980.000001'],
      ['square', '0.001', '0', '0.000001'],
      ['mean', '9999.999', '-9999.998', '0.0005'],
    ]
    for (const [op, a, b, result] of extra) {
      calls.push(
        row(
          recipes.find((r) => r.operation === op),
          a,
          b,
        ),
      )
      expected.push(result)
    }
    assert.deepEqual(await app.calculate(calls), expected)
    await assert.rejects(runCalc(abs.contract, { value: '1' }), /CALC_CHANGED/)
  },
)

test(
  'CLI verification and a scoped stdio client compose absolute value and integer ceiling',
  live,
  async () => {
    const result = await calcDemo()
    assert.equal(result.verified, 16)
    assert.deepEqual(result.results, {
      absoluteCeiling: '18',
      calc_round_up: '-1',
      calc_subtract: '0.001',
    })
  },
)
