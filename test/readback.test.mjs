import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { call, withClient } from '../dist/client.js'
import { receipt } from '../dist/journal.js'
import { runtimeFor } from '../dist/server.js'
import { sessionLab } from '../examples/readback/demo.mjs'

const input = () => ({
  title: 'private_title_' + randomUUID(),
  owner: 'private_owner',
  track: 'systems',
  requestId: randomUUID(),
})
const existing = { status: 'already_present', confirmation: 'not_called' }
const verified = { status: 'verified', confirmation: 'received' }
const invoke = (c, args) => call(c, 'ensure_session', args)
const unchanged = (row) => row

test(
  'real browser writer plus independent HTTP observer and durable journal',
  { timeout: 90000 },
  async (t) => {
    const { root, dir, app, policy, state, cleanup } = await sessionLab()
    t.after(cleanup)
    const config = JSON.parse(await readFile(policy.readback[0], 'utf8'))
    const original = app.state.posts
    const run = (args) => withClient(dir, policy, (c) => invoke(c, args))

    await t.test('no grants, incorrect roles and unsafe mappings fail before calls', async () => {
      const invalid = (p, code = /READBACK_INVALID_CONTRACT/) =>
        assert.rejects(runtimeFor(dir, p), code)
      await invalid({ ...policy, allowWrite: [] })
      await invalid({ ...policy, allowOrigin: [app.url] })
      await invalid({ ...policy, workflow: ['examples/workflows/note.json'] }, /either/)
      await invalid({ ...policy, readback: [...policy.readback, ...policy.readback] })
      const file = join(root, 'invalid.json')
      for (const override of [
        { action: 'find_session' },
        { observer: 'schedule' },
        { match: { presenter: 'owner' } },
        { match: { title: 'title', session: 'title' } },
        { lookup: { session: 'requestId' } },
        { lookup: { missing: 'title' } },
        { presence: { field: 'state', present: 'found', absent: 'found' } },
        { presence: { field: 'title', present: 'found', absent: 'missing' } },
      ]) {
        await writeFile(file, JSON.stringify({ ...config, ...override }))
        await invalid({ ...policy, readback: [file] })
      }
      assert.equal(app.state.posts, original)
      assert.equal(state.reads, 0)
    })

    await t.test(
      'CLI and SDK expose only the wrapper, require requestId and preserve same-title conflicts',
      async () => {
        const args = input()
        await withClient(dir, policy, async (c) => {
          const tools = (await c.listTools()).tools
          assert.deepEqual(
            tools.map((x) => x.name),
            ['ensure_session'],
          )
          assert.equal(tools[0].annotations.readOnlyHint, false)
          assert.ok(tools[0].inputSchema.required.includes('requestId'))
          await assert.rejects(call(c, 'schedule', args), /READBACK_UNKNOWN_TOOL/)
          await assert.rejects(
            call(c, 'find_session', { session: args.title }),
            /READBACK_UNKNOWN_TOOL/,
          )
          await assert.rejects(invoke(c, { ...args, requestId: 'short' }), /READBACK_INVALID_INPUT/)
          await assert.rejects(
            invoke(c, { ...args, requestId: ' ' + randomUUID() }),
            /READBACK_INVALID_INPUT/,
          )
          await assert.rejects(invoke(c, { ...args, title: '  ' }), /READBACK_INVALID_INPUT/)
          assert.equal(state.reads, 0)
          assert.deepEqual(await invoke(c, args), verified)
          assert.equal(state.reads, 2)
          await assert.rejects(
            invoke(c, { ...args, owner: 'other', requestId: randomUUID() }),
            /READBACK_CONFLICT/,
          )
        })
        const cli = await promisify(execFile)(process.execPath, [
          'dist/cli.js',
          'call',
          'ensure_session',
          JSON.stringify(args),
          '--tools',
          dir,
          ...policy.allowOrigin.flatMap((origin) => ['--allow-origin', origin]),
          '--allow-write',
          'schedule',
          '--write-journal',
          policy.writeJournal,
          '--readback',
          policy.readback[0],
        ])
        assert.deepEqual(JSON.parse(cli.stdout), existing)
        assert.doesNotMatch(cli.stdout + cli.stderr, /private_/)
        assert.equal(app.state.posts, original + 1)
        assert.equal((await receipt(policy.writeJournal, args.requestId)).status, 'confirmed')
      },
    )

    await t.test(
      'unknown markers, contradictory absence, wrong identities and read errors never start a write',
      async () => {
        const before = app.state.posts
        const args = input()
        await withClient(dir, policy, async (c) => {
          for (const fault of [
            (row) => ({ ...row, state: 'unknown' }),
            (row) => ({ ...row, title: 'another' }),
            (row) => ({ ...row, presenter: 'inconsistent' }),
            (row) => ({ ...row, state: false }),
            () => {
              throw new Error('private_error')
            },
          ]) {
            state.intercept = fault
            await assert.rejects(invoke(c, args), { message: 'READBACK_UNAVAILABLE' })
          }
        })
        state.intercept = unchanged
        assert.equal((await receipt(policy.writeJournal, args.requestId)).status, 'absent')
        assert.equal(app.state.posts, before)
      },
    )

    await t.test(
      'loss of the web acknowledgement still checks the record without changing the journal',
      async () => {
        const args = input()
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
      'a valid receipt does not rescue mismatched readback, and retry with stale data cannot resubmit',
      async () => {
        const args = input()
        const before = app.state.posts
        state.intercept = (row) =>
          row.state === 'found' ? { ...row, presenter: 'private_wrong' } : row
        await assert.rejects(run(args), /READBACK_UNCERTAIN: confirmation=received/)
        state.intercept = (row) => ({ ...row, state: 'missing', presenter: '', track: '' })
        await assert.rejects(run(args), /READBACK_UNCERTAIN: confirmation=prior_confirmation/)
        state.intercept = unchanged
        assert.deepEqual(await run(args), existing)
        assert.equal(app.state.posts, before + 1)
      },
    )

    await t.test(
      'observation failure after submission is uncertain, never an automatic second attempt',
      async () => {
        const args = input()
        const before = app.state.posts
        state.intercept = (row) => {
          if (row.state === 'found') throw new Error('private_error')
          return row
        }
        await assert.rejects(run(args), /READBACK_UNCERTAIN: confirmation=received/)
        state.intercept = unchanged
        assert.deepEqual(await run(args), existing)
        assert.equal(app.state.posts, before + 1)
      },
    )

    await t.test(
      'one in-process writer covers both lookups, even without the optional journal',
      async () => {
        const args = input()
        delete args.requestId
        const before = app.state.posts
        const copy = join(root, 'another-session.json')
        await writeFile(copy, JSON.stringify(config))
        const p = { ...policy, writeJournal: undefined, readback: [...policy.readback, copy] }
        await withClient(dir, p, async (c) => {
          assert.deepEqual(
            (await c.listTools()).tools.map((t) => t.name),
            ['ensure_session', 'another_session'],
          )
          let resume, entered
          const waiting = new Promise((resolve) => {
            entered = resolve
          })
          const gate = new Promise((resolve) => {
            resume = resolve
          })
          state.intercept = async (row) => {
            entered()
            await gate
            return row
          }
          const initial = invoke(c, args)
          await Promise.race([waiting, initial])
          try {
            await assert.rejects(call(c, 'another_session', args), /READBACK_BUSY/)
          } finally {
            state.intercept = unchanged
            resume()
          }
          assert.deepEqual(await initial, verified)
          assert.deepEqual(await call(c, 'another_session', args), existing)
        })
        assert.equal(app.state.posts, before + 1)
      },
    )

    await t.test('inline write workflow passes the journal ID only to the final step', async () => {
      const action = {
        version: 1,
        inputs: {
          title: { type: 'string' },
          owner: { type: 'string' },
          track: { type: 'string' },
          requestId: { type: 'string', minLength: 16, maxLength: 128 },
        },
        steps: [
          {
            id: 'save',
            tool: 'schedule',
            write: true,
            args: {
              title: 'input.title',
              owner: 'input.owner',
              track: 'input.track',
              requestId: 'input.requestId',
            },
          },
        ],
        outputs: { confirmed: 'save.confirmed', delivery: 'save.delivery' },
      }
      const file = join(root, 'guarded-graph.json')
      const p = { ...policy, readback: [file] }
      const args = input()
      await writeFile(file, JSON.stringify({ ...config, action }))
      const before = app.state.posts
      await withClient(dir, p, async (c) => {
        assert.deepEqual(await call(c, 'guarded_graph', args), verified)
        assert.deepEqual(await call(c, 'guarded_graph', args), existing)
      })
      assert.equal(app.state.posts, before + 1)
      delete action.outputs.delivery
      await writeFile(file, JSON.stringify({ ...config, action }))
      await assert.rejects(runtimeFor(dir, p), /READBACK_INVALID_CONTRACT/)
    })
  },
)
