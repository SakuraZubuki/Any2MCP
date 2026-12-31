import assert from 'node:assert/strict'
import test from 'node:test'
import { compareNative } from '../dist/live/native-review.js'

function snapshot(...names) {
  return {
    identity: {
      bundle: 'org.example.editor',
      version: '1.4',
      provider: 'lsp',
      sourceDigest: 'a'.repeat(64),
      verified: names,
      witnesses: Object.fromEntries(names.map((name) => [name, { method: name, sample: [1, 2] }])),
    },
    actions: [...names, 'native_read'].map((name) => ({
      name,
      description: 'Read ' + name,
      mutates: false,
      inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 4096 } } },
    })),
  }
}

test('tool, property and verified list order have no bearing on the comparison', () => {
  const before = snapshot('zoom', 'format')
  const after = snapshot('format', 'zoom')
  after.identity.witnesses.zoom = { sample: [1, 2], method: 'zoom' }
  after.actions[0].inputSchema.properties.text = { maxLength: 4096, type: 'string' }
  after.actions.at(-1).description = 'Different native_read summary'
  const original = structuredClone([before, after])
  const report = compareNative(before, after)
  assert.equal(report.sameApplication, true)
  assert.deepEqual(report.unchanged, ['format', 'zoom'])
  assert.equal(report.reviewRequired, false)
  assert.deepEqual([before, after], original)
})

test('package changes require review separately from identical successful trials', () => {
  const before = snapshot('format')
  const after = snapshot('format')
  after.identity.version = '1.5'
  after.identity.sourceDigest = 'b'.repeat(64)
  const result = compareNative(before, after)
  assert.equal(result.versionChanged, true)
  assert.equal(result.sourceChanged, true)
  assert.deepEqual(result.risks, ['version', 'sourceDigest'])
  assert.equal(result.reviewRequired, true)
  assert.deepEqual(result.unchanged, ['format'])
  assert.deepEqual(result.changed, [])
})

test('report changes per contract and trial without disclosing witness or schema values', () => {
  const before = snapshot('removed_z', 'write', 'same', 'removed_a', 'format', 'lookup')
  const after = snapshot('write', 'same', 'lookup', 'new_z', 'format', 'new_a')
  after.actions[0].mutates = true
  after.actions[2].description = 'Read a different result'
  after.actions[2].inputSchema.properties.text.maxLength = 1001
  after.identity.witnesses.format.installation = 'local-evidence'
  const result = compareNative(before, after)
  assert.deepEqual(result.added, ['new_a', 'new_z'])
  assert.deepEqual(result.removed, ['removed_a', 'removed_z'])
  assert.deepEqual(result.unchanged, ['same'])
  assert.deepEqual(result.changed, [
    { name: 'format', reasons: ['witness'] },
    { name: 'lookup', reasons: ['description', 'inputSchema'] },
    { name: 'write', reasons: ['mutates'] },
  ])
  assert.equal(result.reviewRequired, true)
  assert.doesNotMatch(JSON.stringify(result), /local-evidence|1001|different result/)
})

test('legacy aggregate evidence cannot establish an unchanged action across a provider upgrade', () => {
  const before = snapshot('export_pdf')
  const after = snapshot('export_pdf')
  before.identity.bundle = after.identity.bundle = 'org.libreoffice.script'
  before.identity.provider = 'writer'
  after.identity.provider = 'office'
  before.identity.evidence = before.identity.witnesses
  delete before.identity.witnesses
  delete before.identity.sourceDigest
  const report = compareNative(before, after)
  assert.ok(report.sameApplication && report.reviewRequired)
  assert.deepEqual(report.risks, ['sourceDigestMissing'])
  assert.deepEqual(report.unchanged, [])
  assert.deepEqual(report.changed, [
    { name: 'export_pdf', reasons: ['provider', 'witnessMissing'] },
  ])
})

test('both snapshots need a verified trial and a nonempty per-tool witness', () => {
  const before = snapshot('format', 'lookup')
  const after = snapshot('format', 'lookup')
  after.identity.verified = ['lookup']
  for (const missing of [undefined, null, {}, [], 'aggregate']) {
    after.identity.witnesses.lookup = missing
    for (const [a, b] of [
      [before, after],
      [after, before],
    ]) {
      const result = compareNative(a, b)
      assert.deepEqual(result.unchanged, [])
      assert.deepEqual(result.changed, [
        { name: 'format', reasons: ['unverified'] },
        { name: 'lookup', reasons: ['witnessMissing'] },
      ])
    }
  }
})

test('refuse comparisons across applications or without a known bundle', () => {
  for (const bundle of ['org.example.other', '', undefined]) {
    const before = snapshot('format', 'lookup')
    const after = snapshot('format', 'highlight')
    after.identity.bundle = bundle
    if (!bundle) before.identity.bundle = bundle
    const result = compareNative(before, after)
    assert.equal(result.sameApplication, false)
    assert.equal(result.reviewRequired, true)
    assert.deepEqual(result.risks, ['bundle'])
    for (const list of ['added', 'removed', 'unchanged', 'changed'])
      assert.deepEqual(result[list], [])
  }
})

test('duplicate names cannot hide a conflicting action under the same key', () => {
  const after = snapshot('format', 'format')
  after.actions[1].mutates = true
  assert.throws(() => compareNative(snapshot('format'), after), /LIVE_NATIVE_DUPLICATE/)
})
