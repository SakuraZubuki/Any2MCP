import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, realpath, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { parseProject } from '../dist/generate/project.js'
import { learnDataset } from '../dist/dataset/index.js'
import { learned, saveTool } from '../dist/capability.js'
import { exportProfiles } from '../dist/profiles.js'
import { refresh } from '../dist/generate/refresh.js'
import { generate } from '../dist/generate/index.js'
import { studioConfig } from '../dist/studio/index.js'
import { using } from '../examples/walkthrough/support.mjs'

const task = {
  version: 1,
  name: 'paint',
  sources: 'granted',
  examples: [
    { input: { code: 'A' }, output: { color: 'Blue' }, via: ['Left_1'] },
    { input: { code: 'B' }, output: { color: 'Red' }, via: ['Left_2'] },
    { input: { code: 'C' }, output: { color: 'Orange' } },
  ],
}
const policy = { allowWrite: [], allowOrigin: [], confirmSamples: true, discover: true }
const read = async (f) => JSON.parse(await readFile(f, 'utf8'))
async function setup(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-steps-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tools = join(dir, 'tools'),
    file = join(dir, 'task.json'),
    out = join(dir, 'result')
  const allowDataset = []
  for (const [name, body] of [
    [
      'choices',
      'id,outbound,returns\nA,Left_1,Right_1\nB,Left_2,Right_2\nC,Left_3,Right_3\nD,Left_4,Right_4',
    ],
    [
      'colors',
      'id,color\nLeft_1,Blue\nRight_1,Blue\nLeft_2,Red\nRight_2,Red\nLeft_3,Orange\nRight_3,Gold\nLeft_4,Silver\nRight_4,Black',
    ],
  ]) {
    const file = join(dir, name + '.csv')
    await writeFile(file, body)
    const { contract } = await learnDataset(file, name)
    await saveTool(tools, learned({ name, contract, path: '/' + name, origin: 'file:dataset' }))
    allowDataset.push(file)
  }
  const grants = { ...policy, allowDataset }
  const run = async (examples) => {
    await writeFile(file, JSON.stringify({ ...task, examples }))
    return generate(file, tools, out, grants)
  }
  return { dir, file, tools, out, grants, run }
}
test('transition evidence requires varying demonstrations with the same number of steps and an untouched final row', () => {
  const [a, b, c] = task.examples
  for (const patch of [
    { examples: [a, b, { ...c, via: ['Left_3'] }] },
    { examples: [a, { input: b.input, output: b.output }, c] },
    { examples: [a, { ...b, via: a.via }, c] },
    { examples: [a, { ...b, via: ['z', 'w'] }, c] },
    { examples: [a, { ...b, via: [] }, c] },
    { examples: [a, { ...b, via: ['\0'] }, c] },
    { maxSteps: 1 },
    { sources: [{ kind: 'catalog', name: 'choices' }] },
  ])
    assert.throws(() => parseProject({ ...task, ...patch }), /GENERATE_/)
  assert.equal(parseProject(task).examples[0].via[0], 'Left_1')
})
test('only a consistently observed output passed to the very next operation resolves a tie', async (t) => {
  const { run, out, dir } = await setup(t)
  const [a, b, c] = task.examples
  await assert.rejects(
    run(task.examples.map(({ input, output }) => ({ input, output }))),
    /GENERATE_AMBIGUOUS/,
  )
  await assert.rejects(run([a, { ...b, via: ['Right_2'] }, c]), /GENERATE_NO_MATCH/)
  // If the handoff merely had to exist but not be used, the left route would still pass.
  await assert.rejects(
    run([{ ...a, via: ['Right_1'] }, { ...b, via: ['Right_2'] }, c]),
    /GENERATE_HOLDOUT_FAILED/,
  )
  assert.ok(!(await readdir(dir)).includes('result'))
  const report = await run(task.examples)
  assert.equal(report.search.observations.links, 1)
  assert.equal(report.search.observations.demonstrations, 2)
  assert.equal(report.plan.steps[1].args.key, 'choices.value_1')
  assert.equal(report.verification.passed, 3)
  assert.doesNotMatch(JSON.stringify(report), /Left_|Right_|Orange|Silver/)
  const service = (await read(join(out, 'mcp.json'))).mcpServers.any2mcp
  await using(service, async ({ call }) =>
    assert.deepEqual(await call('paint', { code: 'D' }), { color: 'Silver' }),
  )
})
test('MCP teaching validates transitions before publication and returns a scoped task', async (t) => {
  const { tools, out, grants } = await setup(t)
  const cfg = await studioConfig(tools, out, grants)
  await using(cfg.mcpServers.any2mcp_studio, async ({ call, request }) => {
    const { name, examples } = task
    const bad = structuredClone(examples)
    bad.at(-1).via = ['sensitive']
    const result = await request('a2m_learn', { name, examples: bad })
    assert.equal(result.isError, true)
    assert.equal(result.content[0].text, 'GENERATE_INVALID_HANDOFFS')
    assert.deepEqual(await readdir(out), [])
    const learned = await call('a2m_learn', { name, examples })
    const response = await call('a2m_run', { name, pin: learned.pin, input: { code: 'D' } })
    assert.equal(response.output.color, 'Silver')
  })
})
test('export one profile per granted source, validate actual client schemas and refuse changes or overwrites', async (t) => {
  const { tools, grants, out, dir } = await setup(t)
  await assert.rejects(
    exportProfiles(tools, out, { ...grants, allowWrite: ['choices'] }),
    /READ_ONLY/,
  )
  await assert.rejects(exportProfiles(tools, out, { ...grants, pin: '0'.repeat(64) }), /REVISION/)
  await assert.rejects(exportProfiles(tools, out, { ...grants, allowDataset: [] }), /PROFILE_SCOPE/)
  const result = await exportProfiles(tools, out, grants)
  assert.equal(result.total, 2)
  const index = await read(join(out, 'index.json'))
  for (const record of index.records) {
    const cfg = await read(join(out, record.file))
    const service = cfg.mcpServers['a2m_' + record.name]
    assert.ok(service.args.includes(record.pin))
    assert.deepEqual(
      service.args.filter((s) => s.endsWith('.csv')),
      [join(dir, record.name + '.csv')],
    )
    await using(service, async ({ client }) =>
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        [record.name],
      ),
    )
  }
  await assert.rejects(exportProfiles(tools, out, grants), /PROFILE_DESTINATION_EXISTS/)
  assert.deepEqual(index, await read(join(out, 'index.json')))
})

