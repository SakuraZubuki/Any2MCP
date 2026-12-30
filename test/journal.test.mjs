import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { learnedLab, demonstration } from '../examples/demo.mjs'
import { call, withClient } from '../dist/client.js'
import { learned } from '../dist/capability.js'
import { journalWrite, receipt } from '../dist/journal.js'
import { ExecutionFailure } from '../dist/browser.js'
import { suggestWorkflow } from '../dist/workflows/suggest.js'
import { createServer } from '../dist/server.js'

const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
const form = {
  name: 'save',
  origin: 'http://127.0.0.1:8411',
  path: '/',
  contract: {
    provider: 'form',
    form: 'Save',
    button: 'Send',
    output: 'Title',
    action: '/notes',
    method: 'post',
    labels: ['Title'],
    inputs: [{ name: 'title', min: 1, max: 64 }],
    match: 'title',
  },
}
const tool = learned(form)
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-journal-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return join(root, 'journal')
}

test('journal reserves each ID before effects and fails closed if a worker disappears', async (t) => {
  const root = await setup(t)
  const data = { requestId: randomUUID(), title: 'do not record this' }
  let actions = 0
  assert.equal((await receipt(root, data.requestId)).status, 'absent')
  await assert.rejects(
    journalWrite(root, tool, data, async (args) => {
      actions++
      assert.deepEqual(args, { title: data.title })
      assert.equal((await receipt(root, data.requestId)).status, 'unresolved')
      throw new Error('connection lost')
    }),
    /OUTCOME_UNKNOWN/,
  )
  const noRun = async () => {
    actions++
    return { confirmed: data.title }
  }
  await assert.rejects(journalWrite(root, tool, data, noRun), /OUTCOME_UNKNOWN/)
  const changed = learned({ ...form, path: '/moved' })
  await assert.rejects(journalWrite(root, changed, data, noRun), /REQUEST_CONFLICT/)
  const [slot] = await readdir(root)
  const dir = join(root, slot)
  assert.doesNotMatch(slot, /record this/)
  assert.match(await readFile(join(dir, 'attempt'), 'utf8'), /^[a-f0-9]{64}$/)
  await writeFile(join(dir, 'confirmed'), 'half-written')
  await assert.rejects(journalWrite(root, tool, data, noRun), /OUTCOME_UNKNOWN/)
  await rm(dir, { recursive: true })
  await mkdir(dir)
  await assert.rejects(journalWrite(root, tool, data, noRun), /OUTCOME_UNKNOWN/)
  assert.equal(actions, 1)
})
test('stopped, conflicting and unusable requests do not start another write', async (t) => {
  const root = await setup(t)
  const data = { requestId: randomUUID(), title: 'private' }
  let actions = 0
  const stop = async () => {
    actions++
    throw new ExecutionFailure('PRECONDITION_FAILED: form changed')
  }
  await assert.rejects(journalWrite(root, tool, data, stop), /PRECONDITION_FAILED/)
  assert.equal((await receipt(root, data.requestId)).status, 'stopped')
  await assert.rejects(journalWrite(root, tool, data, stop), /REQUEST_STOPPED/)
  await assert.rejects(
    journalWrite(root, tool, { ...data, requestId: 'invalid' }, stop),
    /INVALID_REQUEST_ID/,
  )
  await assert.rejects(
    journalWrite(root, tool, { ...data, title: 'new request' }, stop),
    /REQUEST_CONFLICT/,
  )
  if (process.platform !== 'win32') {
    await symlink(root, root + '-link')
    await assert.rejects(
      journalWrite(root + '-link', tool, { ...data, requestId: randomUUID() }, stop),
      /JOURNAL_UNAVAILABLE/,
    )
  }
  assert.equal(actions, 1)
  const collision = learned({
    ...form,
    contract: {
      ...form.contract,
      inputs: [{ name: 'requestId', min: 1, max: 64 }],
      match: 'requestId',
    },
  })
  assert.throws(
    () =>
      createServer([collision], {
        allowOrigin: [tool.origin],
        allowWrite: [tool.name],
        writeJournal: root,
      }),
    /free requestId/,
  )
})
test(
  'two concurrent MCP servers share receipts, including ambiguous writes and workflow retries',
  { timeout: 60000 },
  async (t) => {
    const root = await setup(t)
    const { apps, dir, policy, cleanup } = await learnedLab()
    t.after(cleanup)
    const grants = { ...policy, writeJournal: root }
    const input = { requestId: randomUUID(), title: 'only one effect' }
    const notes = async () => (await apps.read()).map((n) => n.title)
    const inspect = (id) => cli('receipt', id, '--write-journal', root)
    const attempt = (client, args = input) => call(client, 'save_note', args)
    const config = await cli(
      'config',
      '--tools',
      dir,
      '--allow-origin',
      apps.notebook,
      '--allow-write',
      'save_note',
      '--write-journal',
      root,
    )
    const argv = config.mcpServers.any2mcp.args
    assert.equal(argv[argv.indexOf('--write-journal') + 1], root)
    const results = await withClient(dir, grants, async (a) =>
      withClient(dir, grants, async (b) => {
        const tools = (await a.listTools()).tools
        assert.deepEqual(tools.find((x) => x.name === 'make_title').inputSchema.required, ['topic'])
        assert.deepEqual(tools.find((x) => x.name === 'save_note').inputSchema.required, [
          'title',
          'requestId',
        ])
        await assert.rejects(attempt(a, { title: input.title }))
        return Promise.allSettled([attempt(a), attempt(b)])
      }),
    )
    assert.equal(results.filter((r) => r.value?.delivery === 'submitted').length, 1)
    assert.ok(
      results.every((r) => r.status === 'fulfilled' || /OUTCOME_UNKNOWN/.test(r.reason.message)),
    )
    assert.equal((await inspect(input.requestId)).status, 'confirmed')
    assert.deepEqual(await notes(), [demonstration, input.title])
    const uncertain = { requestId: randomUUID(), title: 'lost after submission' }
    const file = join(root, 'add_note.json')
    await withClient(dir, grants, async (c) => {
      assert.deepEqual(await attempt(c), { confirmed: input.title, delivery: 'prior_confirmation' })
      await assert.rejects(attempt(c, { ...input, title: 'conflict' }), /REQUEST_CONFLICT/)
      const original = apps.state.html
      apps.state.html = original.replace('output.textContent', 'output.dataset.hidden')
      try {
        await assert.rejects(attempt(c, uncertain), /OUTCOME_UNKNOWN/)
      } finally {
        apps.state.html = original
      }
      const { workflow } = await suggestWorkflow(c, {
        target: 'save_note',
        allowWrite: true,
        inputs: { topic: 'string', requestId: 'string' },
      })
      await writeFile(file, JSON.stringify(workflow))
    })
    assert.equal((await inspect(uncertain.requestId)).status, 'unresolved')
    await withClient(dir, grants, (c) => assert.rejects(attempt(c, uncertain), /OUTCOME_UNKNOWN/))
    const req = { topic: '协作', requestId: randomUUID() }
    const invoke = () =>
      withClient(dir, { ...grants, workflow: [file] }, (c) => call(c, 'add_note', req))
    assert.equal((await invoke()).delivery, 'submitted')
    assert.equal((await invoke()).delivery, 'prior_confirmation')
    assert.deepEqual(await notes(), [demonstration, input.title, uncertain.title, 'Reading · 协作'])
  },
)
