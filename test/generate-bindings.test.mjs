import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseProject } from '../dist/generate/project.js'
import { generate } from '../dist/generate/index.js'
import { compareShortest, infer } from '../dist/generate/infer.js'
import { refresh } from '../dist/generate/refresh.js'
import { checkBoundGraph } from '../dist/generate/bindings.js'
import { using } from '../examples/walkthrough/support.mjs'
import { startLibrary } from '../examples/rpc/service.mjs'

const fail = /GENERATE_INVALID_BINDINGS/
const catalog = (name) => ({ kind: 'catalog', name })
const lesson = {
  version: 1,
  name: 'label',
  sources: [catalog('render')],
  examples: ['a', 'b', 'c'].map((text) => ({
    input: { text },
    output: { answer: text.toUpperCase() },
  })),
  bindings: {
    arguments: { render: { text: ['input.text'] } },
    outputs: { answer: ['render.value'] },
  },
}
const change = (original, edit) => {
  const copy = structuredClone(original)
  edit(copy)
  return copy
}

test('nonempty complete allowlists only on explicitly named sources; malformed fields never restore broad search', () => {
  const { arguments: args, outputs } = lesson.bindings
  const slots = (refs) => ({ arguments: { render: { text: refs } }, outputs })
  assert.deepEqual(parseProject(lesson).bindings, lesson.bindings)
  assert.throws(() => parseProject({ ...lesson, sources: 'granted' }), fail)
  assert.throws(
    () => parseProject({ ...lesson, sources: [catalog('render'), catalog('unused')] }),
    fail,
  )
  for (const bindings of [
    null,
    {},
    { arguments: args },
    { outputs },
    { arguments: {}, outputs },
    { arguments: { render: {} }, outputs },
    { arguments: { ...args, unknown: args.render }, outputs },
    { arguments: args, outputs: {} },
    { arguments: args, outputs: { other: ['render.value'] } },
    { arguments: args, outputs: { ...outputs, other: ['render.value'] } },
    { arguments: args, outputs: { answer: ['input.text'] } },
    { arguments: args, outputs: { answer: ['typo.value'] } },
    { arguments: { render: { password: ['input.text'] } }, outputs },
    { arguments: { render: { ['__proto__']: ['input.text'], ...args.render } }, outputs },
    { ...lesson.bindings, from: ['input.text'] },
    slots([]),
    slots(['input.text', 'input.text']),
    slots([{ constant: 'ok' }]),
    ...[
      'input.Text',
      'input.text.x',
      'input',
      'input.session',
      'call1.value',
      'render.value',
      'missing.x',
    ].map((ref) => slots(['input.text', ref])),
  ])
    assert.throws(
      () => parseProject({ ...lesson, bindings }),
      /GENERATE_INVALID_(?:BINDINGS|PROJECT)/,
    )
  assert.throws(
    () => parseProject({ ...lesson, sources: [{ ...catalog('render'), from: [] }] }),
    fail,
  )
})

async function setup(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-bindings-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const app = await startLibrary()
  t.after(app.close)
  const file = join(dir, 'lesson.json'),
    bundle = join(dir, 'bundle')
  const document = JSON.parse(await readFile('examples/rpc/openrpc.json', 'utf8'))
  const names = ['lookupBook', 'formatTitle']
  const project = {
    version: 1,
    name: 'libraryLabel',
    maxSteps: 2,
    maxCalls: 4,
    sources: names.map((name) => ({
      kind: 'rpc',
      name,
      operation: name,
      document,
      url: app.url,
      from: name === 'lookupBook' ? ['input.code'] : ['lookupBook.title', 'input.style'],
    })),
    bindings: {
      arguments: {
        lookupBook: { code: ['input.code'] },
        formatTitle: { title: ['lookupBook.title', 'input.code'], style: ['input.style'] },
      },
      outputs: { label: ['formatTitle.formatted'], section: ['lookupBook.hall'] },
    },
    examples: [
      ['001', 'book', '《长河》', 'H-10'],
      ['002', 'plain', '海风', 'H-20'],
      ['003', 'book', '《远山》', 'H-30'],
    ].map(([code, style, label, section]) => ({
      input: { code, style },
      output: { label, section },
    })),
  }
  const policy = {
    allowOrigin: [app.origin],
    allowWrite: [],
    allowRpc: names,
    confirmSamples: true,
  }
  const save = (p) => writeFile(file, JSON.stringify(p))
  const run = async (p) => {
    await save(p)
    return generate(file, join(dir, 'tools'), bundle, policy)
  }
  const check = async (p, pin) => {
    await save(p)
    return refresh(file, bundle, { ...policy, pin })
  }
  return { app, project, run, check, bundle }
}

