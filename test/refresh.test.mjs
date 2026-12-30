import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import { generate } from '../dist/generate/index.js'
import { refresh } from '../dist/generate/refresh.js'
import { withClient, call } from '../dist/client.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-restore-'))
  const old = join(root, 'old'),
    file = join(root, 'task.json'),
    out = join(root, 'candidate')
  const lookup = { east: 'copper', west: 'zinc', north: 'silver', south: 'bronze' }
  const labels = { copper: '红铜', zinc: '锌', silver: '白银', bronze: '青铜' }
  const log = [],
    state = { upgrade: false, wrong: false, heldOut: false }
  const api = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://example.org')
    const key = searchParams.get('key')
    log.push([pathname, key])
    const value = pathname === '/names' ? lookup[key] : labels[key]
    if (!value || req.method !== 'GET') return res.writeHead(404).end()
    const name = state.wrong && pathname === '/labels' ? 'never display this result' : value
    const body =
      state.upgrade && pathname === '/labels'
        ? { newField: { text: state.heldOut && key === 'silver' ? 'wrong value' : name } }
        : { original: { name } }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  api.listen(0, '127.0.0.1')
  await once(api, 'listening')
  t.after(async () => {
    api.close()
    api.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  })
  const origin = 'http://127.0.0.1:' + api.address().port
  const samples = (rows) => ({
    version: 1,
    examples: Object.entries(rows)
      .slice(0, 3)
      .map(([key, item]) => ({ input: { key }, output: { item } })),
  })
  const task = {
    version: 1,
    name: 'translate',
    sources: [
      {
        kind: 'json',
        name: 'names',
        url: origin + '/names',
        examples: samples(lookup),
        from: ['input.zone'],
      },
      {
        kind: 'json',
        name: 'labels',
        url: origin + '/labels',
        examples: samples(labels),
        from: ['names.item'],
      },
    ],
    examples: ['east', 'west', 'north'].map((zone) => ({
      input: { zone },
      output: { label: labels[lookup[zone]] },
    })),
  }
  await writeFile(file, JSON.stringify(task))
  const grants = { allowOrigin: [origin], allowWrite: [], confirmSamples: true, confirmRead: true }
  const report = await generate(file, join(root, 'unused'), old, grants)
  const policy = { ...grants, pin: report.pin }
  log.length = 0
  return {
    root,
    old,
    file,
    out,
    state,
    task,
    log,
    policy,
    run: (p = {}, target) => refresh(file, old, { ...policy, ...p }, target),
  }
}

test('a pinned workflow reveals the interrupted operation and relearns only the failing JSON mapping', async (t) => {
  const { root, old, out, state, run, policy, log } = await fixture(t)
  const initial = await run({}, out)
  assert.equal(initial.status, 'healthy')
  assert.deepEqual((await readdir(root)).sort(), ['old', 'task.json'])
  const source = await readFile(join(old, 'tools', 'names.json'), 'utf8')
  const broken = await readFile(join(old, 'tools', 'labels.json'), 'utf8')
  state.upgrade = true
  await writeFile(join(old, 'mcp.json'), 'INVALID CONFIGURATION')
  const drift = await run({ confirmRead: false })
  assert.equal(drift.status, 'drift')
  assert.deepEqual(drift.diagnosis.interrupted, ['labels'])
  assert.deepEqual(drift.diagnosis.cases[0].completed, ['names'])
  assert.doesNotMatch(JSON.stringify(drift), /copper|north|白银/)
  await assert.rejects(run({ confirmRead: false }, out), /CONFIRM_READ/)
  log.length = 0
  const updated = await run({}, out)
  assert.equal(updated.status, 'refreshed')
  assert.notEqual(updated.pin, policy.pin)
  assert.equal(updated.verification.passed, 3)
  assert.deepEqual(
    updated.maintenance.rounds.map((r) => r.relearned),
    [['labels']],
  )
  assert.equal(log.filter(([p]) => p === '/names').length, 9)
  assert.equal(log.filter(([p]) => p === '/labels').length, 12)
  assert.equal(await readFile(join(out, 'tools', 'names.json'), 'utf8'), source)
  assert.equal(await readFile(join(old, 'tools', 'labels.json'), 'utf8'), broken)
  assert.notEqual(await readFile(join(out, 'tools', 'labels.json'), 'utf8'), broken)
  const exposed = { ...policy, pin: updated.pin, workflow: [join(out, 'translate.json')] }
  const data = await withClient(join(out, 'tools'), exposed, (c) =>
    call(c, 'translate', { zone: 'south' }),
  )
  assert.deepEqual(data, { label: '青铜' })
  assert.deepEqual((await readdir(root)).sort(), ['candidate', 'old', 'task.json'])
})
test('wrong business values list contributing steps without updating a healthy schema or exposing values', async (t) => {
  const { state, out, root, run } = await fixture(t)
  state.wrong = true
  const result = await run()
  assert.equal(result.status, 'drift')
  assert.deepEqual(result.diagnosis.cases[0].contributors, ['names', 'labels'])
  assert.deepEqual(result.diagnosis.cases[0].fields, ['label'])
  assert.deepEqual(result.diagnosis.interrupted, [])
  assert.doesNotMatch(JSON.stringify(result), /never display|copper|红铜/)
  await assert.rejects(run({}, out), /REFRESH_REVIEW_RESULT/)
  assert.deepEqual((await readdir(root)).sort(), ['old', 'task.json'])
})
test('source held-out failure preserves the original and does not publish a candidate', async (t) => {
  const { state, out, run, root } = await fixture(t)
  state.upgrade = true
  state.heldOut = true
  await assert.rejects(run({}, out), /JSON_HOLDOUT/)
  assert.deepEqual((await readdir(root)).sort(), ['old', 'task.json'])
  state.upgrade = false
  assert.equal((await run()).status, 'healthy')
})
test('revision, destination, grants and handoffs are preflighted before any sample request', async (t) => {
  const { run, old, file, task, log } = await fixture(t)
  await assert.rejects(run({ pin: undefined }), /REQUIRES_PIN/)
  await assert.rejects(run({ pin: '0'.repeat(64) }), /REVISION_CHANGED/)
  await assert.rejects(run({ allowWrite: ['names'] }), /READ_ONLY/)
  await assert.rejects(run({ allowOrigin: [] }), /grants/)
  await assert.rejects(run({}, join(old, 'tools', 'new')), /OVERLAP/)
  await assert.rejects(run({}, file), /DESTINATION_EXISTS/)
  task.sources[1].from = ['input.zone']
  await writeFile(file, JSON.stringify(task))
  await assert.rejects(run(), /REFRESH_SCOPE/)
  task.sources[1].from = ['names.item']
  task.sources[0].url += '/elsewhere'
  await writeFile(file, JSON.stringify(task))
  await assert.rejects(run(), /REFRESH_SOURCE/)
  assert.deepEqual(log, [])
})
