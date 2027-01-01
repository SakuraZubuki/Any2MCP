import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { call } from '../dist/client.js'
import { addition, collection } from '../dist/app-kit/collection.js'

test('a line-based queue retains the relative order of existing entries', () => {
  const lines = (value) => collection({ format: 'lines' }, Buffer.from(value))
  const before = lines('a\nb\n')
  assert.equal(addition(before, lines('a\nb\nc\n'), true).item.value, 'c')
  assert.throws(() => addition(before, lines('b\na\nc\n'), true), /APP_KIT_DELTA/)
  assert.throws(() => lines('a\na\n'), /APP_KIT_IDENTITY/)
})

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const kit = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, [cli, 'app-kit', ...args])).stdout)
const load = async (file) => JSON.parse(await readFile(file, 'utf8'))

// An independent executable. The launch log survives even a failed trial whose
// workspace is removed. Success on stdout is deliberately unreliable.
async function queue() {
  const { appendFileSync, existsSync, readFileSync, writeFileSync } = await import('node:fs')
  const argv = process.argv.slice(2)
  const event = { argv, cwd: process.cwd(), home: process.env.HOME }
  appendFileSync(new URL('calls.jsonl', import.meta.url), JSON.stringify(event) + '\n')
  const db = 'cards.json'
  const rows = existsSync(db) ? JSON.parse(readFileSync(db, 'utf8')) : []
  if (argv.length === 1 && argv[0] === 'list') return console.log(JSON.stringify(rows))
  if (argv.length !== 3 || argv[0] !== 'add' || !argv[2].startsWith('--title=')) process.exit(1)
  const heading = argv[2].slice('--title='.length)
  if (heading === 'Extra change') rows[0].internal = 'changed'
  if (heading !== 'Missing card')
    rows.push({
      id: 'ticket' + (rows.length + 1),
      heading,
      assignee: argv[1],
      internal: 'unrelated data',
    })
  writeFileSync(db, JSON.stringify(rows))
  console.log('saved')
}

