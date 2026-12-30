import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { cases, gallery, learnOriginal } from '../examples/repair/gallery.mjs'
import { learned, loadTools, saveTool } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'
import { call, withClient } from '../dist/client.js'
import { compareTools, promoteTools } from '../dist/maintenance/index.js'
import { repairTools } from '../dist/repair/index.js'

const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
const business = /R-17|R-25|R-53|Moonlit Bay|Amber Lake|West Court|East Wing|Spring Letter/
const contents = async (dir) =>
  Promise.all((await readdir(dir)).sort().map((file) => readFile(join(dir, file), 'utf8')))

async function fixture(t) {
  const app = await gallery()
  t.after(app.close)
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-repair-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const current = join(root, 'current')
  const candidate = join(root, 'candidate')
  await learnOriginal(app.origin, current)
  const generic = { name: 'text', min: 1, max: 256 }
  await saveTool(
    current,
    learned({
      name: 'untouched',
      origin: app.origin,
      path: '/not_approved',
      contract: { provider: 'openapi', inputs: [generic], outputs: [generic] },
    }),
  )
  app.requests.length = 0
  app.state.modern = true
  const request = cases(app.origin)
  const policy = { allowOrigin: [app.origin], only: ['lookup_work', 'find_works'], allowWrite: [] }
  return { app, request, policy, root, current, candidate }
}

test(
  'repair CLI keeps public schemas and a complete immutable snapshot, then independent MCP calls and a reviewed promotion work',
  { timeout: 90000 },
  async (t) => {
    const { app, request, policy, root, current, candidate } = await fixture(t)
    const before = await contents(current)
    const file = join(root, 'examples.json')
    await writeFile(file, JSON.stringify(request))
    const args = [
      'repair',
      file,
      '--tools',
      current,
      '--out',
      candidate,
      '--allow-origin',
      app.origin,
    ]
    await assert.rejects(cli(...args), /REPAIR_AUTHORIZATION/)
    assert.deepEqual(app.requests, [])
    const report = await cli(...args, '--only', 'lookup_work', '--only', 'find_works')
    assert.equal(report.authorization, 'none')
    assert.deepEqual(report.summary, { checked: 2, repaired: 2, preserved: 1 })
    assert.deepEqual(
      report.tools.map((r) => r.changes),
      [
        { caption: true, headings: 3 },
        { caption: true, headings: 3, labels: 1, button: true, form: true },
      ],
    )
    assert.ok(report.tools.every((r) => r.verified === 3 && r.training === 2 && r.heldOut === 1))
    assert.doesNotMatch(JSON.stringify(report), business)
    assert.doesNotMatch(JSON.stringify(report), /Catalogue number|Show results/)
    assert.doesNotMatch((await contents(candidate)).join(''), business)
    assert.deepEqual(await contents(current), before)
    const old = await loadTools(current),
      next = await loadTools(candidate)
    assert.deepEqual(
      old.map((t) => t.name),
      next.map((t) => t.name),
    )
    assert.deepEqual(authorizedTools(next, { allowWrite: [], allowOrigin: [] }), [])
    for (const item of old) {
      const revised = next.find((t) => t.name === item.name)
      if (item.name === 'untouched') assert.deepEqual(revised, item)
      else {
        assert.notEqual(revised.evidence.fingerprint, item.evidence.fingerprint)
        for (const key of ['inputs', 'outputs', 'columns', 'action', 'key'])
          assert.deepEqual(item.contract[key], revised.contract[key])
        assert.deepEqual(revised.contract.headings, ['Catalogue number', 'Work', 'Location'])
      }
    }
    assert.equal(app.requests.filter(([, url]) => url === '/results?q=R-').length, 1)
    assert.ok(
      app.requests.every(([method, url]) => method === 'GET' && !url.includes('/not_approved')),
    )
    await withClient(candidate, policy, async (client) => {
      const match = await call(client, 'find_works', { q: '53' })
      assert.equal(match.count, '1')
      assert.deepEqual(JSON.parse(match.rows), [request.tools[0].examples.at(-1).output])
      assert.deepEqual(
        await call(client, 'lookup_work', { code: 'R-53' }),
        JSON.parse(match.rows)[0],
      )
      assert.equal((await call(client, 'find_works', { q: 'nothing' })).rows, '[]')
    })
    const diff = await compareTools(current, candidate)
    assert.deepEqual(diff.summary, { added: 0, removed: 0, changed: 2, unchanged: 1 })
    assert.ok(
      diff.tools
        .filter((t) => t.status === 'changed')
        .every((t) => t.risks.includes('UI_CHANGED') && t.compatibility === 'review'),
    )
    assert.doesNotMatch(JSON.stringify(diff), business)
    const release = join(root, 'reviewed')
    const record = await promoteTools(current, candidate, diff.review, release)
    assert.equal(record.authorization, 'none')
    assert.deepEqual(await loadTools(release), next)
    assert.deepEqual(await loadTools(join(release, record.rollbackDirectory)), old)
    assert.deepEqual(await contents(current), before)
  },
)

