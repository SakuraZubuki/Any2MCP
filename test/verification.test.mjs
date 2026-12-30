import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { fromLocalTool, saveTool } from '../dist/capability.js'
import { withClient } from '../dist/client.js'
import { fromOpenAPI } from '../dist/openapi.js'
import { discoverPacks } from '../dist/toolpacks/index.js'
import { verifySuite } from '../dist/verification/index.js'
import { demonstration, document, learnedLab } from '../examples/demo.mjs'

const suite = (...cases) => ({ version: 1, cases })
const title = {
  name: 'private_case',
  tool: 'make_title',
  input: { topic: 'private_topic' },
  expected: { title: 'Reading · private_topic' },
}

test(
  'real local application detects same-type drift and request failures without leaking data',
  { timeout: 45000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-title-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const replies = [title.expected, { title: 'private_unexpected_output' }, { title: 42 }]
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(replies.shift()))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.close()
      server.closeAllConnections()
    })
    const origin = 'http://127.0.0.1:' + server.address().port
    for (const tool of fromOpenAPI(document, origin)) await saveTool(dir, tool)
    await withClient(dir, { allowOrigin: [origin], allowWrite: [] }, async (client) => {
      const result = await verifySuite(
        client,
        suite(title, { ...title, name: 'semantic_drift' }, { ...title, name: 'type_drift' }),
      )
      assert.equal(result.ok, false)
      assert.equal(result.status, 'failed')
      assert.deepEqual(result.summary, { total: 3, executed: 3, passed: 1, failed: 2, skipped: 0 })
      assert.deepEqual(result.cases, [
        { index: 1, status: 'passed', fields: [] },
        { index: 2, status: 'mismatch', fields: ['title'] },
        { index: 3, status: 'call-failed', fields: [] },
      ])
      assert.doesNotMatch(
        JSON.stringify(result),
        /private_|Reading|make_title|semantic_drift|type_drift/,
      )
      assert.equal(replies.length, 0)
    })
  },
)

test(
  'entire suite preflight blocks direct writes and composed writes even when granted',
  { timeout: 45000 },
  async (t) => {
    const { apps, dir, policy, cleanup } = await learnedLab()
    t.after(cleanup)
    await withClient(dir, policy, async (client) => {
      const write = {
        name: 'write',
        tool: 'save_note',
        input: { title: 'hidden' },
        expected: { confirmed: 'hidden' },
      }
      const errors = [
        [write, 'not-read-only'],
        [{ ...title, name: 'long', input: { topic: 'x'.repeat(65) } }, 'invalid-input'],
        [{ ...title, name: 'extra', input: { topic: 'a', unexpected: 'hidden' } }, 'invalid-input'],
        [{ ...title, name: 'wrong', expected: { title: 4 } }, 'invalid-expected'],
        [{ ...title, name: 'renamed', expected: { private_unknown: 'x' } }, 'invalid-expected'],
        [{ ...title, name: 'gone', tool: 'private_gone' }, 'unavailable'],
      ]
      const result = await verifySuite(client, suite(title, ...errors.map(([item]) => item)))
      assert.equal(result.status, 'preflight-failed')
      assert.deepEqual(
        result.cases.map((c) => c.status),
        ['skipped', ...errors.map(([, code]) => code)],
      )
      assert.equal(result.summary.executed, 0)
      assert.doesNotMatch(JSON.stringify(result), /private_|hidden/)
      for (const invalid of [
        suite(),
        suite(title, title),
        suite({ ...title, expected: {} }),
        suite({ ...title, input: { ...title.input, ['__proto__']: 'hidden' } }),
        suite({ ...title, allowWrite: true }),
        { version: 2, cases: [title] },
      ]) {
        assert.equal((await verifySuite(client, invalid)).status, 'invalid-suite')
      }
    })
    await withClient(
      dir,
      { ...policy, workflow: ['examples/workflows/note.json'] },
      async (client) => {
        const write = { ...title, tool: 'note', expected: { confirmed: 'Reading · private_topic' } }
        const report = await verifySuite(client, suite(write))
        assert.equal(report.cases[0].status, 'not-read-only')
        assert.equal(report.summary.executed, 0)
      },
    )
    assert.equal(apps.state.reads, 0)
    assert.deepEqual(
      (await apps.read()).map((note) => note.title),
      [demonstration],
    )
  },
)

