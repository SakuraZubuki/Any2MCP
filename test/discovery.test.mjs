import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { generate } from '../dist/generate/index.js'
import { refresh } from '../dist/generate/refresh.js'
import { learnDataset } from '../dist/dataset/index.js'
import { learned, saveTool } from '../dist/capability.js'
import { withClient, call } from '../dist/client.js'

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-automatic-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tools = join(dir, 'tools'),
    dest = join(dir, 'bundle'),
    file = join(dir, 'task.json')
  const files = []
  for (const [name, body] of [
    ['route', 'id,lot\nA,004\nB,005\nC,006\nD,007'],
    ['shelf', 'id,shelf\n004,Blue\n005,Red\n006,Orange\n007,Green'],
    ['quantity', 'id,count\nA,1\nB,0\nC,3\nD,10'],
  ]) {
    const path = join(dir, name + '.csv')
    files.push(path)
    await writeFile(path, body)
    const { contract } = await learnDataset(path, name)
    await saveTool(tools, learned({ name, origin: 'file:dataset', path: '/' + name, contract }))
  }
  const task = {
    version: 1,
    name: 'find_shelf',
    sources: 'granted',
    examples: [
      ['A', 'Blue'],
      ['B', 'Red'],
      ['C', 'Orange'],
    ].map(([code, color]) => ({ input: { code }, output: { color } })),
  }
  await writeFile(file, JSON.stringify(task))
  const policy = {
    allowOrigin: [],
    allowWrite: [],
    allowDataset: files,
    discover: true,
    confirmSamples: true,
  }
  return {
    dir,
    tools,
    dest,
    file,
    files,
    task,
    policy,
    run: (o = {}) => generate(file, tools, dest, { ...policy, ...o }),
  }
}
test('discover an unlabelled two-file pipeline and export separate roles without unused file grants', async (t) => {
  const { dest, files, run, policy, file } = await setup(t)
  const report = await run()
  assert.equal(report.pool.length, 3)
  assert.equal(report.discarded, 1)
  assert.deepEqual(
    report.plan.steps.map((s) => s.tool),
    ['route', 'shelf'],
  )
  assert.equal(report.mode, 'team')
  assert.equal(Object.keys(report.roles).length, 2)
  const config = JSON.parse(await readFile(join(dest, 'mcp.json'), 'utf8')).mcpServers.any2mcp
  assert.ok(!config.args.includes(files[2]))
  assert.deepEqual((await readdir(join(dest, 'tools'))).sort(), ['route.json', 'shelf.json'])
  const approved = { ...policy, allowDataset: files.slice(0, 2), pin: report.pin }
  const data = await withClient(
    join(dest, 'tools'),
    { ...approved, team: join(dest, 'find_shelf.json') },
    (c) => call(c, 'find_shelf', { code: 'D' }),
  )
  assert.deepEqual(data, { color: 'Green' })
  const result = await refresh(file, dest, approved)
  assert.equal(result.status, 'healthy')
  assert.deepEqual(result.diagnosis.cases[0].completed, ['route', 'shelf'])
})
test('catalog discovery requires both flags, respects exact names and refuses a missing second grant', async (t) => {
  const { files, run } = await setup(t)
  await assert.rejects(run({ discover: false }), /DISCOVERY_REQUIRES_CONSENT/)
  await assert.rejects(run({ confirmSamples: false }), /READ_ONLY_BASE/)
  await assert.rejects(run({ allowWrite: ['write'] }), /READ_ONLY_BASE/)
  await assert.rejects(run({ allowDataset: [] }), /DISCOVERY_SIZE/)
  await assert.rejects(run({ allowDataset: files.slice(0, 1) }), /NO_MATCH/)
  await assert.rejects(run({ only: ['route'] }), /NO_MATCH/)
  const result = await run({ only: ['route', 'shelf'] })
  assert.equal(result.pool.length, 2)
  assert.equal(result.discarded, 0)
})
test('two equal candidates stop automatic discovery even if their held-out outputs differ', async (t) => {
  const { file, task, run, tools, files, dir, dest } = await setup(t)
  const path = join(dir, 'alternative.csv')
  await writeFile(path, 'id,shelf\n004,Blue\n005,Red\n006,Black')
  const { name, contract } = await learnDataset(path, 'other')
  await saveTool(tools, learned({ name, origin: 'file:dataset', path: '/' + name, contract }))
  await writeFile(file, JSON.stringify({ ...task, maxSteps: 2 }))
  await assert.rejects(run({ allowDataset: [...files, path] }), /AMBIGUOUS/)
  await assert.rejects(readdir(dest), { code: 'ENOENT' })
})
