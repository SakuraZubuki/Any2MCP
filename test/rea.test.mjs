import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { fromRea } from '../dist/rea/index.js'
import { catalog, authorizedTools } from '../dist/catalog.js'
import { capability, saveTool, fingerprint } from '../dist/capability.js'
import { fromOpenAPI } from '../dist/openapi.js'
import { lab } from '../examples/lab.mjs'
import { call, withClient, transportOptions } from '../dist/client.js'

const evidence = JSON.parse(
  await readFile(new URL('./fixtures/rea-declaration.projected.json', import.meta.url), 'utf8'),
)
const spec = await readFile(new URL('../examples/titles.openapi.json', import.meta.url))
const origin = 'http://127.0.0.1:8241'
const [tool] = fromRea(evidence, spec, origin)

test('REA 7.2.0 evidence projection retains references and drops private context', () => {
  const wrapped = {
    structuredContent: {
      ...evidence,
      caller_input_path: '/private/location',
      raw_result: { message: 'ignored' },
      environment: 'private/location',
    },
  }
  const [result] = fromRea(wrapped, spec, origin)
  assert.equal(result.evidence.fingerprint, tool.evidence.fingerprint)
  assert.equal(result.contract.rea.evidenceId, evidence.evidence_id)
  assert.equal(result.contract.rea.documentDigest, createHash('sha256').update(spec).digest('hex'))
  assert.equal(
    result.contract.rea.operationKey,
    evidence.normalized_result.operations[0].operation_key,
  )
  assert.equal(result.contract.rea.pointer, '/paths/~1title/get')
  assert.doesNotMatch(JSON.stringify(result), /private|ignored|raw_result|caller_input_path/)
  const [base] = fromOpenAPI(JSON.parse(spec), origin)
  assert.notEqual(base.evidence.fingerprint, result.evidence.fingerprint)
  assert.deepEqual(result.contract.inputs, base.contract.inputs)
  const changed = structuredClone(result)
  changed.contract.rea.pointer = '/paths/~1other/get'
  changed.evidence.fingerprint = fingerprint(changed)
  assert.equal(capability.safeParse(changed).success, false)
})
test('REA rejects inconsistent coverage, unsupported authorities and operation disagreement', () => {
  for (const change of [
    (r) => (r.confidence = 'inferred'),
    (r) => (r.authority = 'unknown'),
    (r) => (r.evidence_format = 1),
    (r) => (r.provider.id = 'another-provider'),
    (r) => (r.subject.identity.sha256 = '0'.repeat(64)),
    (_, v) => v.artifact.bytes++,
    (_, v) => v.summary.unknown++,
    (_, v) => (v.source_coverage.status = 'partial'),
    (_, v) => v.summary.operation_slots++,
    (_, v) => v.source_coverage.path_entries_examined++,
    (_, v) => (v.openapi = '3.1.1'),
    (_, v) => v.operations.push(v.operations[0]),
    (_, v) => v.diagnostics.push('ignored?'),
    (_, v) => v.path_item_references.push({}),
    (_, v, o) => (o.method = 'POST'),
    (_, v, o) => (o.path = '/other'),
    (_, v, o) => (o.declared_id = 'other'),
    (_, v, o) => (o.source_pointer = '/paths/~1other/get'),
    (_, v, o) => (o.state = 'unknown'),
  ]) {
    const record = structuredClone(evidence)
    change(record, record.normalized_result, record.normalized_result.operations[0])
    assert.throws(() => fromRea(record, spec, origin), /REA_/, String(change))
  }
  assert.throws(
    () => fromRea(evidence, Buffer.concat([spec, Buffer.from('\n')]), origin),
    /DOCUMENT_MISMATCH/,
  )
  assert.throws(() => fromRea(evidence, spec, 'https://example.com'))
})
test('matching artifact hashes cannot authorize unsupported OpenAPI features', () => {
  const document = JSON.parse(spec)
  document.paths['/title'].get.security = [{}]
  const bytes = Buffer.from(JSON.stringify(document))
  const record = structuredClone(evidence)
  const hash = createHash('sha256').update(bytes).digest('hex')
  record.subject.identity.sha256 = hash
  record.normalized_result.contract_id = 'api_contract_' + hash
  record.normalized_result.artifact = { sha256: hash, bytes: bytes.length }
  assert.throws(() => fromRea(record, bytes, origin), /security/)
})

test('catalog shows only required single-tool flags and enforces them across MCP stdio', async () => {
  const apps = await lab()
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-rea-'))
  try {
    const [first] = fromRea(evidence, spec, apps.titles)
    const doc = JSON.parse(spec)
    doc.paths['/title'].get.operationId = 'other_title'
    const [other] = fromOpenAPI(doc, apps.titles)
    for (const t of [first, other]) await saveTool(dir, t)
    const view = catalog([first, other], 'topic READ make')
    assert.equal(view.total, 2)
    assert.equal(view.matched, 1)
    assert.deepEqual(view.providers, { openapi: 1 })
    assert.equal(catalog([first, other], 'write').matched, 0)
    assert.deepEqual(view.tools[0].args, ['--allow-origin', apps.titles, '--only', 'make_title'])
    const policy = { allowOrigin: [apps.titles], allowWrite: [], only: ['make_title'] }
    const args = transportOptions(dir, policy).args
    for (const token of view.tools[0].args) assert.ok(args.includes(token))
    for (const grant of [{ allowOrigin: [] }, { only: ['missing'] }])
      assert.throws(() => authorizedTools([first, other], { ...policy, ...grant }), /--only/)
    assert.equal(apps.state.reads, 0)
    await withClient(dir, policy, async (client) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ['make_title'],
      )
      assert.equal(
        (await client.callTool({ name: 'other_title', arguments: { topic: '未授权' } })).isError,
        true,
      )
      for (const topic of ['Hello', '世界', 'A&B'])
        assert.deepEqual(await call(client, 'make_title', { topic }), {
          title: 'Reading · ' + topic,
        })
    })
    assert.equal(apps.state.reads, 3)
  } finally {
    apps.close()
    await rm(dir, { recursive: true, force: true })
  }
})