test('preflight checks the entire request, complete outputs, explicit scope, targets and publication path before browser access', async (t) => {
  const { app, request, policy, root, current, candidate } = await fixture(t)
  const before = await contents(current)
  const reject = async (fn, code, scope = policy, out = candidate) => {
    const data = structuredClone(request)
    fn(data)
    await assert.rejects(repairTools(current, data, out, scope), { message: 'REPAIR_' + code })
  }
  for (const changes of [
    { only: [] },
    { only: ['lookup_work'] },
    { allowOrigin: [] },
    { allowWrite: ['lookup_work'] },
  ]) {
    await reject(() => {}, 'AUTHORIZATION', { ...policy, ...changes })
  }
  for (const url of [
    'http://127.0.0.1:4181/find',
    app.origin + '/other',
    app.origin + '/find?q=R-17',
  ]) {
    await reject((d) => (d.tools[1].url = url), 'TARGET_CHANGED')
  }
  await reject((d) => (d.tools[1].name = 'untouched'), 'UNSUPPORTED_TOOL', {
    ...policy,
    only: ['lookup_work', 'untouched'],
  })
  await reject((d) => d.tools[0].examples.pop(), 'INVALID_REQUEST')
  await reject((d) => delete d.tools[1].examples[1].output.rows, 'INCOMPLETE_EVIDENCE')
  await reject((d) => (d.tools[1].examples[2].output.count = '2'), 'INCOMPLETE_EVIDENCE')
  await reject((d) => (d.tools[0].examples[1] = d.tools[0].examples[0]), 'INCOMPLETE_EVIDENCE')
  await reject((d) => (d.tools[0].examples[2].output.code = 'R-17'), 'INCOMPLETE_EVIDENCE')
  await reject(() => {}, 'OUTPUT_EXISTS', policy, root)
  await reject(() => {}, 'OUTPUT_OVERLAPS_SOURCE', policy, join(current, 'nested'))
  assert.deepEqual(app.requests, [])
  assert.deepEqual(await readdir(root), ['current'])
  assert.deepEqual(await contents(current), before)
})

test(
  'wrong held-out data, ambiguous layouts or evidence, changed form targets and healthy content drift never publish',
  { timeout: 90000 },
  async (t) => {
    const { app, request, policy, root, current, candidate } = await fixture(t)
    const before = await contents(current)
    async function rejected(index, render, code, modify = () => {}) {
      app.state.render = render
      const task = structuredClone(request.tools[index])
      modify(task)
      await assert.rejects(repairTools(current, { tools: [task] }, candidate, policy), {
        message: 'REPAIR_' + code,
      })
      assert.deepEqual(await readdir(root), ['current'])
    }
    await rejected(0, (body) => body + body, 'AMBIGUOUS')
    await rejected(1, (body) => body + body, 'AMBIGUOUS')
    await rejected(0, (body) => body.replace('<th>Location</th>', '<th>Work</th>'), 'AMBIGUOUS')
    await rejected(
      0,
      (body) => body,
      'AMBIGUOUS',
      (task) => {
        for (const e of task.examples) e.output.room = e.output.title
      },
    )
    await rejected(0, (body) => body.replace('<th>Work</th>', '<th>Room</th>'), 'FIELD_MOVED')
    await rejected(
      1,
      (body) => body.replace('action="/results"', 'action="/other"'),
      'TARGET_CHANGED',
    )
    await rejected(
      1,
      (body) => body.replace('maxlength="40"', 'maxlength="37"'),
      'STRUCTURE_CHANGED',
    )
    await rejected(
      1,
      (body) => body.replace('action="/results"', 'action="http://127.0.0.1:4321/other"'),
      'TARGET_CHANGED',
    )
    assert.ok(
      app.requests.every(([, url]) => !url.includes('/other') && !url.startsWith('/results')),
    )
    await rejected(
      0,
      (body) => body.replace('Amber Lake', 'Changed private data'),
      'VALUE_MISMATCH',
    )
    await rejected(
      1,
      (body, url) =>
        url.searchParams.get('q') === 'R-'
          ? body.replace('West Court', 'Changed private data')
          : body,
      'VALUE_MISMATCH',
    )
    app.state.modern = false
    await rejected(0, (body) => body.replace('Moonlit Bay', 'Different value'), 'VALUE_MISMATCH')
    await rejected(0, (body) => body, 'NOT_NEEDED')
    assert.deepEqual(await contents(current), before)
  },
)

test(
  'a late failure in a multi-tool repair leaves no partial catalog',
  { timeout: 60000 },
  async (t) => {
    const { app, request, policy, root, current, candidate } = await fixture(t)
    const before = await contents(current)
    app.state.render = (body, url) =>
      url.pathname === '/find' ? body.replace('action="/results"', 'action="/different"') : body
    await assert.rejects(repairTools(current, request, candidate, policy), {
      message: 'REPAIR_TARGET_CHANGED',
    })
    assert.deepEqual(await readdir(root), ['current'])
    assert.deepEqual(await contents(current), before)
    assert.ok(app.requests.some(([, url]) => url === '/collection'))
    assert.ok(!app.requests.some(([, url]) => url.includes('different')))
  },
)
