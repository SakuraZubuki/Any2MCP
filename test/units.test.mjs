import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { authorizedTools } from '../dist/catalog.js'
import { learned, saveTool } from '../dist/capability.js'
import { withClient, call } from '../dist/client.js'
import { recipes } from '../dist/units/catalog.js'
import { checkedValue, decimal, holdout, registry, snapshot, verify } from '../dist/units/engine.js'
import {
  discoverUnits,
  describeUnits,
  isUnitsIdentity,
  runUnits,
  unitsContract,
} from '../dist/units/index.js'
import { validation } from '../examples/units/validation.mjs'
import { unitsDemo } from '../examples/units/demo.mjs'

const live = {
  skip:
    process.platform !== 'darwin' ||
    !existsSync('/usr/bin/units') ||
    !existsSync('/usr/share/misc/units.lib')
      ? 'Needs macOS Darwin units and its system registry'
      : false,
  timeout: 60000,
}
const recipe = recipes.find((r) => r.operation === 'inch_to_cm')
const mock = {
  count: 1,
  prefixes: 1,
  version: 'Darwin units',
  programDigest: 'b'.repeat(64),
  registryDigest: 'c'.repeat(64),
  supports: (r) => r === recipe,
  convert: async (_, amount) => ({ 1: '2.54\n', 2.5: '6.35\n', 0.125: '0.3175\n' })[amount],
}

test('all reviewed unit pairs have a separate test value and a unique immutable operation', () => {
  assert.equal(recipes.length, 32)
  assert.equal(new Set(recipes.map((r) => r.dimension)).size, 13)
  assert.deepEqual(
    Object.keys(validation).sort(),
    recipes.map((r) => 'units_' + r.operation).sort(),
  )
  assert.equal(new Set(recipes.map((r) => r.from + ' ' + r.to)).size, recipes.length)
  assert.ok(Object.isFrozen(recipes))
  for (const r of recipes) {
    const [value, expected] = validation['units_' + r.operation]
    assert.ok(Object.isFrozen(r))
    assert.ok(!['1', '2.5', holdout].includes(value))
    assert.ok(Math.abs(Number(expected) / (Number(value) * r.factor) - 1) < 1e-12)
    assert.notEqual(value, expected)
  }
})

test('registry detects explicit names and supported prefixes without trusting free-form unit strings', () => {
  const text = 'm !a!\nc- 0.01\ninch 2.54 cm\n# note\n'
  const db = registry(Buffer.from(text))
  assert.equal(db.count, 2)
  assert.equal(db.prefixes, 1)
  assert.ok(db.supports(recipe))
  assert.ok(!db.supports({ ...recipe }))
  assert.ok(!registry(Buffer.from('m !a!\ninch 2.54 cm\n')).supports(recipe))
  assert.notEqual(
    db.registryDigest,
    registry(Buffer.from(text.replace('2.54', '2.55'))).registryDigest,
  )
  for (const value of [
    '',
    'm',
    'm !a!\nm 0\n',
    'm\t!\nc- 0.01\nc- 0.01\n',
    'a?\t1\n',
    'bad\t!a!\0',
    'a'.repeat(81) + ' 1\n',
  ]) {
    assert.throws(() => registry(Buffer.from(value)), /UNITS_REGISTRY/)
  }
  assert.throws(() => registry(Buffer.alloc(262145)), /UNITS_REGISTRY/)
})

test('absent, partial and drifting registries cannot publish unverified tools', async () => {
  const missing = await discoverUnits(async () => undefined)
  assert.equal(missing.report.status, 'missing')
  assert.deepEqual(missing.tools, [])
  const unavailable = await discoverUnits(async () => {
    throw new Error('missing')
  })
  assert.equal(unavailable.report.status, 'unavailable')
  let calls = 0
  const partial = await discoverUnits(async () => ({
    ...mock,
    convert: async (r, v) => {
      calls++
      return mock.convert(r, v)
    },
  }))
  assert.equal(calls, 3)
  assert.equal(partial.report.status, 'partial')
  assert.equal(partial.report.verified, 1)
  assert.equal(partial.report.skipped, 31)
  assert.equal(partial.tools[0].name, 'units_inch_to_cm')
  for (const property of ['programDigest', 'registryDigest']) {
    let reads = 0
    const changed = await discoverUnits(async () =>
      ++reads === 1 ? mock : { ...mock, [property]: 'd'.repeat(64) },
    )
    assert.equal(changed.report.status, 'changed')
    assert.equal(changed.tools.length, 0)
  }
})

test('a mismatch, failed conversion or incorrect holdout is excluded', async () => {
  assert.equal(await verify(mock, recipe), 'verified')
  assert.equal(await verify({ ...mock, convert: async () => '2.53\n' }, recipe), 'mismatch')
  assert.equal(
    await verify(
      { ...mock, convert: async (r, v) => (v === holdout ? '0.31751\n' : mock.convert(r, v)) },
      recipe,
    ),
    'holdout-mismatch',
  )
  const failed = await discoverUnits(async () => ({
    ...mock,
    convert: async () => {
      throw new Error('private text')
    },
  }))
  assert.equal(failed.report.checks.find((c) => c.name === 'units_inch_to_cm').status, 'failed')
  assert.deepEqual(failed.tools, [])
  assert.doesNotMatch(JSON.stringify(failed), /private text/)
})

