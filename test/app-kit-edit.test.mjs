import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { call } from '../dist/client.js'
import { validateRecipe, derive } from '../dist/app-kit/recording.js'
import { record, snapshot, publish } from '../dist/app-kit/workspace.js'
import { review } from '../dist/app-kit/execute.js'
import { replacement } from '../dist/app-kit/collection.js'

function draft(executable) {
  return {
    app: 'Projects',
    revision: '1',
    executable,
    format: 'json',
    idField: 'key',
    read: ['list'],
    action: {
      id: 'create',
      description: 'Create a project',
      fields: { title: 'text', owner: 'id' },
    },
    examples: ['red', 'green', 'blue'].map((title, i) => {
      const owner = 'team' + i
      return { args: { owner, title }, argv: ['add', owner, title] }
    }),
    lookup: { name: 'find_project', description: 'Search by title', fields: ['title'] },
    edit: {
      name: 'rename',
      description: 'Change the title',
      field: 'title',
      examples: ['peach', 'pear', 'plum'].map((value) => ({
        value,
        argv: ['set', { recordId: true }, '--name=' + value],
      })),
    },
  }
}

test('only unique approved fields and the observed ID slot can be used for edits', () => {
  for (const change of [
    (r) => delete r.lookup,
    (r) => r.lookup.fields.push('privateNote'),
    (r) => r.lookup.fields.push('title'),
    (r) => (r.lookup.name = 'RENAME'),
    (r) => (r.edit.name = 'create'),
    (r) => (r.edit.field = 'owner'),
    (r) => r.edit.examples.push(r.edit.examples[0]),
    (r) => (r.edit.examples[0].value = '--help'),
    (r) => (r.edit.examples[2].argv[0] = 'remove'),
    (r) => r.edit.examples.forEach((e) => (e.argv[1] = 'hardcoded')),
    (r) => r.edit.examples.forEach((e) => e.argv.unshift({ recordId: true })),
    (r) => r.edit.examples.forEach((e) => e.argv.reverse()),
    (r) => {
      r.format = 'lines'
      delete r.idField
    },
  ]) {
    const r = draft(join(tmpdir(), 'dummy'))
    change(r)
    assert.throws(() => validateRecipe(r), /APP_KIT_/)
  }
})

test('verify the target and entire collection after an update', () => {
  const a = { id: 'p1', title: 'old', meta: [0] }
  const b = { id: 'p2', title: 'other' }
  const rows = (...items) => new Map(items.map((item) => [item.id, item]))
  const before = rows(a, b)
  const next = { ...a, title: 'new' }
  replacement(before, rows(b, next), 'p1', 'title', 'new')
  for (const after of [
    before,
    rows(next),
    rows(a, { ...b, title: 'new' }),
    rows(next, { ...b, title: 'new' }),
    rows({ ...next, meta: [1] }, b),
    rows(next, b, { id: 'p3' }),
  ])
    assert.throws(() => replacement(before, after, 'p1', 'title', 'new'), /APP_KIT_DELTA/)
})

// The independent program returns hidden data and can falsely claim it updated
// one record when it also touched an unrelated row.
async function app() {
  const { readFileSync, existsSync, writeFileSync, appendFileSync } = await import('node:fs')
  const file = 'projects.json'
  const items = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
  const [action, key, value] = process.argv.slice(2)
  if (action === 'list') return console.log(JSON.stringify(items))
  if (action === 'add')
    items.push({ key: 'p' + items.length, owner: key, name: value, privateNote: 'hidden' })
  else if (action === 'set') {
    appendFileSync('edits.log', key + ' ' + value + '\n')
    const name = value.slice('--name='.length)
    items.find((r) => r.key === key).name = name
    if (name === 'Collateral') items.at(-1).privateNote = 'changed'
  } else throw Error()
  writeFileSync(file, JSON.stringify(items))
  console.log('ok')
}