test('validate all required slots and referenced output fields against live MCP schemas before the first invocation', async (t) => {
  const { app, project, run } = await setup(t)
  for (const edit of [
    (p) => delete p.bindings.arguments.formatTitle.style,
    (p) => {
      p.bindings.arguments.formatTitle.extra = ['input.style']
    },
    (p) => {
      p.bindings.arguments.formatTitle.title.push('lookupBook.typo')
    },
    (p) => {
      p.bindings.outputs.section.push('formatTitle.unlisted')
    },
    (p) => {
      p.bindings.arguments.formatTitle.title = ['input.code']
    },
  ]) {
    await assert.rejects(run(change(project, edit)), fail)
    assert.equal(app.requests.length, 0)
  }
})

test('real RPC training, deployment, fresh MCP client and refresh enforce the intersection with from', async (t) => {
  const { app, project, run, check, bundle } = await setup(t)
  const report = await run(project)
  assert.equal(report.search.calls, 4)
  assert.equal(report.verification.passed, 3)
  assert.deepEqual(report.plan.steps[1].args, { title: 'lookupBook.title', style: 'input.style' })
  const config = JSON.parse(await readFile(join(bundle, 'mcp.json'), 'utf8')).mcpServers.any2mcp
  await using(config, async ({ call }) => {
    assert.deepEqual(await call('libraryLabel', { code: '004', style: 'plain' }), {
      label: '秋日',
      section: 'H-40',
    })
  })
  assert.equal((await check(project, report.pin)).status, 'healthy')
  const approved = new Map([
    ['长河', 'book'],
    ['海风', 'plain'],
    ['远山', 'book'],
    ['秋日', 'plain'],
  ])
  for (const req of app.requests) {
    if (req.method === 'lookupBook') assert.match(req.params.code, /^00[1-4]$/)
    else {
      assert.equal(req.method, 'formatTitle')
      const [title, style] = req.params
      assert.ok(approved.has(title))
      assert.equal(style, approved.get(title))
    }
  }
  const before = app.requests.length
  for (const edit of [
    (p) => {
      p.bindings.arguments.formatTitle.title = ['input.style']
    },
    (p) => {
      p.bindings.outputs.section = ['lookupBook.title']
    },
  ]) {
    await assert.rejects(check(change(project, edit), report.pin), fail)
    assert.equal(app.requests.length, before)
  }
})

function mock(inputs, outputs, transform) {
  const keys = (fields) => Object.keys(fields).map((name) => ({ name }))
  const tools = [
    {
      name: 'render',
      contract: { provider: 'local', inputs: keys(inputs), outputs: keys(outputs) },
      evidence: { fingerprint: 'render' },
    },
  ]
  const shape = (properties) => ({
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  })
  const listing = {
    name: 'render',
    inputSchema: shape(inputs),
    outputSchema: shape(outputs),
    annotations: { readOnlyHint: true, destructiveHint: false },
    _meta: { 'any2mcp.dev/provider': 'local', 'any2mcp.dev/fingerprint': 'render' },
  }
  const calls = []
  const client = {
    listTools: async () => ({ tools: [structuredClone(listing)] }),
    callTool: async ({ arguments: args }) => {
      calls.push(args)
      return { structuredContent: transform(args) }
    },
  }
  return { client, tools, calls }
}
const text = { type: 'string' }
const training = ({ examples, ...p }) => ({
  ...p,
  maxSteps: 2,
  maxCalls: 32,
  training: examples.slice(0, -1),
})

test('bound parameters disable enum guesses; existing projects still synthesize declared constants', async () => {
  const { client, tools, calls } = mock(
    { text, mode: { type: 'string', enum: ['upper', 'lower'] } },
    { value: text },
    ({ text, mode }) => ({ value: mode === 'upper' ? text.toUpperCase() : text }),
  )
  const task = training(lesson)
  task.bindings = {
    ...task.bindings,
    arguments: { render: { text: ['input.text'], mode: ['input.text'] } },
  }
  await assert.rejects(infer(client, task, tools), /GENERATE_NO_MATCH/)
  assert.deepEqual(calls, [])
  const { bindings, ...unbound } = task
  const { workflow } = await infer(client, unbound, tools)
  assert.deepEqual(workflow.steps[0].args.mode, { constant: 'upper' })
  assert.throws(() => checkBoundGraph(bindings, workflow, tools), fail)
})