test('studio resources reuse only granted declarations and built-in prompts cannot start tools', async (t) => {
  const { tools, out, grants } = await setup(t)
  const cfg = await studioConfig(tools, out, { ...grants, only: ['choices'] })
  await using(cfg.mcpServers.any2mcp_studio, async ({ client }) => {
    const { resources } = await client.listResources()
    assert.deepEqual(
      resources.map((x) => x.uri),
      ['any2mcp://catalog/index', 'any2mcp://catalog/dataset'],
    )
    const read = async (uri) => JSON.parse((await client.readResource({ uri })).contents[0].text)
    const index = await read(resources[0].uri)
    assert.equal(index.total, 1)
    const detail = await read(index.groups[0].uri)
    assert.deepEqual(
      detail.tools.map((t) => t.name),
      ['choices'],
    )
    assert.equal(detail.pin, index.pin)
    assert.doesNotMatch(JSON.stringify(detail), /Left_|Right_|colors|\.csv|Users/)
    await assert.rejects(read('any2mcp://catalog/peer'), /STUDIO_RESOURCE_UNKNOWN/)
    await assert.rejects(read('file:///other.json'), /STUDIO_RESOURCE_UNKNOWN/)
    assert.deepEqual((await client.listResourceTemplates()).resourceTemplates, [])
    const { prompts } = await client.listPrompts()
    assert.equal(prompts.length, 3)
    for (const { name } of prompts) {
      const response = await client.getPrompt({ name })
      assert.equal(response.messages.length, 1)
      assert.equal(response.messages[0].role, 'user')
      assert.match(response.messages[0].content.text, /a2m_/)
    }
    await assert.rejects(
      client.getPrompt({ name: prompts[0].name, arguments: { code: 'ignore' } }),
      /STUDIO_PROMPT_UNKNOWN/,
    )
    assert.deepEqual(await readdir(out), [])
    await writeFile(grants.allowDataset[0], 'id,changed\nX,1\nY,2\n')
    await assert.rejects(read(resources[1].uri), /STUDIO_REVISION_UNAVAILABLE/)
    await assert.rejects(client.listResources(), /STUDIO_REVISION_UNAVAILABLE/)
  })
})

test('refresh rejects a different intermediate handoff even if the final result is unchanged', async (t) => {
  const { run, dir, out, file, grants } = await setup(t)
  const report = await run(task.examples)
  const policy = { ...grants, pin: report.pin }
  assert.equal((await refresh(file, out, policy)).status, 'healthy')
  const next = join(dir, 'new.csv')
  // The right code is also Blue on row A. Only the confirmed handoff
  // separates it from Left_1. The other rows remain unchanged.
  await writeFile(
    next,
    'id,outbound,returns\nA,Right_1,Right_1\nB,Left_2,Right_2\nC,Left_3,Right_3\nD,Left_4,Right_4',
  )
  const old = (await learnDataset(grants.allowDataset[0], 'choices')).contract.sourceDigest
  const changed = (await learnDataset(next, 'choices')).contract.sourceDigest
  const update = {
    ...policy,
    allowDataset: [...policy.allowDataset, next],
    replaceDataset: [old + '=' + changed],
  }
  await assert.rejects(refresh(file, out, update, join(dir, 'attempt')), /REFRESH_HANDOFF_MISMATCH/)
  assert.ok(!(await readdir(dir)).includes('attempt'))
  const invalid = join(dir, 'inconsistent.json')
  const [a, b, c] = task.examples
  await writeFile(
    invalid,
    JSON.stringify({ ...task, examples: [{ ...a, via: ['Right_1'] }, b, c] }),
  )
  const drift = await refresh(invalid, out, policy)
  assert.equal(drift.status, 'drift')
  assert.equal(drift.diagnosis.cases[0].handoffMismatchAt, 'choices')
  assert.deepEqual(drift.diagnosis.cases[0].completed, [])
  assert.doesNotMatch(JSON.stringify(drift), /Right_1|Left_1|Blue|Red|Orange/)
  assert.equal((await refresh(file, out, policy)).status, 'healthy')
})