test('the contract pins the direction, units, version, precision, field lengths and reference digest', async () => {
  const {
    tools: [tool],
  } = await discoverUnits(async () => mock)
  const { contract: c, path, name } = tool
  assert.ok(isUnitsIdentity(name, path, c))
  assert.ok(!isUnitsIdentity('other', path, c))
  assert.ok(!isUnitsIdentity(name, '/other', c))
  assert.match(describeUnits(c), /positive decimal/)
  for (const patch of [
    { from: 'foot' },
    { to: 'meter' },
    { operation: 'cm_to_meter' },
    { dimension: 'volume' },
    { version: 'other' },
    { recipeDigest: '0'.repeat(64) },
    { registryDigest: 'x' },
    { precision: 16 },
    { heldOut: 0 },
    { samples: 1 },
    { format: '%.2f' },
    { executable: 'app' },
    { library: 'file' },
    { factor: 2.54 },
    { inputs: [] },
    { outputs: c.inputs },
  ]) {
    assert.ok(!unitsContract.safeParse({ ...c, ...patch }).success)
  }
  await assert.rejects(runUnits({ ...c, from: 'unknown' }, { value: '2' }), /UNITS_CONTRACT/)
  for (const value of [
    '0',
    '0.00',
    '01',
    '-2',
    '+3',
    '1.',
    '0.0000001',
    '.4',
    '1000000000',
    ' 1',
    '1 ',
    '1e3',
    'NaN',
    'Infinity',
    '1 kg',
    '1/2',
    '1|4',
    '1\ncm',
    '2\n',
    '1\0',
    '123456789.1234567',
    3,
    null,
  ]) {
    assert.equal(decimal.safeParse(value).success, false)
    await assert.rejects(runUnits(c, { value }), /UNITS_INPUT/)
  }
  await assert.rejects(runUnits(c, { value: '5', to: 'km' }), /UNITS_INPUT/)
})

test('result parser checks reference values before rounding and rejects extra output', () => {
  assert.equal(checkedValue('2.54e-06\n', recipe, '0.000001'), '0.00000254')
  assert.equal(checkedValue('313580244.060381\n', recipe, '123456789.00015'), '313580244.06')
  for (const raw of [
    '2.54',
    '2.54 cm\n',
    '2.54\n2.54\n',
    'nan\n',
    'NaN\n',
    '+2.54\n',
    'Infinity\n',
    ' 2.54\n',
    '2.54\n\n',
  ]) {
    assert.throws(() => checkedValue(raw, recipe, '1'), /UNITS_OUTPUT/)
  }
  for (const raw of ['0\n', '2.53\n', '2.540000001\n'])
    assert.throws(() => checkedValue(raw, recipe, '1'), /UNITS_MISMATCH/)
})

test(
  'each system operation accepts both domain boundaries and never takes custom units',
  live,
  async () => {
    const s = await snapshot(performance.now() + 20000)
    assert.ok(s.count >= recipes.length && s.prefixes > 0)
    assert.equal(s.version, 'Darwin units')
    await assert.rejects(s.convert({ ...recipe, from: 'meter' }, '1'), /UNITS_UNLISTED/)
    await assert.rejects(s.convert(recipe, '1\nmeter'), /UNITS_INPUT/)
    for (const r of recipes) {
      if (!s.supports(r)) continue
      for (const value of ['0.000001', '999999999.999999']) {
        const raw = await s.convert(r, value)
        const output = checkedValue(raw, r, value)
        assert.match(output, /^\d+(?:\.\d+)?$/)
        assert.ok(output.length <= 24)
        assert.ok(Math.abs(Number(output) / Number(raw) - 1) < 5.1e-12)
      }
    }
  },
)

test('live tools require provider scope and detect changed evidence', live, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-units-test-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const { tools } = await discoverUnits()
  const subset = tools
    .filter((t) => ['units_kg_to_gram', 'units_inch_to_cm'].includes(t.name))
    .map((t) => learned({ ...t, origin: 'cli:units' }))
  assert.equal(subset.length, 2)
  const empty = { allowOrigin: [], allowWrite: [] }
  assert.deepEqual(authorizedTools(subset, empty), [])
  assert.deepEqual(authorizedTools(subset, { ...empty, allowPack: ['units'] }), [])
  assert.equal(authorizedTools(subset, { ...empty, allowUnits: true }).length, 2)
  assert.doesNotMatch(JSON.stringify(subset), /\/usr\/|\/dev\/|%.16g|units\.lib|"0\.125"/)
  for (const item of subset) await saveTool(dir, item)
  const c = subset[0].contract
  for (const key of ['programDigest', 'registryDigest'])
    await assert.rejects(runUnits({ ...c, [key]: '0'.repeat(64) }, { value: '1' }), /UNITS_CHANGED/)
  await withClient(
    dir,
    { ...empty, allowUnits: true, only: ['units_kg_to_gram'] },
    async (client) => {
      const { tools } = await client.listTools()
      assert.equal(tools.length, 1)
      assert.equal(tools[0].annotations.readOnlyHint, true)
      assert.deepEqual(await call(client, 'units_kg_to_gram', { value: '0.47' }), { value: '470' })
      await assert.rejects(call(client, 'units_kg_to_gram', { value: '0.47 kg' }), /UNITS_FAILED/)
      await assert.rejects(call(client, 'units_kg_to_gram', { value: '1', source: 'inch' }))
    },
  )
})

test(
  'discovery CLI plus stdio MCP verify additional inputs and convert a CSV panel width',
  live,
  async () => {
    const report = await unitsDemo()
    assert.equal(report.verified, report.validation.passed)
    assert.equal(report.validation.failed, 0)
    assert.equal(report.reviewed, report.verified + report.skipped)
    assert.deepEqual(report.panel, { key: 'Panel-B', cm: '31.75', meters: '0.3175' })
  },
)