test('challenge probes use only allowed arguments and public output selectors, even with equal training values', async () => {
  const { client, tools, calls } = mock(
    { a: text, b: text },
    { first: text, second: text, unlisted: text },
    ({ a, b }) => ({ first: a, second: b, unlisted: a }),
  )
  const p = {
    ...training(lesson),
    training: ['X', 'Y'].map((x) => ({ input: { left: x, right: x }, output: { answer: x } })),
    bindings: {
      arguments: { render: { a: ['input.left'], b: ['input.right'] } },
      outputs: { answer: ['render.first', 'render.second'] },
    },
  }
  const probes = [{ left: 'L', right: 'R' }]
  const report = await compareShortest(client, p, tools, probes)
  assert.equal(report.candidates, 2)
  assert.deepEqual(report.predictions, [[{ answer: 'L' }, { answer: 'R' }]])
  assert.deepEqual(calls, [
    { a: 'X', b: 'X' },
    { a: 'Y', b: 'Y' },
    { a: 'L', b: 'R' },
  ])
  calls.length = 0
  const narrowed = change(p, (q) => {
    q.bindings.outputs.answer = ['render.second']
  })
  assert.deepEqual((await infer(client, narrowed, tools)).workflow.outputs, {
    answer: 'render.second',
  })
  assert.deepEqual(calls, [
    { a: 'X', b: 'X' },
    { a: 'Y', b: 'Y' },
  ])
  calls.length = 0
  for (const bindings of [
    null,
    {},
    { ...p.bindings, arguments: { render: { a: ['input.left'] } } },
  ])
    await assert.rejects(compareShortest(client, { ...p, bindings }, tools, probes), fail)
  assert.equal(calls.length, 0)
})

test('repeat calls use the declared producer name and check every occurrence, including the second one', async () => {
  const { client, tools, calls } = mock({ text }, { value: text, copy: text }, ({ text }) => ({
    value: text + '!',
    copy: text + '!',
  }))
  const task = {
    ...training(lesson),
    maxUsesPerTool: 2,
    training: ['a', 'b'].map((text) => ({ input: { text }, output: { answer: text + '!!' } })),
    bindings: {
      arguments: { render: { text: ['input.text', 'render.value'] } },
      outputs: { answer: ['render.value'] },
    },
  }
  const { workflow } = await infer(client, task, tools)
  assert.deepEqual(workflow.steps[1].args, { text: 'call1.value' })
  assert.deepEqual(workflow.outputs, { answer: 'call2.value' })
  checkBoundGraph(task.bindings, workflow, tools)
  for (const edit of [
    (graph) => {
      graph.steps[1].args.text = 'call1.copy'
    },
    (graph) => {
      graph.outputs.answer = 'call2.copy'
    },
  ])
    assert.throws(() => checkBoundGraph(task.bindings, change(workflow, edit), tools), fail)
  calls.length = 0
  const blocked = change(task, (p) => {
    p.bindings.arguments.render.text = ['input.text']
  })
  await assert.rejects(infer(client, blocked, tools), /GENERATE_NO_MATCH/)
  assert.deepEqual(calls, [{ text: 'a' }, { text: 'b' }])
  assert.throws(() => checkBoundGraph(blocked.bindings, workflow, tools), fail)
  calls.length = 0
  const numbered = change(task, (p) => {
    p.bindings.arguments.render.text = ['input.text', 'call1.value']
  })
  await assert.rejects(infer(client, numbered, tools), fail)
  assert.equal(calls.length, 0)
})

test('irrelevant tools get no training requests, and a changed live schema stops before execution', async () => {
  const { client, tools, calls } = mock({ text }, { value: text }, ({ text }) => ({
    value: text.toUpperCase(),
  }))
  const spare = { ...tools[0], name: 'other' }
  const page = await client.listTools()
  page.tools.unshift({ ...page.tools[0], name: spare.name })
  client.listTools = async () => page
  const task = training(lesson)
  task.sources = [catalog(spare.name), { ...catalog('render'), from: ['input.text'] }]
  task.bindings = {
    arguments: { other: { text: ['input.text'] }, render: { text: ['input.text', 'other.value'] } },
    outputs: lesson.bindings.outputs,
  }
  const allowed = [spare, ...tools]
  const report = await infer(client, task, allowed)
  assert.equal(report.workflow.steps[0].tool, 'render')
  assert.equal(calls.length, 2)
  calls.length = 0
  let seen = 0
  client.listTools = async () => {
    if (seen++) page.tools[1].inputSchema.properties.text.maxLength = 4
    return page
  }
  await assert.rejects(infer(client, task, allowed), /GENERATE_CATALOG_CHANGED/)
  assert.equal(calls.length, 0)
})
