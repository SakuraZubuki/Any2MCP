import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { learned, loadTools } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'
import { receipt } from '../dist/journal.js'
import { runtimeFor } from '../dist/server.js'
import { assignTeam } from '../dist/team/contract.js'
import { sessionTeam } from '../examples/team-readback.mjs'

const invoke = (c, args) => call(c, 'verified_session', args)
const fresh = () => ({
  topic: 'private_' + randomUUID(),
  speaker: 'private_speaker',
  track: 'systems',
  requestId: randomUUID(),
})
const verified = { status: 'verified', confirmation: 'received' }
const existing = { status: 'already_present', confirmation: 'not_called' }
const unchanged = (row) => row

test(
  'separate editor, writer and checker MCP processes with pinned handoffs',
  { timeout: 120000 },
  async (t) => {
    const { root, dir, state, app, editorial, policy, cleanup } = await sessionTeam()
    t.after(cleanup)
    const original = app.state.posts
    const tools = await loadTools(dir)
    const file = join(root, 'verified-session.json')
    const spec = JSON.parse(await readFile(policy.team, 'utf8'))
    const flags = [
      '--tools',
      dir,
      ...policy.allowOrigin.flatMap((s) => ['--allow-origin', s]),
      '--allow-write',
      'schedule',
      '--write-journal',
      policy.writeJournal,
      '--allow-pack',
      'wc',
    ]
    const cli = async (...args) =>
      JSON.parse(
        (
          await promisify(execFile)(process.execPath, ['dist/cli.js', ...args, ...flags], {
            timeout: 25000,
          })
        ).stdout,
      )
    await t.test(
      'a separately approved observer is wired and preflighted during automatic assignment',
      async () => {
        const graph = join(root, 'workflow.json')
        const draft = join(root, 'checked-draft.json')
        const invalid = join(root, 'invalid-check.json')
        await writeFile(graph, JSON.stringify(spec.workflow))
        const generate = (check) => cli('draft-team', graph, '--out', draft, '--readback', check)
        await writeFile(invalid, JSON.stringify({ version: 1, action: 'other', ...spec.readback }))
        await assert.rejects(generate(invalid), /TEAM_READBACK_WIRING/)
        await writeFile(
          invalid,
          JSON.stringify({
            version: 1,
            action: 'schedule',
            ...spec.readback,
            presence: { ...spec.readback.presence, field: 'unknown' },
          }),
        )
        await assert.rejects(generate(invalid), /READBACK_INVALID_CONTRACT/)
        await assert.rejects(readFile(draft), /ENOENT/)
        const generated = await generate('examples/readback/ensure-session.json')
        assert.equal(generated.authorization, 'none')
        assert.deepEqual(generated.roles.checker, {
          tools: ['find_session'],
          receives: ['lookup.title'],
        })
        const approved = await cli('team-plan', draft)
        assert.equal(generated.revision, approved.revision)
        assert.deepEqual(generated.outputs, {
          status: 'save.status',
          confirmation: 'save.confirmation',
        })
        assert.equal(app.state.posts, original)
        assert.equal(state.reads, 0)
      },
    )
    const review = await cli('team-plan', policy.team)
    const pin = review.revision
    const launch = (run) => withClient(dir, { ...policy, pin }, run)
    const run = (args) => launch((client) => invoke(client, args))
    await t.test(
      'review resolves actual argument sources without sending private fields to the observer',
      async () => {
        assert.deepEqual(review.readback.lookup, { session: 'lookup.title' })
        assert.deepEqual(review.readback.match, {
          title: 'lookup.title',
          presenter: 'input.speaker',
          track: 'input.track',
        })
        assert.equal(review.readback.role, 'checker')
        assert.deepEqual(review.outputs, {
          status: 'save.status',
          confirmation: 'save.confirmation',
        })
        assert.deepEqual(
          review.roles.map(({ role, tools }) => [role, tools]),
          [
            ['editor', ['make_title']],
            ['writer', ['schedule']],
            ['checker', ['find_session']],
          ],
        )
        assert.doesNotMatch(JSON.stringify(review), /127\.0\.0\.1|private_/)
        assert.equal(state.reads, 0)
        assert.equal(editorial.state.reads, 0)
        assert.equal(app.state.posts, original)
      },
    )

    await t.test(
      'separation, grant narrowing and handoffs are enforced before any calls',
      async () => {
        await assert.rejects(
          runtimeFor(dir, { ...policy, writeJournal: undefined }),
          /REQUIRES_JOURNAL/,
        )
        await assert.rejects(runtimeFor(dir, { ...policy, allowWrite: [] }), /MISSING_GRANT/)
        await assert.rejects(
          runtimeFor(dir, { ...policy, allowOrigin: [app.url, editorial.titles] }),
          /MISSING_GRANT/,
        )
        for (const [change, expected] of [
          [(d) => d.roles.checker.receives.push('input.speaker'), /FIELD_SCOPE/],
          [(d) => d.roles.checker.receives.pop(), /FIELD_SCOPE/],
          [(d) => (d.roles.checker.receives = ['input.topic']), /FIELD_SCOPE/],
          [(d) => (d.readback.lookup.session = 'owner'), /FIELD_SCOPE/],
          [(d) => (d.readback.lookup.session = 'requestId'), /TEAM_INVALID/],
          [(d) => (d.readback.match.presenter = 'requestId'), /TEAM_INVALID/],
          [(d) => (d.workflow.steps[0].args.topic = 'input.requestId'), /WIRING/],
          [(d) => (d.workflow.steps[1].args.requestId = 'input.topic'), /WIRING/],
          [(d) => delete d.workflow.outputs.delivery, /WIRING/],
          [(d) => (d.workflow.outputs.private = 'lookup.title'), /WIRING/],
          [(d) => (d.readback.observer = 'schedule'), /SEPARATION/],
          [(d) => (d.readback.observer = 'make_title'), /SEPARATION/],
          [(d) => delete d.roles.checker, /UNASSIGNED_TOOL/],
          [
            (d) => {
              d.roles.editor.tools.push('find_session')
              delete d.roles.checker
            },
            /SEPARATION/,
          ],
        ]) {
          const doc = structuredClone(spec)
          change(doc)
          await writeFile(file, JSON.stringify(doc))
          await assert.rejects(assignTeam(file, tools, policy, new Map()), expected)
        }
        const invalid = structuredClone(spec)
        invalid.readback.match.missing = invalid.readback.match.presenter
        delete invalid.readback.match.presenter
        await writeFile(file, JSON.stringify(invalid))
        await assert.rejects(
          runtimeFor(dir, { ...policy, team: file }),
          /READBACK_INVALID_CONTRACT/,
        )
        assert.equal(state.reads, 0)
        assert.equal(editorial.state.reads, 0)
        assert.equal(app.state.posts, original)
      },
    )

    await t.test('tool, graph, marker, observer and journal revisions are pinned', async () => {
      const config = (await cli('config', '--team', policy.team)).mcpServers.any2mcp
      assert.equal(config.args[config.args.indexOf('--pin') + 1], pin)
      for (const change of [
        (d) => (d.readback.presence.absent = 'another'),
        (d) => delete d.readback.match.presenter,
        (d) => (d.workflow.inputs.topic.maxLength = 60),
      ]) {
        const doc = structuredClone(spec)
        change(doc)
        await writeFile(file, JSON.stringify(doc))
        await assert.rejects(
          assignTeam(file, tools, { ...policy, pin }, new Map()),
          /REVISION_CHANGED/,
        )
      }
      const changed = tools.map((tool) =>
        tool.name === 'find_session' ? learned({ ...tool, path: '/revised' }) : tool,
      )
      await assert.rejects(
        assignTeam(policy.team, changed, { ...policy, pin }, new Map()),
        /REVISION_CHANGED/,
      )
      await assert.rejects(
        runtimeFor(dir, { ...policy, pin, writeJournal: root }),
        /REVISION_CHANGED/,
      )
    })

    await t.test(
      'checker can query only its service and writer has no standalone export',
      async () => {
        const config = (await cli('agent-config', policy.team, '--role', 'checker')).mcpServers
          .any2mcp_checker
        for (const arg of [
          '--write-journal',
          '--allow-write',
          '--allow-pack',
          '--team',
          'schedule',
          'make_title',
          app.url,
          editorial.titles,
        ])
          assert.equal(config.args.includes(arg), false)
        assert.ok(config.args.includes('--pin'))
        const client = new Client({ name: 'agent-test', version: '1' })
        try {
          await client.connect(new StdioClientTransport(config))
          assert.deepEqual(
            (await client.listTools()).tools.map((t) => t.name),
            ['find_session'],
          )
          await assert.rejects(call(client, 'schedule', {}))
          assert.equal(
            (await call(client, 'find_session', { session: 'nonexistent' })).state,
            'missing',
          )
        } finally {
          await client.close()
        }
        await assert.rejects(
          cli('agent-config', policy.team, '--role', 'writer'),
          /TEAM_GUARDED_WRITER/,
        )
        assert.equal(app.state.posts, original)
      },
    )

    await t.test(
      'read failures and uncertain presence stop before submission, without a journal reservation',
      async () => {
        await launch(async (c) => {
          const [tool] = (await c.listTools()).tools
          assert.equal(tool.name, 'verified_session')
          assert.deepEqual(tool.outputSchema.required, ['status', 'confirmation'])
          assert.equal(tool.annotations.readOnlyHint, false)
          for (const hidden of ['find_session', 'make_title', 'schedule'])
            await assert.rejects(call(c, hidden, {}), /TEAM_UNKNOWN_TOOL/)
          const args = fresh()
          const count = state.reads
          editorial.state.malformed = true
          await assert.rejects(invoke(c, args), /READ_FAILED/)
          editorial.state.malformed = false
          assert.equal(state.reads, count)
          for (const fault of [
            () => {
              throw new Error('private_failure')
            },
            (row) => ({ ...row, state: 'unknown' }),
            (row) => ({ ...row, title: 'wrong_target' }),
          ]) {
            state.intercept = fault
            await assert.rejects(invoke(c, args), { message: 'READBACK_UNAVAILABLE' })
          }
          state.intercept = unchanged
          assert.equal((await receipt(policy.writeJournal, args.requestId)).status, 'absent')
          assert.equal(app.state.posts, original)
        })
      },
    )

    await t.test(
      'fresh processes, local conflict comparison and a stale observer cannot repeat a confirmed write',
      async () => {
        const args = fresh()
        const before = app.state.posts
        assert.deepEqual(await run(args), verified)
        assert.deepEqual(await run(args), existing)
        assert.deepEqual((await app.read()).at(-1), {
          title: 'Reading · ' + args.topic,
          owner: args.speaker,
          track: args.track,
        })
        await assert.rejects(run({ ...args, speaker: 'different', requestId: randomUUID() }), {
          message: 'READBACK_CONFLICT',
        })
        state.intercept = (row) => ({ ...row, state: 'missing', presenter: '', track: '' })
        await assert.rejects(run(args), /READBACK_UNCERTAIN: confirmation=prior_confirmation/)
        state.intercept = unchanged
        assert.equal(app.state.posts, before + 1)
      },
    )

    await t.test(
      'lost web confirmation can be independently observed without rewriting a journal slot',
      async () => {
        const args = fresh()
        const before = app.state.posts
        const html = app.state.html
        app.state.html = html.replace(
          "document.createElement('strong')",
          "document.createElement('span')",
        )
        try {
          assert.deepEqual(await run(args), {
            status: 'observed_without_confirmation',
            confirmation: 'unknown',
          })
        } finally {
          app.state.html = html
        }
        assert.equal((await receipt(policy.writeJournal, args.requestId)).status, 'unresolved')
        assert.deepEqual(await run(args), existing)
        assert.equal(app.state.posts, before + 1)
      },
    )

    await t.test(
      'a bad business result or failed post-read stays uncertain despite a valid confirmation',
      async () => {
        const before = app.state.posts
        await launch(async (c) => {
          for (const fault of [
            (row) => ({ ...row, presenter: 'wrong' }),
            () => {
              throw new Error('private_error')
            },
          ]) {
            const args = fresh()
            state.intercept = (row) => (row.state === 'found' ? fault(row) : row)
            await assert.rejects(invoke(c, args), /READBACK_UNCERTAIN: confirmation=received/)
            state.intercept = unchanged
            assert.deepEqual(await invoke(c, args), existing)
          }
        })
        assert.equal(app.state.posts, before + 2)
      },
    )
  },
)
