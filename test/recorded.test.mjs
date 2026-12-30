import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, symlink, stat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { learned, saveTool } from '../dist/capability.js'
import { learnDataset } from '../dist/dataset/index.js'
import { teacherConfig } from '../dist/trace/index.js'
import { refresh } from '../dist/generate/refresh.js'
import { using } from '../examples/walkthrough/support.mjs'
const before = 'id,name,count\nA,Atlas,11\nB,Board,12\nC,Clay,13\n'
const next = 'count,id,name\n11,A,Atlas\n12,B,Board\n13,C,Clay\n14,D,Drum\n'
const digest = (s) => createHash('sha256').update(s).digest('hex')
const read = async (p) => JSON.parse(await readFile(p, 'utf8'))
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-rotation-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'tools'),
    home = join(root, 'tasks'),
    first = join(root, 'initial.csv'),
    second = join(root, 'next.csv')
  await writeFile(first, before)
  await saveTool(
    dir,
    learned({ ...(await learnDataset(first, 'items')), origin: 'file:dataset', path: '/items' }),
  )
  const policy = { allowOrigin: [], allowWrite: [], confirmSamples: true, allowDataset: [first] }
  const config = async (keepExamples) =>
    (await teacherConfig(dir, home, { ...policy, keepExamples })).mcpServers.any2mcp_teacher
  const teach = async (name, keepExamples) =>
    using(await config(keepExamples), async ({ call }) => {
      for (const code of ['A', 'B']) {
        await call('a2m_begin', { input: { code } })
        const { output } = await call('a2m_step', { tool: 'items', input: { key: code } })
        await call('a2m_finish', { output: { quantity: output.value_2 } })
      }
      await call('a2m_preview', {})
      return call('a2m_publish', {
        name,
        holdout: { input: { code: 'C' }, output: { quantity: '13' } },
      })
    })
  return { root, home, first, second, policy, teach }
}
test('review cases are a startup opt-in, external to the bundle, without intermediates and never overwrite another file', async (t) => {
  const { root, home, teach } = await setup(t)
  assert.equal((await teach('plain', false)).exampleFile, undefined)
  assert.deepEqual(await readdir(home), ['plain'])
  const guard = join(root, 'unrelated.txt')
  await writeFile(guard, 'keep')
  await symlink(guard, join(home, 'claimed.examples.json'))
  await assert.rejects(teach('claimed', true), /TRACE_EXAMPLES_SAVE/)
  assert.equal(await readFile(guard, 'utf8'), 'keep')
  assert.deepEqual((await readdir(home)).sort(), ['claimed.examples.json', 'plain'])
})
test('recorded maintenance follows named columns, denies silent schema changes and scopes a new consumer to just its own snapshot', async (t) => {
  const { root, home, first, second, policy, teach } = await setup(t)
  const task = await teach('count_items', true)
  assert.equal(task.exampleFile, 'count_items.examples.json')
  const file = join(home, task.exampleFile)
  const review = await read(file)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(review.examples.at(-1), { input: { code: 'C' }, output: { quantity: '13' } })
  assert.doesNotMatch(JSON.stringify(review), /Atlas|Board|Clay/)
  const bundle = join(home, task.name),
    out = join(root, 'output')
  const run = async (body, params = {}) => {
    await writeFile(second, body)
    return refresh(
      file,
      bundle,
      {
        ...policy,
        recorded: true,
        pin: task.pin,
        allowDataset: [first, second],
        replaceDataset: [digest(before) + '=' + digest(body)],
        allowColumnReorder: true,
        ...params,
      },
      out,
    )
  }
  await assert.rejects(run(next, { recorded: false }), /REFRESH_READ_ONLY/)
  await assert.rejects(run(next, { allowColumnReorder: false }), /REFRESH_SNAPSHOT_COLUMNS/)
  await assert.rejects(run(next.replace('name', 'new_name')), /REFRESH_SNAPSHOT_COLUMNS/)
  await assert.rejects(run(next.replace('13,C', '99,C')), /REFRESH_REVIEW_RESULT/)
  await assert.rejects(run(next, { pin: '0'.repeat(64) }), /REVISION_CHANGED/)
  assert.ok(!(await readdir(root)).includes('output'))
  const changed = await run(next)
  assert.equal(changed.verification.passed, 3)
  assert.notEqual(changed.pin, task.pin)
  assert.deepEqual(changed.maintenance.impact[0].consumers, [
    { name: task.name, outputs: ['quantity'], steps: ['step1'] },
  ])
  assert.deepEqual((await read(join(out, 'tools/items.json'))).contract.selected, [3, 1])
  const service = (await read(join(out, 'mcp.json'))).mcpServers.any2mcp
  assert.ok(!service.args.includes(first) && service.args.includes(second))
  await using(service, async ({ call }) =>
    assert.deepEqual(await call(task.name, { code: 'D' }), { quantity: '14' }),
  )
  await assert.rejects(run(next), /DESTINATION_EXISTS/)
})