test(
  'two stdio clients cannot overwrite a changed record or retry an ambiguous write',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'app-kit-edit-')))
    t.after(() => rm(root, { recursive: true, force: true }))
    const executable = join(root, 'projects.mjs')
    await writeFile(executable, '#!' + process.execPath + '\nawait (' + app.toString() + ')()\n', {
      mode: 0o755,
    })
    const source = join(root, 'recipe.json')
    const recipe = draft(executable)
    await writeFile(source, JSON.stringify(recipe))
    const folder = join(root, 'project')
    const { approval, writes } = await record(source, folder, {})
    assert.equal(writes, 6)
    const options = { approve: approval, confirmTrials: true }
    await assert.rejects(record(source, folder, options), /LOOKUP_APPROVAL/)
    await record(source, folder, { ...options, confirmLookup: true })
    const state = join(folder, 'state', 'projects.json')
    const json = async (path) => JSON.parse(await readFile(path, 'utf8'))
    const count = async () =>
      (await readFile(join(folder, 'state', 'edits.log'), 'utf8')).trim().split('\n').length
    assert.equal(await count(), 3)
    const recorded = await json(join(folder, 'recording.json'))
    assert.equal(recorded.changes.length, 3)
    assert.ok(!JSON.stringify(recorded).includes('hidden'))
    for (const [key, value] of Object.entries({
      before: '0'.repeat(64),
      id: recorded.changes[1].id,
      column: 'owner',
      from: 'bad',
      to: 'bad',
    })) {
      const fake = structuredClone(recorded)
      fake.changes[2][key] = value
      assert.throws(() => derive(fake), /APP_KIT_EVIDENCE/)
    }
    const s = await snapshot(folder)
    const lesson = await json(join(folder, 'lesson.json'))
    const collision = structuredClone(lesson)
    collision.tools[0].name = 'Rename'
    await assert.rejects(publish(s, collision), /APP_KIT_TOOL/)
    const { config } = await publish(s, lesson)
    const cfg = (await json(config)).mcpServers.app
    async function connect(endpoint = cfg) {
      const c = new Client({ name: 'editor', version: '1' })
      await c.connect(new StdioClientTransport(endpoint))
      t.after(() => c.close())
      return c
    }
    const readOnly = await publish(s, { tools: [], include: 'lookup' })
    const query = await connect((await json(readOnly.config)).mcpServers.app)
    assert.deepEqual(
      (await query.listTools()).tools.map((t) => t.name),
      ['find_project'],
    )
    assert.equal((await call(query, 'find_project', {})).total, 3)
    for (const name of ['create', 'rename'])
      await assert.rejects(call(query, name, {}), /APP_KIT_TOOL/)
    const createOnly = await publish(s, { tools: lesson.tools })
    const creator = await connect((await json(createOnly.config)).mcpServers.app)
    assert.deepEqual(
      (await creator.listTools()).tools.map((t) => t.name),
      ['create'],
    )
    await assert.rejects(call(creator, 'find_project', {}), /APP_KIT_TOOL/)
    const a = await connect(),
      b = await connect()
    const { tools } = await a.listTools()
    assert.deepEqual(
      tools.map((t) => [t.name, t.annotations.readOnlyHint]),
      [
        ['create', false],
        ['find_project', true],
        ['rename', false],
      ],
    )
    await assert.rejects(call(a, 'find_project', { where: { owner: 'team0' } }), /APP_KIT_INPUT/)
    const first = async () => (await call(a, 'find_project', { limit: 1 })).items[0]
    const run = (args, client = a) => call(client, 'rename', args)
    async function approve(row, value) {
      const { recordId, revision } = row
      const request = { recordId, revision, value, requestId: randomUUID() }
      const pending = await run(request)
      assert.equal(pending.status, 'approval_required')
      const grant = await review(folder, pending.request, true)
      assert.deepEqual(grant.current, row)
      assert.deepEqual(grant.write, ['set', recordId, '--name=' + value])
      return request
    }
    const row = await first()
    assert.deepEqual(row.fields, { title: 'peach' })
    const stale = await approve(row, 'Lost')
    const data = await json(state)
    data[0].privateNote = 'outside change'
    await writeFile(state, JSON.stringify(data))
    await assert.rejects(run(stale), /APP_KIT_STALE_RECORD/)
    const wrong = await run({ ...stale, recordId: 'p1', requestId: randomUUID() })
    await assert.rejects(review(folder, wrong.request, true), /APP_KIT_STALE_RECORD/)
    assert.equal(await count(), 3)
    const next = await first()
    assert.notEqual(next.revision, row.revision)
    const left = await approve(next, 'Left'),
      right = await approve(next, 'Right')
    const results = await Promise.allSettled([run(left), run(right, b)])
    const ok = results.findIndex((r) => r.status === 'fulfilled')
    assert.ok(ok >= 0)
    assert.equal(results[ok].value.status, 'verified')
    assert.match(results[1 - ok].reason.message, /APP_KIT_(BUSY|STALE_RECORD)/)
    assert.equal((await run([left, right][ok], b)).status, 'prior_confirmation')
    await assert.rejects(run([left, right][1 - ok]), /APP_KIT_STALE_RECORD/)
    assert.equal(await count(), 4)
    const updated = await first()
    assert.equal(updated.fields.title, [left, right][ok].value)
    const same = await approve(updated, updated.fields.title)
    assert.equal((await run(same)).status, 'already_present')
    assert.equal(await count(), 4)
    const bad = await approve(updated, 'Collateral')
    await assert.rejects(run(bad), /APP_KIT_OUTCOME_UNKNOWN/)
    await assert.rejects(run(bad, b), /APP_KIT_OUTCOME_UNKNOWN/)
    assert.equal(await count(), 5)
  },
)
