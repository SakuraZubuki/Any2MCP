import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { call } from '../dist/client.js'

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const kit = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, [cli, 'app-kit', ...args])).stdout)
const load = async (path) => JSON.parse(await readFile(path, 'utf8'))
const digest = /^[a-f0-9]{64}$/

async function withServer(file, role, run) {
  const cfg = (await load(file)).mcpServers[role]
  const client = new Client({ name: 'app-kit-test', version: '1' })
  try {
    await client.connect(new StdioClientTransport({ ...cfg, cwd: tmpdir() }))
    return await run(client, (await client.listTools()).tools)
  } finally {
    await client.close()
  }
}

test('App Kit publishes four pinned tools and requires an exact local approval for each request', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-kit-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'demo')
  await kit('init', '--demo', '--out', dir)
  const lesson = await load(join(dir, 'lesson.json'))
  const adapter = join(dir, 'adapter.mjs')
  const records = async () => (await readdir(dir)).filter((f) => f.startsWith('demo-')).sort()
  const cases = [
    ['like_track', { trackId: 'song47' }, { song_id: 'song47' }],
    [
      'add_to_playlist',
      { trackId: 'song47', playlistId: 'weekend' },
      { song_id: 'song47', playlist_id: 'weekend' },
    ],
    ['start_meeting', { topic: '立项讨论' }, { subject: '立项讨论' }],
    [
      'schedule_meeting',
      { topic: '设计交接', startAt: '2037-06-15T12:30:00Z', minutes: '25' },
      { subject: '设计交接', start_time: '2037-06-15T12:30:00Z', duration: '25' },
    ],
  ].map(([name, params, fields]) => ({
    name,
    input: { ...params, requestId: randomUUID() },
    fields,
  }))
  const [liked, member, , scheduled] = cases
  const another = (c) => ({ ...c, input: { ...c.input, requestId: randomUUID() } })
  const names = cases.map((c) => c.name).sort()
  let preview
  const published = await withServer(join(dir, 'author.json'), 'author', async (author, tools) => {
    assert.deepEqual(tools.map((t) => t.name).sort(), ['a2m_catalog', 'a2m_plan', 'a2m_publish'])
    assert.deepEqual(
      (await call(author, 'a2m_catalog', {})).catalog,
      await load(join(dir, 'catalog.json')),
    )
    await assert.rejects(call(author, liked.name, liked.input), /APP_KIT_TOOL/)
    for (const name of ['a2m_plan', 'a2m_publish'])
      await assert.rejects(call(author, name, { ...lesson, code: 'unexpected' }), /APP_KIT_INPUT/)
    const bad = structuredClone(lesson)
    bad.tools.find((t) => t.name === 'like_track').inputs.at(-1).trackId = 'different'
    await assert.rejects(call(author, 'a2m_publish', bad), /APP_KIT_HOLDOUT/)
    const plan = await call(author, 'a2m_plan', lesson)
    preview = plan.inputSchemas
    assert.deepEqual(plan.plans.map((p) => p.name).sort(), names)
    assert.ok(plan.plans.every((p) => p.evidence.training === 2 && p.evidence.holdout === 1))
    const result = await call(author, 'a2m_publish', lesson)
    assert.match(result.pin, digest)
    assert.equal(result.pin, plan.pin)
    assert.ok(isAbsolute(result.config))
    assert.equal(basename(result.config), 'mcp.json')
    return result
  })
  assert.deepEqual(await records(), [])
  async function approve(app, { name, input, fields }, inspect = false) {
    const pending = await call(app, name, input)
    assert.equal(pending.status, 'approval_required')
    assert.match(pending.request, digest)
    const args = ['review', dir, pending.request]
    if (inspect) {
      assert.equal((await kit(...args)).approved, false)
      assert.deepEqual(await call(app, name, input), pending)
    }
    const grant = await kit(...args, '--confirm-write')
    assert.equal(grant.approved, true)
    assert.equal(grant.pin, published.pin)
    assert.equal(grant.tool, name)
    assert.deepEqual(grant.input, input)
    assert.deepEqual(grant.args, fields)
    return pending.request
  }
  await withServer(published.config, 'app', async (app, tools) => {
    assert.deepEqual(tools.map((t) => t.name).sort(), names)
    for (const { name, input } of cases) {
      const { inputSchema } = tools.find((t) => t.name === name)
      assert.deepEqual(inputSchema, preview[name])
      assert.match(inputSchema.properties.requestId.description, /16-96/)
      assert.deepEqual([...inputSchema.required].sort(), Object.keys(input).sort())
      assert.ok(Object.values(inputSchema.properties).every((p) => p.type === 'string'))
    }
    await assert.rejects(call(app, 'a2m_publish', lesson), /APP_KIT_TOOL/)
    const errors = await app.callTool({
      name: liked.name,
      arguments: { ...liked.input, requestId: 'short', unexpectedData: 'neverEcho' },
    })
    assert.equal(errors.isError, true)
    assert.deepEqual(errors.structuredContent, {
      code: 'APP_KIT_INPUT',
      invalidFields: ['requestId'],
      unexpectedFields: true,
    })
    assert.doesNotMatch(JSON.stringify(errors), /neverEcho|unexpectedData/)
    const { requestId, ...params } = scheduled.input
    for (const change of [
      {},
      { requestId: 'short' },
      { requestId, code: 'unexpected' },
      { requestId, minutes: 25 },
      { requestId, minutes: '0' },
      { requestId, startAt: '2037-06-15T12:30:00' },
    ])
      await assert.rejects(call(app, scheduled.name, { ...params, ...change }), /APP_KIT_INPUT/)
    for (const c of cases) {
      const before = await records()
      const request = await approve(app, c, c === liked)
      if (c === liked) {
        const other = await call(app, c.name, { ...c.input, trackId: 'song48' })
        assert.equal(other.status, 'approval_required')
        assert.notEqual(other.request, request)
      }
      assert.deepEqual(await records(), before)
      const result = await call(app, c.name, c.input)
      assert.equal(result.status, 'verified')
      assert.equal(result.request, request)
      c.id = result.id
      assert.deepEqual(await load(join(dir, 'demo-' + c.id + '.json')), {
        id: c.id,
        fields: c.fields,
      })
    }
    assert.equal((await records()).length, 4)
  })
  await withServer(published.config, 'app', async (app) => {
    for (const { name, input, id } of cases) {
      const prior = await call(app, name, input)
      assert.equal(prior.status, 'prior_confirmation')
      assert.equal(prior.id, id)
    }
    await assert.rejects(
      call(app, member.name, { ...member.input, playlistId: 'different' }),
      /APP_KIT_REQUEST_CONFLICT/,
    )
    const duplicate = another(member)
    await approve(app, duplicate)
    const present = await call(app, duplicate.name, duplicate.input)
    assert.equal(present.status, 'already_present')
    assert.equal(present.id, member.id)
    // A conflicting read must not be accepted as membership. Correcting the
    // record later must not silently retry the unresolved write.
    const unresolved = another(liked)
    await approve(app, unresolved)
    const file = join(dir, 'demo-' + liked.id + '.json')
    const original = await readFile(file)
    const wrong = { id: liked.id, fields: { song_id: 'song48' } }
    await writeFile(file, JSON.stringify(wrong))
    const retry = () => call(app, unresolved.name, unresolved.input)
    await assert.rejects(retry(), /APP_KIT_OUTCOME_UNKNOWN/)
    assert.deepEqual(await load(file), wrong)
    await writeFile(file, original)
    await assert.rejects(retry(), /APP_KIT_OUTCOME_UNKNOWN/)

    const fresh = another(scheduled)
    await approve(app, fresh)
    const source = await readFile(adapter, 'utf8')
    await writeFile(adapter, source + '\n// changed after approval\n')
    await assert.rejects(call(app, fresh.name, fresh.input), /APP_KIT_CHANGED/)
    assert.equal((await records()).length, 4)
  })
})