test('SDK blocks ambiguous annotations and schemas, redacts exceptions and stops on revocation', async (t) => {
  const client = new Client({ name: 'verify', version: '1' })
  const server = new McpServer({ name: 'fixture', version: '1' })
  const events = []
  const read = { readOnlyHint: true, destructiveHint: false }
  const register = (
    name,
    annotations,
    execute,
    outputSchema = z.strictObject({ title: z.string() }),
  ) =>
    server.registerTool(
      name,
      {
        inputSchema: z.strictObject({ topic: z.string() }),
        outputSchema,
        annotations,
      },
      async () => {
        events.push(name)
        return { content: [], structuredContent: execute() }
      },
    )
  const later = register('later', read, () => title.expected)
  register('revoke', read, () => {
    later.disable()
    return title.expected
  })
  register('private_throw', read, () => {
    throw new Error('private_error')
  })
  register('unspecified', undefined, () => title.expected)
  register('conflict', { readOnlyHint: true, destructiveHint: true }, () => title.expected)
  register('nested', read, () => ({}), z.strictObject({ title: z.array(z.string()) }))
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  t.after(async () => {
    await client.close()
    await server.close()
  })
  const check = (...tools) =>
    verifySuite(client, suite(...tools.map((tool) => ({ ...title, tool, name: tool }))))
  const invalid = await check('later', 'unspecified', 'conflict', 'nested')
  assert.deepEqual(
    invalid.cases.map((c) => c.status),
    ['skipped', 'not-read-only', 'not-read-only', 'unsupported-schema'],
  )
  assert.deepEqual(events, [])
  const failed = await check('private_throw')
  assert.equal(failed.cases[0].status, 'call-failed')
  assert.doesNotMatch(JSON.stringify(failed), /private_/)
  const change = await check('revoke', 'later', 'private_throw')
  assert.equal(change.status, 'catalog-changed')
  assert.deepEqual(
    change.cases.map((c) => c.status),
    ['passed', 'catalog-changed', 'skipped'],
  )
  assert.deepEqual(events, ['private_throw', 'revoke'])
  await client.close()
  assert.equal((await check('revoke')).status, 'catalog-unavailable')
})

test(
  'CLI runs sample suites against real sort, wc, and a workflow-only MCP catalog',
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-verify-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const dir = join(root, 'tools')
    await mkdir(dir)
    const names = ['sort_unique', 'wc_lines', 'wc_bytes']
    const packs = (await discoverPacks()).tools
      .map(fromLocalTool)
      .filter((p) => names.includes(p.name))
    if (packs.length !== names.length) return t.skip('Missing sort or wc')
    for (const pack of packs) await saveTool(dir, pack)
    const cli = (file, ...options) =>
      promisify(execFile)(
        process.execPath,
        [
          'dist/cli.js',
          'verify',
          file,
          '--tools',
          dir,
          '--allow-pack',
          'sort',
          '--allow-pack',
          'wc',
          ...options,
        ],
        { timeout: 15000 },
      )
    const local = 'examples/verification/local-tools.json'
    const workflowSuite = 'examples/verification/line-review.json'
    const raw = JSON.parse((await cli(local)).stdout)
    assert.equal(raw.ok, true)
    assert.equal(raw.summary.passed, 3)
    const workflow = JSON.parse(
      (await cli(workflowSuite, '--workflow', 'examples/workflows/line-review.json')).stdout,
    )
    assert.equal(workflow.ok, true)
    assert.equal(workflow.summary.passed, 1)
    await assert.rejects(cli(local, '--only', 'wc_lines'), (err) => {
      const report = JSON.parse(err.stdout)
      assert.equal(err.code, 1)
      assert.equal(report.status, 'preflight-failed')
      assert.equal(report.summary.executed, 0)
      return true
    })
    const fixture = join(root, 'fixture.json')
    const regression = suite({
      name: 'private_name',
      tool: 'sort_unique',
      input: { text: 'private_input' },
      expected: { text: 'private_expected' },
    })
    await writeFile(fixture, JSON.stringify(regression))
    await assert.rejects(cli(fixture), (err) => {
      assert.equal(err.code, 1)
      assert.deepEqual(JSON.parse(err.stdout).cases, [
        { index: 1, status: 'mismatch', fields: ['text'] },
      ])
      assert.doesNotMatch(err.stdout + err.stderr, /private_|sort_unique/)
      return true
    })
    await writeFile(fixture, '{"private_key":private_value}')
    await assert.rejects(cli(fixture), (err) => {
      assert.equal(err.code, 1)
      assert.match(err.stderr, /INVALID_SUITE_FILE/)
      assert.doesNotMatch(err.stdout + err.stderr, /private_/)
      return true
    })
  },
)
