import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { runAgent } from '../dist/live/agent.js'

const read = 'web_read'
const open = 'web_press_adjust'
const field = 'web_set_units'
const save = 'web_press_apply'
const cancel = 'web_press_back'
const button = (label, tool) => ({ label, tool, kind: 'press' })
const form = (units, prefix = '') => [
  { kind: 'number', label: 'Units', tool: prefix + field, value: units },
  { ...button('Apply', prefix + save), submit: true },
  button('Go back', prefix + cancel),
]
const view = (controls, data = {}) => ({ text: 'Inventory', controls, ...data })
const page = (data = {}) => view([{ ...button('Adjust', open), row: 'Oak' }], data)
const dialog = { kind: 'native', title: '', row: 'Oak' }
const modal = (units, data = {}) => view(form(units), { dialog, ...data })
const tool = (name, properties = {}) => ({
  name,
  inputSchema: { type: 'object', properties, required: Object.keys(properties) },
})
const catalog = (prefix = '') => [
  {
    ...tool(prefix + read),
    _meta: { 'any2mcp/visible-controls': true },
    annotations: { readOnlyHint: true },
  },
  tool(prefix + open, { row: { type: 'string' } }),
  tool(prefix + field, { value: { type: 'integer' } }),
  tool(prefix + save),
  tool(prefix + cancel),
]
const call = (tool, input = {}) => ({ tool, input })
const adjust = call(open, { row: 'Oak' })
const edit = call(field, { value: 8 })
const answer = { answer: 'Finished.' }

// Both the model and MCP peer are synthetic. Responses can deliberately
// violate the dynamic grammar to test local enforcement before dispatch.
async function scenario(t, outputs, decisions, tools = catalog()) {
  const calls = [],
    requests = [],
    events = []
  const peer = {
    listTools: async () => ({ tools }),
    callTool: async ({ name, arguments: input }) => {
      const structuredContent = outputs[calls.length]
      calls.push(call(name, input))
      return { structuredContent, content: [] }
    },
  }
  const endpoint = createServer(async (req, res) => {
    const content = JSON.stringify(decisions[requests.length] ?? answer)
    requests.push(await json(req))
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
  })
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  t.after(() => {
    endpoint.close()
    endpoint.closeAllConnections()
  })
  const run = (goal, maxSteps = 6) =>
    runAgent(peer, {
      goal,
      maxSteps,
      model: 'test',
      endpoint: 'http://127.0.0.1:' + endpoint.address().port,
      observeLivePages: true,
      onEvent: (event) => events.push(event),
    })
  const names = (round) =>
    requests[round].response_format.json_schema.schema.anyOf.flatMap(
      (item) => item.properties.tool?.enum ?? [],
    )
  const last = (round) => requests[round].messages.at(-1).content
  return { run, calls, requests, events, names, last }
}

test('untitled native dialogs expose every choice and review an early answer before a model-selected save', async (t) => {
  const f = await scenario(
    t,
    [
      page(),
      modal(4, { applied: true, dialogEffect: 'opened' }),
      modal(8, { applied: true }),
      page({ applied: true, dialogEffect: 'updated' }),
    ],
    [adjust, edit, answer, call(save), answer],
  )
  const result = await f.run('Set Oak units to 8 and save.')
  assert.deepEqual(f.calls, [call(read), adjust, edit, call(save)])
  assert.deepEqual(f.names(0), [read, open])
  assert.deepEqual(f.names(1), [read, field, save, cancel])
  assert.deepEqual(f.names(4), [read, open])
  assert.ok(f.last(1).includes(JSON.stringify(form(4))))
  assert.ok(f.last(3).includes(JSON.stringify(form(8))))
  assert.match(f.last(3), /Still open/)
  assert.match(f.last(4), /target row changed/)
  assert.deepEqual(
    f.events.filter((e) => e.type === 'review'),
    [{ type: 'review', pendingDialogs: { [read]: dialog } }],
  )
  assert.equal(result.pendingDialogs, undefined)
  assert.equal(result.pendingForms, undefined)
})

