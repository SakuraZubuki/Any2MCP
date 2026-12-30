import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile, readFile, readdir, symlink, rename } from 'node:fs/promises'
import { generate } from '../dist/generate/index.js'
import { refresh } from '../dist/generate/refresh.js'
import { batchPin } from '../dist/generate/batch.js'
import { saveTool, learned } from '../dist/capability.js'
import { learnDataset } from '../dist/dataset/index.js'
import { withClient, call } from '../dist/client.js'

const get = async (...parts) => JSON.parse(await readFile(join(...parts), 'utf8'))
const save = (file, data) => writeFile(file, JSON.stringify(data))
async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-set-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  return root
}

async function fixture(t) {
  const root = await sandbox(t)
  const state = { version: 'initial', wrong: false }
  const seen = []
  const server = createServer((req, res) => {
    const ref = new URL(req.url, 'http://localhost').searchParams.get('code')
    seen.push(ref)
    const value = state.wrong && ref.startsWith('east') ? 'do not disclose' : ref + ' parcel'
    const moved =
      state.version === 'new' || (state.version === 'partial' && !ref.startsWith('west'))
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify(moved ? { moved: { title: value } } : { prior: value }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const tasks = ['east', 'west'].map((side) => ({
    name: 'route_' + side,
    version: 1,
    sources: [
      {
        kind: 'json',
        url: origin + '/route',
        name: 'lookup',
        from: ['input.' + side],
        examples: {
          version: 1,
          examples: [0, 1, 2].map((i) => ({
            input: { code: 'demo' + i },
            output: { title: 'demo' + i + ' parcel' },
          })),
        },
      },
    ],
    examples: [0, 1, 2].map((i) => ({
      input: { [side]: side + i },
      output: { label: side + i + ' parcel' },
    })),
  }))
  const files = tasks.map((p) => join(root, p.name + '.json'))
  await Promise.all(tasks.map((p, i) => save(files[i], p)))
  const old = join(root, 'old'),
    next = join(root, 'next')
  const policy = { allowOrigin: [origin], allowWrite: [], confirmRead: true, confirmSamples: true }
  const report = await generate(files, root, old, policy)
  const training = seen.splice(0)
  const run = (options = {}, out) =>
    refresh(files, old, { ...policy, pin: report.pin, ...options }, out)
  return { old, next, tasks, root, files, report, training, run, seen, policy, state }
}
test('a shared inline source is learned once, rechecked in both tasks and restored from reviewed pins', async (t) => {
  const { old, next, files, report, training, run, seen, state, policy } = await fixture(t)
  assert.deepEqual(
    training.filter((k) => k.startsWith('demo')),
    ['demo0', 'demo1', 'demo2'],
  )
  assert.equal(report.dependencies.length, 1)
  assert.deepEqual(report.dependencies[0].tasks, ['route_east', 'route_west'])
  assert.equal(batchPin([...report.tasks].reverse()), report.pin)
  const original = await get(old, 'route_east/tools/lookup.json')
  assert.deepEqual(original, await get(old, 'route_west/tools/lookup.json'))
  for (const name of ['mcp.json', 'report.json', 'route_west/mcp.json', 'route_west/report.json'])
    await writeFile(join(old, name), 'DO NOT READ')
  assert.equal((await run({}, next)).status, 'healthy')
  state.version = 'new'
  const diagnosis = await run()
  assert.equal(diagnosis.status, 'drift')
  assert.deepEqual(diagnosis.impact[0].consumers, [
    { name: 'route_east', outputs: ['label'] },
    { name: 'route_west', outputs: ['label'] },
  ])
  assert.doesNotMatch(JSON.stringify(diagnosis), /demo0|east0|parcel/)
  await assert.rejects(run({ restore: true }, next), /RESTORE_FAILED/)
  await assert.rejects(run({ confirmRead: false }, next), /CONFIRM_READ/)
  seen.length = 0
  const fixed = await run({}, next)
  assert.equal(fixed.status, 'refreshed')
  assert.equal(fixed.maintenance.revisions.length, 1)
  assert.equal(fixed.maintenance.previous, report.pin)
  assert.deepEqual(
    seen.filter((k) => k.startsWith('demo')),
    ['demo0', 'demo1', 'demo2'],
  )
  assert.ok(fixed.tasks.every((t) => t.verification.passed === 3))
  assert.deepEqual(await get(old, 'route_east/tools/lookup.json'), original)
  assert.equal(
    (await refresh([...files].reverse(), next, { ...policy, pin: fixed.pin })).status,
    'healthy',
  )
  const restored = join(old, '..', 'restored')
  state.version = 'initial'
  const rolled = await run({ restore: true }, restored)
  assert.equal(rolled.status, 'restored')
  assert.equal(rolled.pin, report.pin)
  const config = await get(restored, 'mcp.json')
  assert.equal(Object.keys(config.mcpServers).length, 2)
  assert.doesNotMatch(JSON.stringify(config), /DO NOT READ/)
  assert.deepEqual(await get(restored, 'route_east/tools/lookup.json'), original)
})

test('the shared repair must pass even the task that remained healthy on the old projection', async (t) => {
  const { run, state, next, old, root } = await fixture(t)
  state.version = 'partial'
  const check = await run()
  assert.deepEqual(check.impact[0].interrupted, ['route_east'])
  assert.equal(check.impact[0].consumers.length, 2)
  await assert.rejects(run({}, next), /NEEDS_NEW_EVIDENCE/)
  assert.deepEqual((await readdir(root)).sort(), ['old', 'route_east.json', 'route_west.json'])
  state.version = 'initial'
  state.wrong = true
  const mismatch = await run()
  assert.deepEqual(mismatch.impact[0].mismatched, ['route_east'])
  assert.doesNotMatch(JSON.stringify(mismatch), /parcel|do not disclose/)
  await assert.rejects(run({}, next), /REVIEW_RESULT/)
  assert.ok(await get(old, 'report.json'))
})
test('all declarations, pins, grants, task names and output paths are checked before the first task', async (t) => {
  const { run, policy, report, next, files, tasks, seen, old, root, state } = await fixture(t)
  await assert.rejects(run({ pin: '0'.repeat(64) }), /REVISION_CHANGED/)
  await assert.rejects(run({ only: ['lookup', 'unrelated'] }), /GENERATE_SCOPE/)
  await assert.rejects(run({ allowOrigin: [] }), /grants/)
  await assert.rejects(run({ allowWrite: ['lookup'] }), /READ_ONLY/)
  await assert.rejects(run({ restore: true }), /REQUIRES_OUTPUT/)
  await assert.rejects(run({ restore: true, replaceDataset: ['x'] }, next), /RESTORE_CONFLICT/)
  await assert.rejects(run({}, join(old, 'route_west', 'candidate')), /OVERLAP/)
  await assert.rejects(
    refresh([files[0], files[0]], old, { ...policy, pin: report.pin }),
    /DUPLICATE_NAME/,
  )
  const dir = join(old, tasks[1].name)
  await rename(dir, join(root, 'outside'))
  await symlink(join(root, 'outside'), dir, 'dir')
  await assert.rejects(run(), /BUNDLE/)
  await rm(dir)
  await rename(join(root, 'outside'), dir)
  const file = join(dir, 'route_west.json'),
    graph = await get(file)
  await save(file, { ...graph, outputs: { renamed: 'lookup.title' } })
  await assert.rejects(run(), /REVISION_CHANGED/)
  assert.deepEqual(seen, [])
  await save(file, graph)
  tasks[1].sources[0].examples.examples.reverse()
  await save(files[1], tasks[1])
  state.version = 'new'
  await assert.rejects(run({}, next), /CONFLICTING_EVIDENCE/)
  assert.ok(seen.every((k) => !k.startsWith('demo')))
})

async function data(t) {
  const root = await sandbox(t)
  const old = join(root, 'original'),
    next = join(root, 'next')
  const src = join(root, 'catalog')
  const write = async function (name, bytes) {
    const path = join(root, name + '.csv')
    await writeFile(path, bytes)
    return { path, digest: createHash('sha256').update(bytes).digest('hex') }
  }
  const text = 'id,item,location\nA,apple,east\nB,lemon,west\nC,cherry,north\n'
  const before = await write('old', text)
  const added = await write('new', text + 'D,pear,south\n')
  const selection = await learnDataset(before.path, 'inventory', { columns: ['location'] })
  await saveTool(src, learned({ ...selection, origin: 'file:dataset', path: '/inventory' }))
  const file = join(root, 'project.json')
  await save(file, {
    version: 1,
    name: 'where_is',
    sources: 'granted',
    examples: ['east', 'west', 'north'].map((place, i) => ({
      input: { code: 'ABC'[i] },
      output: { place },
    })),
  })
  const grants = {
    allowOrigin: [],
    allowWrite: [],
    confirmSamples: true,
    allowDataset: [before.path],
  }
  const original = await generate(file, src, old, { ...grants, discover: true })
  const update = (other = added, options = {}) =>
    refresh(
      file,
      old,
      {
        ...grants,
        pin: original.pin,
        allowDataset: [before.path, other.path],
        replaceDataset: [before.digest + '=' + other.digest],
        ...options,
      },
      next,
    )
  return { old, next, root, grants, before, added, original, text, write, update }
}

test('explicit snapshot replacement preserves columns and keeps only the new grant for deployment', async (t) => {
  const { old, next, grants, before, added, original, update } = await data(t)
  const fresh = await update()
  assert.notEqual(fresh.pin, original.pin)
  assert.equal(fresh.verification.passed, 3)
  const args = (await get(next, 'mcp.json')).mcpServers.any2mcp.args
  assert.ok(args.includes(added.path) && !args.includes(before.path))
  assert.equal((await get(old, 'tools/inventory.json')).contract.rows, 3)
  assert.equal((await get(next, 'tools/inventory.json')).contract.rows, 4)
  assert.doesNotMatch(JSON.stringify(fresh), /apple|north|location|\.csv/)
  const result = await withClient(
    join(next, 'tools'),
    {
      ...grants,
      pin: fresh.pin,
      allowDataset: [added.path],
      workflow: [join(next, 'where_is.json')],
    },
    (c) => call(c, 'where_is', { code: 'D' }),
  )
  assert.deepEqual(result, { place: 'south' })
})

test('replacement refuses collapsed sources, reordered columns, changed anchors, missing grants and unapproved bytes', async (t) => {
  const { update, write, text, before, added, root } = await data(t)
  await assert.rejects(update(added, { allowDataset: [before.path] }), /SNAPSHOT_SCOPE/)
  await assert.rejects(update(added, { replaceDataset: ['invalid'] }), /SNAPSHOT_PAIR/)
  const pair = before.digest + '=' + added.digest
  await assert.rejects(update(added, { replaceDataset: [pair, pair] }), /SNAPSHOT_SCOPE/)
  await assert.rejects(
    update(await write('wrong', text.replace('item,location', 'location,item'))),
    /SNAPSHOT_COLUMNS/,
  )
  await assert.rejects(
    update(await write('wrongvalue', text.replace('north', 'unexpected'))),
    /REVIEW_RESULT/,
  )
  await writeFile(added.path, text + 'D,mango,London\n')
  await assert.rejects(update(), /SNAPSHOT_SCOPE/)
  assert.ok(!(await readdir(root)).some((s) => s === 'next' || s.startsWith('.any2mcp-refresh-')))
})

test('batch pins are deterministic and cannot hide a missing, duplicated or malformed task', () => {
  const x = { name: 'zero', pin: '1'.repeat(64) },
    y = { name: 'one', pin: '2'.repeat(64) }
  assert.equal(batchPin([x, y]), batchPin([y, x]))
  for (const invalid of [
    [x],
    [x, x],
    [y, { ...y, name: 'ONE' }],
    [x, { ...y, name: '__proto__' }],
    [x, { ...y, pin: 'abc' }],
  ])
    assert.throws(() => batchPin(invalid), /INVALID_REVISIONS/)
})

test('one gateway lists only public tasks, isolates failures, and rechecks each worker revision at call time', async (t) => {
  const { old, report, seen, policy } = await fixture(t)
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const { gateway } = await import('../dist/generate/gateway.js')
  const names = report.tasks.map((r) => r.name),
    grants = { ...policy, pin: report.pin }
  await assert.rejects(gateway(old, names, { ...grants, allowWrite: ['lookup'] }), /READ_ONLY/)
  await assert.rejects(gateway(old, names, { ...grants, allowOrigin: [] }), /grants/)
  await assert.rejects(gateway(old, names, { ...grants, pin: '0'.repeat(64) }), /REVISION_CHANGED/)
  await assert.rejects(gateway(old, ['route_east', '../route_east'], grants), /INVALID_REVISIONS/)
  for (const path of ['mcp.json', 'report.json', 'route_west/mcp.json', 'route_west/report.json'])
    await writeFile(join(old, path), 'invalid')
  const cfg = (await get(old, 'gateway.json')).mcpServers.any2mcp
  assert.ok(cfg.args.includes(report.pin))
  assert.ok(cfg.args.includes('serve-batch'))
  assert.ok(!cfg.args.includes('--confirm-samples'))
  const client = new Client({ name: 'batch-check', version: '1' })
  t.after(() => client.close())
  await client.connect(new StdioClientTransport({ ...cfg, cwd: tmpdir() }))
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map((t) => t.name),
    names,
  )
  assert.ok(tools.every((t) => t.annotations.readOnlyHint))
  assert.equal(
    (await client.callTool({ name: 'lookup', arguments: { code: 'probe' } })).isError,
    true,
  )
  assert.deepEqual(seen, [])
  const pair = await Promise.all(
    names.map((name, i) => call(client, name, { [i ? 'west' : 'east']: 'new' + i })),
  )
  assert.deepEqual(pair, [{ label: 'new0 parcel' }, { label: 'new1 parcel' }])
  const file = join(old, 'route_east/route_east.json')
  const original = await get(file)
  await save(file, { ...original, outputs: { other: 'lookup.title' } })
  seen.length = 0
  const broken = await client.callTool({ name: names[0], arguments: { east: 'bad' } })
  assert.equal(broken.isError, true)
  assert.doesNotMatch(JSON.stringify(broken), /bad|parcel|\/route|Error:/)
  assert.deepEqual(seen, [])
  assert.deepEqual(await call(client, names[1], { west: 'tested' }), { label: 'tested parcel' })
})
