import assert from 'node:assert/strict'
import test from 'node:test'
import { simulate } from './live-model-peer.mjs'

const field = { type: 'string' }
const tools = [
  ['web_read', 'read', {}, []],
  ['web_open_document', 'navigate', { row: field }, ['row']],
  ['web_set_title', 'change', { value: field, document: field }, ['value']],
  ['web_press_new', 'create', {}, []],
].map(([name, action, properties, required]) => ({
  name,
  inputSchema: { type: 'object', properties, required },
  annotations: { readOnlyHint: ['read', 'navigate'].includes(action) },
  _meta: {
    'any2mcp/stored-action': action,
    ...(action === 'read' ? { 'any2mcp/visible-controls': true } : {}),
  },
}))
function view(active, titles = ['Oak', 'Oak Bay', 'Cedar']) {
  return {
    documents: { active, titles },
    appData: { revision: 1 },
    text: 'Modify Cedar',
    controls: [
      ...titles
        .filter((t) => t !== active)
        .map((row) => ({ kind: 'document', tool: 'web_open_document', row })),
      { kind: 'text', tool: 'web_set_title', value: active },
      { kind: 'press', tool: 'web_press_new' },
    ],
  }
}
const read = { tool: 'web_read', input: {} }
const open = (row) => ({ tool: 'web_open_document', input: { row } })
const change = (document) => ({
  tool: 'web_set_title',
  input: { value: 'Maple', ...(document ? { document } : {}) },
})
const end = { answer: 'Done' }
test('named non-current document must be opened before changing its title', async (t) => {
  const goal = 'Rename Oak Bay to Maple'
  const f = await simulate(
    t,
    [
      view('Oak'),
      { ...view('Oak Bay'), applied: true },
      { ...view('Maple', ['Oak', 'Maple', 'Cedar']), applied: true },
    ],
    [
      { app: { quote: goal, action: 'update' } },
      change('Oak'),
      open('Oak Bay'),
      change('Oak'),
      change('Oak Bay'),
      end,
    ],
    tools,
  )
  await f.run(goal)
  assert.deepEqual(f.names(1), ['web_open_document'])
  assert.deepEqual(f.calls, [read, open('Oak Bay'), change('Oak Bay')])
  const schema = f.requests[3].response_format.json_schema.schema.anyOf.find((s) =>
    s.properties.tool?.enum.includes('web_set_title'),
  ).properties.input
  assert.deepEqual(schema.properties.document.enum, ['Oak Bay'])
  assert.ok(schema.required.includes('document'))
})
test('read-only clients can open a requested record without classifying any writes', async (t) => {
  const f = await simulate(
    t,
    [view('Cedar'), { ...view('Oak Bay'), applied: true }].map((v) => ({
      ...v,
      controls: v.controls.filter((c) => c.kind === 'document'),
    })),
    [end, open('Oak'), open('Oak Bay'), end],
    tools.slice(0, 2),
  )
  const result = await f.run('Read Oak Bay')
  assert.deepEqual(result.dataIntents, { app: 'read' })
  assert.deepEqual(f.calls, [read, open('Oak Bay')])
})
test('creation cannot overwrite the previously selected document', async (t) => {
  const goal = 'Create Maple'
  const create = { tool: 'web_press_new', input: {} }
  const f = await simulate(
    t,
    [
      view('Cedar'),
      { ...view('Draft', ['Cedar', 'Draft']), applied: true },
      { ...view('Maple', ['Cedar', 'Maple']), applied: true },
    ],
    [
      { app: { quote: goal, action: 'create' } },
      change('Cedar'),
      create,
      change(undefined),
      change('Draft'),
      end,
    ],
    tools,
  )
  await f.run(goal)
  assert.deepEqual(f.calls, [read, create, change('Draft')])
})
test('malformed document observations and an unrelated navigation tool fail closed', async (t) => {
  for (const state of [
    view('Other'),
    view('Oak', ['Oak', 'Oak']),
    { ...view('Oak'), documents: undefined },
  ]) {
    const f = await simulate(t, [state], [{ app: { quote: 'Read', action: 'read' } }], tools)
    await assert.rejects(f.run('Read'), /LIVE_AGENT_VIEW/)
  }
  const f = await simulate(t, [], [], [tools[0], { ...tools[1], name: 'web_bogus' }])
  await assert.rejects(f.run('Read'), /LIVE_AGENT_CATALOG/)
})

test('topic-only reading chooses a visible title before answering and omits sidebar metadata', async (t) => {
  const state = (active) => {
    const v = view(active)
    return {
      ...v,
      text: 'Unrelated modification date',
      controls: v.controls.filter((c) => c.kind === 'document'),
    }
  }
  const f = await simulate(
    t,
    [state('Oak'), { ...state('Oak Bay'), applied: true }],
    [{ mode: 'topic' }, { title: 'Oak Bay' }, end, open('Cedar'), open('Oak Bay'), end],
    tools.slice(0, 2),
  )
  const result = await f.run('When is the event near the water?')
  assert.equal(result.readingTarget, 'Oak Bay')
  assert.deepEqual(f.calls, [read, open('Oak Bay')])
  assert.ok(!JSON.stringify(f.requests).includes('Unrelated modification date'))
  assert.equal(result.initial.web_read.text, 'Unrelated modification date')
  assert.deepEqual(f.names(2), ['web_open_document'])
  assert.equal(f.last(0), 'When is the event near the water?')
  assert.ok(!Object.hasOwn(JSON.parse(f.last(1)), 'active'))
})

test('topic selection cannot introduce an unavailable title or force a switch for a list query', async (t) => {
  const v = view('Cedar')
  v.controls = v.controls.filter((c) => c.kind === 'document')
  const f = await simulate(t, [v], [{ mode: 'topic' }, { title: 'Unknown' }], tools.slice(0, 2))
  await assert.rejects(f.run('Which meeting is tomorrow?'), /LIVE_AGENT_DOCUMENT/)
  assert.deepEqual(f.calls, [read])
  const g = await simulate(t, [v, v], [{ mode: 'list' }, read, end], tools.slice(0, 2))
  await g.run('How many notes?')
  assert.deepEqual(g.calls, [read, read])
})