test(
  'App Kit records approved CLI examples and verifies independent JSON readback over stdio',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-record-')))
    t.after(() => rm(root, { recursive: true, force: true }))
    const dir = join(root, 'Local queue')
    const state = join(dir, 'state')
    const file = join(root, 'recipe.json')
    const log = join(root, 'calls.jsonl')
    const executable = join(root, 'queue.mjs')
    const source = '#!' + process.execPath + '\nawait (' + queue.toString() + ')()\n'
    await writeFile(executable, source, { mode: 0o755 })
    await writeFile(log, '')
    const launches = async () => {
      const entries = (await readFile(log, 'utf8')).split('\n').filter(Boolean)
      return entries.map((line) => {
        const { argv, cwd, home } = JSON.parse(line)
        assert.equal(cwd, state)
        assert.equal(home, state)
        return argv
      })
    }
    const recipe = {
      app: 'Queue',
      revision: '1',
      executable,
      read: ['list'],
      format: 'json',
      idField: 'id',
      action: {
        id: 'create_card',
        description: 'Add a card',
        fields: { title: 'text', owner: 'id' },
        allowed: { owner: ['ivy', 'max', 'lee'] },
      },
      examples: [
        ['ivy', 'First pass'],
        ['max', '确认计划'],
        ['lee', 'Prepare slides'],
      ].map(([owner, title]) => ({
        args: { title, owner },
        argv: ['add', owner, '--title=' + title],
      })),
    }
    const guide = join(root, 'usage.txt')
    const usage = 'list prints a JSON array. add OWNER --title=TITLE creates a record.'
    await writeFile(guide, usage + '\n\b\u202e')
    const design = await kit(
      'inspect',
      executable,
      '--guide',
      guide,
      '--out',
      join(root, 'proposal'),
    )
    const planner = new Client({ name: 'draft', version: '1' })
    const { executable: ignored, ...draft } = recipe
    try {
      await planner.connect(new StdioClientTransport((await load(design.author)).mcpServers.author))
      const current = await call(planner, 'a2m_catalog', {})
      assert.equal(current.guide, usage + '\n\\u{8}\\u{202e}')
      assert.equal(current.executed, false)
      await assert.rejects(call(planner, 'a2m_draft', recipe), /APP_KIT_INPUT/)
      await assert.rejects(call(planner, 'a2m_publish', {}), /APP_KIT_TOOL/)
      await assert.rejects(
        call(planner, 'a2m_draft', { ...draft, read: ['ivy', 'max', 'lee'] }),
        /APP_KIT_QUERY/,
      )
      const proposed = await call(planner, 'a2m_draft', draft)
      assert.equal(proposed.executed, false)
      assert.deepEqual(await load(proposed.file), recipe)
      await writeFile(executable, source + '// new program')
      await assert.rejects(call(planner, 'a2m_draft', draft), /APP_KIT_CHANGED/)
      await writeFile(executable, source)
      await writeFile(file, await readFile(proposed.file))
    } finally {
      await planner.close()
    }
    const record = (...args) => kit('record', file, '--out', dir, ...args)
    const { approval, executed, writes } = await record()
    assert.equal(executed, false)
    assert.equal(writes, recipe.examples.length)
    assert.match(approval, /^[a-f0-9]{64}$/)
    const trial = (digest) => record('--approve', digest, '--confirm-trials')
    await assert.rejects(record('--approve', approval))
    await assert.rejects(trial('0'.repeat(64)))
    await writeFile(executable, source + '// changed\n')
    await assert.rejects(trial(approval))
    await writeFile(executable, source)
    await writeFile(file, JSON.stringify({ ...recipe, revision: '2' }))
    await assert.rejects(trial(approval))
    await writeFile(file, JSON.stringify(recipe))
    assert.deepEqual(await launches(), [])
    await assert.rejects(readdir(dir), { code: 'ENOENT' })
    const result = await trial(approval)
    assert.equal(result.executed, true)
    assert.deepEqual(result.evidence.mapping, {
      argv: ['add', { field: 'owner', prefix: '' }, { field: 'title', prefix: '--title=' }],
      columns: { owner: 'assignee', title: 'heading' },
    })
    assert.equal(result.evidence.training, 2)
    assert.equal(result.evidence.holdout, 1)
    assert.equal(result.root, dir)
    assert.equal(result.author, join(dir, 'author.json'))
    assert.ok((await load(result.author)).mcpServers.author)
    assert.ok(!(await readdir(dir)).includes('adapter.mjs'))
    const recording = await load(join(dir, 'recording.json'))
    assert.deepEqual(
      recording.trials.map((t) => t.added),
      recipe.examples.map(({ args }) => ({ heading: args.title, assignee: args.owner })),
    )
    assert.doesNotMatch(JSON.stringify(recording), /unrelated data/)
    const catalog = await load(join(dir, 'catalog.json'))
    assert.deepEqual(
      catalog.actions[0].demos.map((d) => d.observed),
      recipe.examples.map((e) => e.args),
    )
    const lesson = await load(join(dir, 'lesson.json'))
    assert.deepEqual(
      lesson.tools[0].inputs,
      recipe.examples.map((e) => e.args),
    )
    const trials = await launches()
    assert.deepEqual(
      trials.filter(([cmd]) => cmd !== 'list'),
      recipe.examples.map((e) => e.argv),
    )
    const { config } = await kit('build', dir)
    const client = new Client({ name: 'record-test', version: '1' })
    t.after(() => client.close())
    const cfg = (await load(config)).mcpServers.app
    await client.connect(new StdioClientTransport({ ...cfg, cwd: root }))
    const name = recipe.action.id
    assert.deepEqual(
      (await client.listTools()).tools.map((tool) => tool.name),
      [name],
    )
    const run = (args) => call(client, name, args)
    const card = (title) => ({ owner: 'ivy', title, requestId: randomUUID() })
    for (const invalid of [
      { owner: 'unlisted' },
      { title: '--help' },
      { title: '../file' },
      { title: '/tmp/private' },
      { title: 'first; next' },
      { argv: ['list'] },
      { executable },
    ])
      await assert.rejects(run({ ...card('Agenda'), ...invalid }), /APP_KIT_INPUT/)
    assert.deepEqual(await launches(), trials)
    async function approve(args) {
      const before = await launches()
      const pending = await run(args)
      assert.equal(pending.status, 'approval_required')
      const grant = await kit('review', dir, pending.request, '--confirm-write')
      assert.equal(grant.approved, true)
      assert.deepEqual(grant.args, { owner: args.owner, title: args.title })
      assert.deepEqual(grant.program, recording.binary)
      assert.deepEqual(grant.read, recipe.read)
      assert.deepEqual(grant.write, ['add', args.owner, '--title=' + args.title])
      assert.deepEqual(await launches(), before)
      return [grant.read, grant.read, grant.write, grant.read, grant.read]
    }
    const input = card('整理 notes')
    const commands = await approve(input)
    const created = await run(input)
    assert.equal(created.status, 'verified')
    assert.equal(created.id, 'ticket4')
    const saved = await launches()
    assert.deepEqual(saved.slice(trials.length), commands)
    assert.equal((await run(input)).status, 'prior_confirmation')
    assert.deepEqual(await launches(), saved)
    const other = card(input.title)
    await approve(other)
    const existing = await run(other)
    assert.equal(existing.status, 'already_present')
    assert.equal(existing.id, created.id)
    assert.deepEqual((await launches()).slice(saved.length), [recipe.read, recipe.read])
    for (const title of ['Missing card', 'Extra change']) {
      const bad = card(title)
      const expected = await approve(bad)
      const before = await launches()
      await assert.rejects(run(bad), /APP_KIT_OUTCOME_UNKNOWN/)
      const after = await launches()
      assert.deepEqual(after.slice(before.length), expected)
      await assert.rejects(run(bad), /APP_KIT_OUTCOME_UNKNOWN/)
      assert.deepEqual(await launches(), after)
    }
    const next = card('Next pass')
    await approve(next)
    const before = await launches()
    await writeFile(executable, source + '// different revision\n')
    await assert.rejects(run(next), /APP_KIT_CHANGED/)
    assert.deepEqual(await launches(), before)
  },
)
