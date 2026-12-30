import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { loadTools } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'
import { call, withClient } from '../dist/client.js'
import { recipes } from '../dist/icu/catalog.js'
import { registry, verify } from '../dist/icu/engine.js'
import { discoverIcu, icuContract, isIcuIdentity, runIcu } from '../dist/icu/index.js'
import { installed } from '../dist/toolpacks/engine.js'
import { verifySuite } from '../dist/verification/index.js'
import { validation } from '../examples/icu/validation.mjs'

const cli = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args], { timeout: 60000 }))
      .stdout,
  )
const empty = { allowOrigin: [], allowWrite: [] }
const allowed = { ...empty, allowIcu: true }
const absent = !(await installed('uconv'))
const live = { skip: absent ? 'No system ICU uconv installed' : false, timeout: 90000 }
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-icu-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('only reviewed operations with distinct, non-identity examples can be learned', async () => {
  assert.ok(recipes.length >= 30)
  assert.equal(new Set(recipes.map((r) => r.operation)).size, recipes.length)
  assert.equal(new Set(recipes.map((r) => r.transform)).size, recipes.length)
  assert.equal(Object.keys(validation).length, recipes.length)
  for (const recipe of recipes) {
    assert.match(recipe.transform, /^[A-Za-z][A-Za-z0-9/_.-]*$/)
    const checks = [...recipe.checks, recipe.holdout, validation['icu_' + recipe.operation]]
    assert.equal(new Set(checks.map(([text]) => text)).size, 4)
    assert.ok(checks.every(([input, expected]) => input !== expected))
  }
  const recipe = recipes[0]
  let calls = 0
  const missing = {
    supports: () => false,
    convert: async () => {
      calls++
      return 'unreviewed'
    },
  }
  assert.equal(await verify(missing, recipe), 'not-listed')
  assert.equal(calls, 0)
  const fake = { ...missing, supports: () => true }
  assert.equal(await verify(fake, recipe), 'mismatch')
  assert.equal(calls, 1)
  const outputs = new Map(recipe.checks)
  fake.convert = async (_, text) => outputs.get(text) ?? 'different'
  assert.equal(await verify(fake, recipe), 'holdout-mismatch')
  outputs.set(...recipe.holdout)
  assert.equal(await verify(fake, recipe), 'verified')
})

test('registry hashes exact identifiers independent of order, rejects malformed lists', () => {
  const a = registry('Greek-Latin Any-NFC\n')
  assert.ok(a.listed.has('Greek-Latin'))
  assert.ok(!a.listed.has('Greek'))
  assert.equal(a.registryDigest, registry('Any-NFC\nGreek-Latin').registryDigest)
  assert.notEqual(a.registryDigest, registry('Greek-Latin/BGN Any-NFC').registryDigest)
  for (const raw of [
    '',
    'Any-NFC Any-NFC',
    'Any-NFC; Any-Remove',
    'Greek-Latin\0',
    'x'.repeat(129),
    Array.from({ length: 4097 }, (_, i) => 'A' + i).join(' '),
  ])
    assert.throws(() => registry(raw), /ICU_REGISTRY/)
})

test('missing uconv yields a usable empty report', async () => {
  // Exercise the missing-binary branch even on developer machines with ICU.
  const { tools, report } = await discoverIcu(absent ? undefined : async () => undefined)
  const failed = await discoverIcu(async () => {
    throw new Error('unavailable')
  })
  assert.equal(failed.report.status, 'unavailable')
  assert.deepEqual(failed.tools, [])
  assert.deepEqual(tools, [])
  assert.equal(report.status, 'missing')
  assert.equal(report.skipped, recipes.length)
})

