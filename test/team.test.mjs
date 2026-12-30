import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { learnedLab, demonstration } from '../examples/demo.mjs'
import { call, withClient } from '../dist/client.js'
import { learned, loadTools } from '../dist/capability.js'
import { assignTeam, catalogPin, draftTeam } from '../dist/team/contract.js'
import { runtimeFor, createServer } from '../dist/server.js'
import { receipt } from '../dist/journal.js'

const cli = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args], { timeout: 30000 }))
      .stdout,
  )
const team = resolve('examples/teams/reading-note.json')
const doc = JSON.parse(await readFile(team, 'utf8'))
async function configured(options, run) {
  const client = new Client({ name: 'role-test', version: '1.0.0' })
  try {
    await client.connect(new StdioClientTransport(options))
    return await run(client)
  } finally {
    await client.close()
  }
}

test('role separation, reviewed handoffs and real MCP clients', { timeout: 90000 }, async (t) => {
  const { dir, apps, policy, cleanup } = await learnedLab()
  t.after(cleanup)
  const writeJournal = join(dir, 'journal')
  const opts = { ...policy, team, writeJournal }
  const args = [
    '--tools',
    dir,
    '--allow-origin',
    apps.titles,
    '--allow-origin',
    apps.notebook,
    '--allow-write',
    'save_note',
    '--write-journal',
    writeJournal,
    '--allow-pack',
    'wc',
    '--allow-office',
  ]
  const temp = join(dir, 'plans')
  await mkdir(temp)
  const file = join(temp, 'reading-note.json')
  const tools = await loadTools(dir)
  const names = async (client) => (await client.listTools()).tools.map((t) => t.name)
  const saved = async () => (await apps.read()).map((n) => n.title)
  const input = { topic: '分工', requestId: 'team-request-00001' }
  await t.test(
    'draft derives the minimum handoffs, validates graphs without invocation and refuses overwrite',
    async () => {
      const workflow = join(temp, 'workflow.json')
      await writeFile(workflow, JSON.stringify(doc.workflow))
      const draft = await cli('draft-team', workflow, '--out', file, ...args)
      assert.equal(draft.authorization, 'none')
      assert.deepEqual(Object.values(draft.roles), Object.values(doc.roles))
      const compiled = JSON.parse(await readFile(file, 'utf8'))
      assert.deepEqual(compiled, draftTeam(file, doc.workflow, tools))
      assert.throws(
        () => draftTeam(file, { ...doc.workflow, steps: [doc.workflow.steps[0]] }, tools),
        /2_TO_8/,
      )
      await assert.rejects(cli('draft-team', workflow, '--out', file, ...args), /EEXIST/)
      const review = await cli('team-plan', file, ...args)
      assert.deepEqual(
        review.steps.map((s) => s.role),
        ['read_openapi_1', 'write_form_2'],
      )
      assert.equal(review.steps.at(-1).effect, 'write')
      assert.equal(JSON.stringify(review).includes(apps.notebook), false)
      assert.equal(apps.state.reads, 0)
      assert.deepEqual(await saved(), [demonstration])
    },
  )
  await t.test(
    'rejects missing grants, duplicate ownership, invalid inbound fields, hidden keys and conflicting modes',
    async () => {
      await assert.rejects(runtimeFor(dir, { ...opts, allowWrite: [] }), /TEAM_MISSING_GRANT/)
      await assert.rejects(
        runtimeFor(dir, { ...opts, workflow: ['other'] }),
        /TEAM_REQUIRES_BASE_TOOLS/,
      )
      for (const [change, match] of [
        [(d) => d.roles.researcher.tools.push('save_note'), /DUPLICATE_ASSIGNMENT/],
        [(d) => d.roles.writer.receives.push('input.topic'), /FIELD_SCOPE/],
        [(d) => d.roles.writer.receives.pop(), /FIELD_SCOPE/],
        [(d) => (d.workflow.steps[1].args.title = 'input.topic'), /FIELD_SCOPE/],
        [(d) => d.roles.writer.receives.push('lookup.title'), /TEAM_INVALID/],
        [(d) => (d.roles.writer.allowWrite = true), /TEAM_INVALID/],
      ]) {
        const d = structuredClone(doc)
        change(d)
        await writeFile(file, JSON.stringify(d))
        await assert.rejects(assignTeam(file, tools, opts, new Map()), match)
      }
      await writeFile(file, '{"__proto__": {},' + JSON.stringify(doc).slice(1))
      await assert.rejects(assignTeam(file, tools, opts, new Map()), /TEAM_INVALID/)
      assert.equal(apps.state.reads, 0)
    },
  )
  await t.test(
    'generated direct reader configuration has one tool and no writer, journal or unrelated grants',
    async () => {
      const { mcpServers } = await cli('agent-config', team, '--role', 'researcher', ...args)
      assert.deepEqual(Object.keys(mcpServers), ['any2mcp_researcher'])
      const config = mcpServers.any2mcp_researcher
      for (const value of [
        '--allow-write',
        '--allow-pack',
        '--allow-office',
        '--write-journal',
        '--team',
        apps.notebook,
        'save_note',
      ])
        assert.ok(!config.args.includes(value))
      assert.ok(config.args.includes('--pin'))
      await configured(config, async (c) => {
        assert.deepEqual(await names(c), ['make_title'])
        assert.deepEqual(await call(c, 'make_title', { topic: 'role' }), {
          title: 'Reading · role',
        })
        await assert.rejects(call(c, 'save_note', { title: 'unassigned' }))
      })
      assert.deepEqual(await saved(), [demonstration])
    },
  )
  await t.test(
    'configuration pins the graph, tool revisions and journal directory across restarts',
    async () => {
      const { mcpServers } = await cli('config', '--team', team, ...args)
      const config = mcpServers.any2mcp
      const pin = config.args[config.args.indexOf('--pin') + 1]
      assert.match(pin, /^[a-f0-9]{64}$/)
      const changed = structuredClone(doc)
      changed.workflow.outputs = { delivery: 'save.delivery' }
      await writeFile(file, JSON.stringify(changed))
      await assert.rejects(runtimeFor(dir, { ...opts, team: file, pin }), /REVISION_CHANGED/)
      await assert.rejects(
        runtimeFor(dir, { ...opts, writeJournal: join(dir, 'elsewhere'), pin }),
        /REVISION_CHANGED/,
      )
      const replacement = tools.map((t) =>
        t.name === 'make_title' ? learned({ ...t, path: '/updated' }) : t,
      )
      await assert.rejects(
        assignTeam(team, replacement, { ...opts, pin }, new Map()),
        /REVISION_CHANGED/,
      )
      assert.throws(
        () => createServer(replacement, { ...policy, pin: catalogPin(tools) }),
        /REVISION_CHANGED/,
      )
      assert.throws(
        () => createServer(tools, { ...policy, pin: catalogPin(tools, writeJournal) }),
        /REVISION_CHANGED/,
      )
      const reads = apps.state.reads
      await configured(config, async (c) => {
        assert.deepEqual(await names(c), ['reading_note'])
        await assert.rejects(call(c, 'save_note', { title: 'direct' }), /TEAM_UNKNOWN_TOOL/)
        await assert.rejects(
          call(c, 'reading_note', { ...input, extra: 'unapproved' }),
          /INVALID_INPUT/,
        )
        assert.equal(apps.state.reads, reads)
        apps.state.malformed = true
        await assert.rejects(call(c, 'reading_note', input), /READ_FAILED/)
        apps.state.malformed = false
        assert.deepEqual(await saved(), [demonstration])
        assert.deepEqual(await call(c, 'reading_note', input), {
          confirmed: 'Reading · 分工',
          delivery: 'submitted',
        })
      })
      const repeat = await withClient(dir, { ...opts, pin }, (c) => call(c, 'reading_note', input))
      assert.equal(repeat.delivery, 'prior_confirmation')
      assert.deepEqual(await saved(), [demonstration, 'Reading · 分工'])
    },
  )
  await t.test(
    'lost confirmation remains unknown and a fresh team process will not repeat the write',
    async () => {
      apps.state.html = apps.state.html.replace(
        'output.textContent = saved.title',
        "output.textContent = 'other'",
      )
      const requestId = 'team-request-00002'
      for (let i = 0; i < 2; i++)
        await assert.rejects(
          withClient(dir, opts, (c) => call(c, 'reading_note', { topic: '待核对', requestId })),
          /OUTCOME_UNKNOWN/,
        )
      assert.equal((await receipt(writeJournal, requestId)).status, 'unresolved')
      assert.deepEqual(await saved(), [demonstration, 'Reading · 分工', 'Reading · 待核对'])
    },
  )
})