test('ARIA modal blocks a background action, then closing invalidates its own controls', async (t) => {
  const aria = { kind: 'aria', title: 'Change quantity', row: 'Oak' }
  const f = await scenario(
    t,
    [
      page(),
      modal(4, { dialog: aria, dialogEffect: 'opened', applied: true }),
      page({ dialogEffect: 'unchanged', applied: true }),
    ],
    [adjust, adjust, call(cancel), call(save), answer],
  )
  const result = await f.run('Open Oak, then cancel without changing it.')
  assert.deepEqual(f.calls, [call(read), adjust, call(cancel)])
  assert.deepEqual(f.names(1), [read, field, save, cancel])
  assert.deepEqual(f.names(3), [read, open])
  assert.match(f.last(3), /unchanged/)
  assert.equal(result.pendingDialogs, undefined)
})

test('the user may leave a draft open without any automatic submit or close', async (t) => {
  const draft = { answer: 'Draft only.' }
  const f = await scenario(
    t,
    [page(), modal(4), modal(8, { applied: true })],
    [adjust, edit, draft, draft],
  )
  const result = await f.run('Prepare a draft with 8 units. Leave the dialog open.')
  assert.equal(f.requests.length, 4)
  assert.deepEqual(f.calls, [call(read), adjust, edit])
  assert.equal(result.answer, draft.answer)
  assert.deepEqual(result.pendingDialogs, { [read]: dialog })
  assert.equal(result.pendingForms, undefined)
  const limited = await scenario(t, [page(), modal(4)], [adjust, draft])
  const atLimit = await limited.run('Open the dialog only.', 1)
  assert.deepEqual(atLimit.pendingDialogs, { [read]: dialog })
  assert.equal(limited.requests.length, 2)
  assert.match(limited.last(1), /Action limit reached/)
})

test('modal transitions clear stale form submission hints even on a refreshed read', async (t) => {
  const background = view([...form(4), ...page().controls])
  const f = await scenario(
    t,
    [background, { ...background, applied: true }, modal(8), page({ dialogEffect: 'closed' })],
    [edit, call(read), call(cancel), answer],
  )
  const result = await f.run('Fill the background field and close the dialog.')
  assert.equal(result.pendingForms, undefined)
  assert.equal(result.pendingDialogs, undefined)
  assert.match(f.last(3), /Closing alone/)
  assert.equal(f.requests.length, 4)
})

test('one window closing cannot clear or authorize an action inside another dialog', async (t) => {
  const left = { kind: 'native', title: 'Left' },
    right = { kind: 'aria', title: 'Right' }
  const f = await scenario(
    t,
    [
      view(form(4, 'first_'), { dialog: left }),
      view(form(5, 'second_'), { dialog: right }),
      view([], { dialogEffect: 'closed', applied: true }),
    ],
    [call('first_' + cancel), call('first_' + save), answer, answer],
    [...catalog('first_'), ...catalog('second_')],
  )
  const result = await f.run('Cancel in the first window, leave the second alone.')
  assert.deepEqual(f.calls, [
    call('first_' + read),
    call('second_' + read),
    call('first_' + cancel),
  ])
  assert.ok(f.names(1).includes('second_' + save))
  assert.ok(!f.names(1).includes('first_' + save))
  assert.deepEqual(result.pendingDialogs, { second_web_read: right })
  assert.ok(f.last(3).includes('Right'))
  assert.ok(!f.last(3).includes('Left'))
})

test('contradictory modal state fails closed and read-only inspection can finish immediately', async (t) => {
  for (const state of [
    page({ dialogEffect: 'opened' }),
    modal(4, { dialogEffect: 'updated' }),
    modal(4, { dialog: { kind: 'native', title: 23 } }),
  ]) {
    const bad = await scenario(t, [state], [])
    await assert.rejects(bad.run('Inspect.'), /LIVE_AGENT_VIEW/)
    assert.equal(bad.requests.length, 0)
  }
  const f = await scenario(
    t,
    [view([{ label: 'Dismiss', kind: 'press' }], { dialog })],
    [answer],
    [catalog()[0]],
  )
  const result = await f.run('List the dialog buttons.')
  assert.match(f.last(0), /Dismiss/)
  assert.deepEqual(f.calls, [call(read)])
  assert.equal(f.requests.length, 1)
  assert.deepEqual(result.pendingDialogs, { [read]: dialog })
})
