import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { sdl, timetable } from '../examples/graphql/service.mjs'
import { generate } from '../dist/generate/index.js'
import { parseProject } from '../dist/generate/project.js'
import { infer } from '../dist/generate/infer.js'
import { runtimeFor } from '../dist/server.js'
import { learned, saveTool } from '../dist/capability.js'
import { call } from '../dist/client.js'

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-project-'))
  const task = join(root, 'task.json'),
    bundle = join(root, 'result'),
    tools = join(root, 'catalog')
  const app = await timetable()
  t.after(async () => {
    app.close()
    await rm(root, { recursive: true, force: true })
  })
  const project = {
    version: 1,
    name: 'platform',
    sources: ['directions', 'trip', 'routes'].map((operation) => ({
      kind: 'graphql',
      name: 'graphql_' + operation,
      url: app.url,
      sdl,
      operation,
    })),
    examples: [
      ['T1', '海港 · 3 号站台'],
      ['T2', '白沙 · 2 号站台'],
      ['T3', '竹林 · 5 号站台'],
    ].map(([id, where]) => ({ input: { id }, output: { where } })),
  }
  const policy = { allowOrigin: [app.origin], allowWrite: [], confirmSamples: true }
  async function run(patch = {}, grants = {}) {
    await writeFile(task, JSON.stringify({ ...project, ...patch }))
    return generate(task, tools, bundle, { ...policy, ...grants })
  }
  return { app, project, policy, root, tools, bundle, run }
}
test('inline GraphQL operations become one pinned tool with minimal scope, independent of launch directory', async (t) => {
  const { run, bundle, app, policy } = await sandbox(t)
  const result = await run()
  assert.equal(result.mode, 'workflow')
  assert.equal(result.discarded, 1)
  assert.equal(result.verification.passed, 3)
  assert.equal(result.plan.steps[1].args.station, 'graphql_trip.start_station')
  const json = await readFile(join(bundle, 'mcp.json'), 'utf8')
  assert.ok(!json.includes('graphql_routes'))
  assert.ok(json.includes(result.pin))
  assert.equal((await readdir(join(bundle, 'tools'))).length, 2)
  assert.doesNotMatch(JSON.stringify(result), /白沙|海港|竹林/)
  const client = new Client({ name: 'generated-test', version: '1' })
  try {
    await client.connect(
      new StdioClientTransport({ ...JSON.parse(json).mcpServers.any2mcp, cwd: tmpdir() }),
    )
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['platform'],
    )
    assert.deepEqual(await call(client, 'platform', { id: 'T2' }), { where: '白沙 · 2 号站台' })
  } finally {
    await client.close()
  }
  const before = app.requests.length
  await assert.rejects(run(), /DESTINATION_EXISTS/)
  const f = join(bundle, 'platform.json')
  const graph = JSON.parse(await readFile(f, 'utf8'))
  graph.steps[1].args.station = 'graphql_trip.title'
  await writeFile(f, JSON.stringify(graph))
  await assert.rejects(
    runtimeFor(join(bundle, 'tools'), { ...policy, workflow: [f], pin: result.pin }),
    /REVISION_CHANGED/,
  )
  assert.equal(app.requests.length, before)
})
test('no partial publication on bad grants, call limit, held-out mismatch or blocked handoff', async (t) => {
  const { run, root, project, app } = await sandbox(t)
  const [s] = project.sources
  await assert.rejects(run({}, { allowOrigin: [] }), /ORIGIN_REQUIRED/)
  await assert.rejects(run({}, { confirmSamples: false }), /READ_ONLY_BASE/)
  await assert.rejects(run({}, { allowWrite: ['platform'] }), /READ_ONLY_BASE/)
  await assert.rejects(
    run({ sources: [{ kind: 'widget', url: app.url, examples: {}, name: 'widget' }, s] }),
    /CONFIRM_WIDGET/,
  )
  await assert.rejects(
    run({ sources: [{ kind: 'json', url: app.url, examples: {}, name: 'reader' }, s] }),
    /CONFIRM_READ/,
  )
  await assert.rejects(run({ sources: [{ ...s, from: ['input.other'] }] }), /INVALID_FLOW/)
  assert.equal(app.requests.length, 0)
  await assert.rejects(run({ maxCalls: 1 }), /CALL_LIMIT/)
  assert.equal(app.requests.length, 1)
  await assert.rejects(
    run({ sources: [{ ...s, from: ['input.id'] }, project.sources[1]] }),
    /NO_MATCH/,
  )
  project.examples.at(-1).output.where = 'never reveal this value'
  await assert.rejects(run(), { message: 'GENERATE_HOLDOUT_FAILED' })
  assert.deepEqual(await readdir(root), ['task.json'])
})
test('catalog actions never participate in inference, even with an approved origin', async (t) => {
  const { run, tools, app } = await sandbox(t)
  await saveTool(
    tools,
    learned({
      origin: app.origin,
      path: '/form',
      name: 'put_item',
      contract: {
        provider: 'form',
        form: 'Test',
        button: 'Save',
        output: 'Done',
        inputs: [{ name: 'id', min: 1, max: 60 }],
        method: 'post',
        action: '/submit',
        match: 'id',
        labels: ['Item'],
      },
    }),
  )
  await assert.rejects(run({ sources: [{ kind: 'catalog', name: 'put_item' }] }), /WRITE_FORBIDDEN/)
  assert.equal(app.requests.length, 0)
})
test('project validation requires varied training columns, unique inputs and strict named fields', async (t) => {
  const { project } = await sandbox(t)
  const [a, b] = project.examples
  for (const patch of [
    { name: 'report' },
    { name: 'mcp' },
    { name: 'input' },
    { maxSteps: 5 },
    { maxCalls: 513 },
    { sources: [project.sources[0], project.sources[0]] },
    { examples: [a, b, a] },
    { examples: [a, b, { ...b, output: { typo: 'bad' } }] },
    { examples: [a, { ...b, output: a.output }, project.examples[2]] },
    { examples: [a, b, { ...b, input: { token: 'sensitive' } }] },
    { sources: [{ ...project.sources[0], url: 'https://example.org/query' }] },
  ])
    assert.throws(() => parseProject({ ...project, ...patch }), /GENERATE_/)
})
function peer(ops) {
  const tools = Object.keys(ops).map((name) => ({
    name,
    contract: { provider: 'fake' },
    evidence: { fingerprint: name },
  }))
  const schema = {
    type: 'object',
    properties: { text: { type: 'string', minLength: 1, maxLength: 64 } },
    required: ['text'],
  }
  const listing = tools.map((t) => ({
    name: t.name,
    inputSchema: schema,
    outputSchema: schema,
    annotations: { readOnlyHint: true, destructiveHint: false },
    _meta: { 'any2mcp.dev/provider': 'fake', 'any2mcp.dev/fingerprint': t.name },
  }))
  const client = {
    listTools: async () => ({ tools: structuredClone(listing) }),
    callTool: async ({ name, arguments: args }) => ({
      structuredContent: { text: ops[name](args.text) },
    }),
  }
  const sources = tools.map(({ name }) => ({ kind: 'catalog', name }))
  const run = (training, patch = {}) =>
    infer(
      client,
      { version: 1, name: 'processing', training, sources, maxSteps: 3, maxCalls: 128, ...patch },
      tools,
    )
  return { client, run, listing }
}
test('independent output branches commute and a shared predecessor runs just once per example', async () => {
  const f = peer({
    clean: (s) => s.trim(),
    upper: (s) => s.toUpperCase(),
    count: (s) => String(s.length),
  })
  const training = [' abc ', ' de '].map((s) => ({
    input: { raw: s },
    output: { label: s.trim().toUpperCase(), size: String(s.trim().length) },
  }))
  const { workflow, stats } = await f.run(training, {
    sources: [
      { name: 'clean', from: ['input.raw'] },
      { name: 'upper', from: ['clean.text'] },
      { name: 'count', from: ['clean.text'] },
    ],
  })
  assert.equal(stats.depth, 3)
  assert.equal(stats.calls, 6)
  assert.deepEqual(workflow.outputs, { label: 'upper.text', size: 'count.text' })
})
test('equal shortest explanations stay ambiguous and a changed tool snapshot aborts before invocation', async () => {
  const f = peer({ first: (s) => s.toUpperCase(), second: (s) => s.toUpperCase() })
  const training = ['a', 'b'].map((raw) => ({
    input: { raw },
    output: { label: raw.toUpperCase() },
  }))
  await assert.rejects(f.run(training), /GENERATE_AMBIGUOUS/)
  let seen = 0,
    calls = 0
  f.client.listTools = async () => ({ tools: seen++ ? [] : f.listing })
  f.client.callTool = async () => {
    calls++
  }
  await assert.rejects(f.run(training), /CATALOG_CHANGED/)
  assert.equal(calls, 0)
})

test('the entire batch checks origin grants first and publishes nothing if its last task fails', async (t) => {
  const { project, policy, root, app, tools, bundle } = await sandbox(t)
  const files = ['first.json', 'last.json'].map((name) => join(root, name))
  await writeFile(files[0], JSON.stringify(project))
  const batch = () => generate(files, tools, bundle, policy)
  const last = structuredClone(project)
  await writeFile(files[1], JSON.stringify(last))
  await assert.rejects(batch(), /DUPLICATE_NAME/)
  last.name = 'second'
  await writeFile(
    files[1],
    JSON.stringify({
      ...last,
      sources: [{ ...last.sources[0], url: 'http://127.0.0.1:9999/missing' }],
    }),
  )
  await assert.rejects(batch(), /ORIGIN_REQUIRED/)
  assert.equal(app.requests.length, 0)
  last.examples.at(-1).output.where = 'different'
  await writeFile(files[1], JSON.stringify(last))
  await assert.rejects(batch(), /HOLDOUT_FAILED/)
  assert.deepEqual((await readdir(root)).sort(), ['first.json', 'last.json'])
})