test(
  'real discovery CLI and stdio MCP validate each installed operation against an additional input',
  live,
  async (t) => {
    const dir = await directory(t)
    const { report, files } = await cli('discover-icu', '--tools', dir)
    const tools = await loadTools(dir)
    assert.ok(['verified', 'partial'].includes(report.status))
    assert.equal(report.reviewed, recipes.length)
    assert.equal(report.verified, files.length)
    assert.equal(report.verified + report.skipped, recipes.length)
    assert.equal(report.checks.length, recipes.length)
    assert.equal(report.verified, tools.length)
    assert.ok(report.listed >= report.verified)
    assert.deepEqual(
      report.checks
        .filter((c) => c.status === 'verified')
        .map((c) => c.name)
        .sort(),
      tools.map((c) => c.name).sort(),
    )
    assert.equal(authorizedTools(tools, empty).length, 0)
    assert.equal(authorizedTools(tools, { ...empty, allowPack: ['uconv'] }).length, 0)
    assert.equal(authorizedTools(tools, allowed).length, tools.length)
    assert.doesNotMatch(
      JSON.stringify([report, tools]),
      /\/bin\/uconv|nǐ hǎo|東京|sakura|Café|--callback/,
    )
    const suite = {
      version: 1,
      cases: tools.map(({ name, origin, path, contract: c }) => {
        assert.equal(origin, 'cli:icu')
        assert.equal(c.version, report.version)
        assert.equal(c.samples, 2)
        assert.equal(c.heldOut, 1)
        assert.ok(isIcuIdentity(name, path, c))
        const [input, output] = validation[name]
        return { name, tool: name, input: { text: input }, expected: { text: output } }
      }),
    }
    await withClient(dir, allowed, async (client) => {
      const visible = (await client.listTools()).tools
      assert.equal(visible.length, tools.length)
      assert.ok(
        visible.every(
          (c) => c.annotations.readOnlyHint === true && c.annotations.destructiveHint === false,
        ),
      )
      const result = await verifySuite(client, suite)
      assert.equal(result.summary.passed, tools.length)
    })
    t.diagnostic(
      report.version +
        ' verified ' +
        tools.length +
        '/' +
        report.reviewed +
        ' reviewed IDs out of ' +
        report.listed +
        ' registered.',
    )
  },
)

test(
  'pinned binary, version, registry and operation reject changes and raw options',
  live,
  async (t) => {
    const { tools } = await discoverIcu()
    const item = tools.find((tool) => tool.name === 'icu_nfc')
    if (!item) return t.skip('Any-NFC unavailable on this ICU installation')
    const { name, path, contract: c } = item
    assert.equal(isIcuIdentity('icu_other', path, c), false)
    assert.equal(isIcuIdentity(name, '/other', c), false)
    for (const patch of [
      { transform: 'Any-Remove' },
      { transform: 'Any-NFC; Any-Remove' },
      { operation: 'upper' },
      { rule: 'Any-Upper' },
      { samples: 1 },
      { heldOut: 0 },
      { inputs: [{ name: 'text', min: 0, max: 4096 }] },
      { outputs: [{ name: 'text', min: 0, max: 9999 }] },
      { recipeDigest: 'a'.repeat(64) },
    ]) {
      assert.equal(icuContract.safeParse({ ...c, ...patch }).success, false)
      await assert.rejects(runIcu({ ...c, ...patch }, { text: 'private-value' }), {
        message: 'ICU_CONTRACT',
      })
    }
    for (const patch of [
      { programDigest: '1'.repeat(64) },
      { registryDigest: '2'.repeat(64) },
      { version: 'uconv v0.1 ICU 0.1' },
    ])
      await assert.rejects(runIcu({ ...c, ...patch }, { text: 'private-value' }), {
        message: 'ICU_CHANGED',
      })
    for (const args of [
      { text: '' },
      { text: '\0' },
      { text: '\ud800' },
      { text: 'x'.repeat(4097) },
      { text: 'x', options: 'Any-Upper' },
    ])
      await assert.rejects(runIcu(c, args), { message: 'ICU_INPUT' })
    const text = '-x Any-Remove; --version \n a\u0308'
    assert.equal((await runIcu(c, { text })).text, text.normalize('NFC'))
    const points = tools.find((tool) => tool.name === 'icu_unicode_points')
    if (points)
      await assert.rejects(runIcu(points.contract, { text: 'x'.repeat(1000) }), /ICU_OUTPUT/)
  },
)

test(
  'learn-kit keeps ICU grants distinct and exposes only the selected operation',
  live,
  async (t) => {
    const root = await directory(t)
    const dir = join(root, 'catalog')
    const kit = await cli('learn-kit', '--with-icu', '--out', dir)
    assert.equal(kit.authorization, 'none')
    assert.equal(kit.icu.verified, kit.providers.icu)
    const tools = await loadTools(dir)
    const entries = authorizedTools(tools, allowed)
    assert.equal(entries.length, kit.icu.verified)
    assert.ok(entries.every((t) => t.contract.provider === 'icu'))
    const [item, other] = entries
    await withClient(dir, { ...allowed, only: [item.name] }, async (client) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        [item.name],
      )
      const [input, expected] = validation[item.name]
      assert.deepEqual(await call(client, item.name, { text: input }), { text: expected })
      if (other) await assert.rejects(call(client, other.name, { text: 'not authorized' }))
    })
  },
)
