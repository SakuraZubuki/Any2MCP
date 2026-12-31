import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { runAgent } from '../dist/live/agent.js'

const remove = 'web_press_delete'
const quantity = 'web_set_quantity'
const tool = (name, properties = {}) => ({
  name,
  inputSchema: { type: 'object', properties, required: Object.keys(properties) },
})
const reader = (prefix = '') => ({
  ...tool(prefix + 'web_read'),
  _meta: { 'any2mcp/visible-controls': true },
  annotations: { readOnlyHint: true },
})
const rowTool = (name, extra = {}) =>
  tool(name, { row: { type: 'string', minLength: 1 }, ...extra })
const button = (row, tool = remove) => ({ kind: 'press', label: 'Delete', row, tool })
const view = (...controls) => ({ text: 'Delete\nDelete', controls })
const press = (row, tool = remove) => ({ tool, input: { row } })

// This simulated model intentionally ignores the supplied grammar. Assertions
// inspect both the proposed enum and what actually reached the MCP peer.
async function fixture(t, tools, outputs, replies) {
  const calls = [],
    requests = []
  const peer = {
    listTools: async () => ({ tools }),
    callTool: async ({ name, arguments: input }) => {
      const structuredContent = outputs[calls.length]
      calls.push({ tool: name, input })
      return { structuredContent, content: [] }
    },
  }
  const server = createServer(async (req, res) => {
    const content = JSON.stringify(replies[requests.length] ?? { answer: 'Done.' })
    requests.push(await json(req))
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const run = (observeLivePages = true) =>
    runAgent(peer, {
      endpoint: 'http://127.0.0.1:' + server.address().port,
      model: 'mock',
      goal: 'Update the selected records.',
      maxSteps: 6,
      observeLivePages,
    })
  function input(round, name) {
    const { anyOf } = requests[round].response_format.json_schema.schema
    return anyOf.find((s) => s.properties.tool?.enum[0] === name)?.properties.input
  }
  return { run, calls, requests, input }
}

test('a button is bound to the latest available titles, and removed rows cannot be replayed', async (t) => {
  const first = view(button('Oak'), button('Pine'), { ...button('Ash'), disabled: true })
  const f = await fixture(
    t,
    [reader(), rowTool(remove)],
    [first, view(button('Pine')), view()],
    [press('Ash'), press('Oak'), press('Oak'), press('Pine')],
  )
  const result = await f.run()
  assert.deepEqual(f.input(0, remove).properties.row.enum, ['Oak', 'Pine'])
  assert.deepEqual(f.input(2, remove).properties.row.enum, ['Pine'])
  assert.equal(f.input(4, remove), undefined)
  assert.deepEqual(f.calls, [{ tool: 'web_read', input: {} }, press('Oak'), press('Pine')])
  const initial = f.requests[0].messages[1].content
  assert.match(f.requests[0].messages[0].content, /exact row title/)
  assert.ok(initial.includes(JSON.stringify({ row: 'Oak', tool: remove })))
  assert.ok(!initial.includes('Ash'))
  assert.ok(!f.requests[2].messages.at(-1).content.includes('Oak'))
  assert.deepEqual(result.initial.web_read, first)
  assert.equal(result.steps.length, 2)
})

test('a refreshed row for one tool preserves its own value constraints and exact Unicode spelling', async (t) => {
  const row = '淡蓝 · 02'
  const field = { kind: 'number', label: 'Quantity', row, tool: quantity, value: 1 }
  const set = (row, value) => ({ tool: quantity, input: { row, value } })
  const read = { tool: 'web_read', input: {} }
  const f = await fixture(
    t,
    [
      reader(),
      rowTool(remove),
      rowTool(quantity, { value: { type: 'integer', minimum: 1, maximum: 10 } }),
    ],
    [view(button('Oak')), view(button('Oak'), field), view(button('Oak'), { ...field, value: 3 })],
    [read, set('Oak', 3), set(row, 11), set(row, 3)],
  )
  await f.run()
  assert.equal(f.input(0, quantity), undefined)
  assert.deepEqual(f.input(1, quantity).properties.row.enum, [row])
  assert.deepEqual(f.input(1, quantity).required, ['row', 'value'])
  assert.equal(f.input(1, quantity).properties.value.type, 'integer')
  assert.deepEqual(f.input(1, remove).properties.row.enum, ['Oak'])
  assert.deepEqual(f.calls, [read, read, set(row, 3)])
})

test('two independently observed windows cannot use each other’s choices or invalidate them', async (t) => {
  const left = 'first_' + remove,
    right = 'second_' + remove
  const f = await fixture(
    t,
    [reader('first_'), rowTool(left), reader('second_'), rowTool(right)],
    [view(button('Oak', left)), view(button('Pine', right)), view(), view()],
    [press('Oak', right), press('Oak', left), press('Pine', right)],
  )
  await f.run()
  assert.deepEqual(f.input(0, left).properties.row.enum, ['Oak'])
  assert.deepEqual(f.input(0, right).properties.row.enum, ['Pine'])
  assert.equal(f.input(2, left), undefined)
  assert.deepEqual(f.input(2, right).properties.row.enum, ['Pine'])
  assert.deepEqual(f.calls.slice(2), [press('Oak', left), press('Pine', right)])
})

test('an untouched window review uses its latest read rather than an expired row title', async (t) => {
  const first = 'first_' + remove
  const second = 'second_' + remove
  const f = await fixture(
    t,
    [reader('first_'), rowTool(first), reader('second_'), rowTool(second)],
    [
      view(button('Oak', first)),
      view(button('Old', second)),
      view(button('New', second)),
      { ...view(), applied: true },
    ],
    [{ tool: 'second_web_read', input: {} }, press('Oak', first)],
  )
  await f.run()
  const review = f.requests.at(-1).messages.at(-1).content
  assert.match(review, /"row":"New"/)
  assert.doesNotMatch(review, /"row":"Old"/)
  assert.deepEqual(f.input(3, second).properties.row.enum, ['New'])
})

test('row discovery rejects unverified readers and ambiguous or missing row identities', async (t) => {
  const untrusted = await fixture(t, [{ ...reader(), _meta: {} }, rowTool(remove)], [], [])
  await assert.rejects(untrusted.run(), /LIVE_AGENT_CATALOG/)
  assert.equal(untrusted.calls.length, 0)
  for (const output of [view(button(undefined)), view(button('Oak'), button('Oak'))]) {
    const f = await fixture(t, [reader(), rowTool(remove)], [output], [])
    await assert.rejects(f.run(), /LIVE_AGENT_VIEW/)
    assert.equal(f.requests.length, 0)
  }
})

test('ordinary web actions and clients without live observation retain the original grammar', async (t) => {
  const f = await fixture(t, [rowTool(remove)], [{ ok: true }], [press('Oak')])
  await f.run(false)
  assert.deepEqual(f.input(0, remove).properties.row, { type: 'string' })
  assert.deepEqual(f.calls, [press('Oak')])
  const save = { tool: 'web_press_save', input: {} }
  const g = await fixture(
    t,
    [reader(), tool(save.tool)],
    [view({ kind: 'press', tool: save.tool, label: 'Save' }), view()],
    [save],
  )
  await g.run()
  for (const request of [f.requests[0], g.requests[0]])
    assert.doesNotMatch(request.messages[0].content, /exact row title/)
  assert.deepEqual(g.input(0, save.tool).properties, {})
  assert.ok(!g.requests[0].messages[1].content.includes('web_press_save'))
})

test('a premature answer gets one row review with the latest options, never an automatic change', async (t) => {
  for (const edit of [true, false]) {
    const add = { tool: 'web_press_add', input: {} }
    const f = await fixture(
      t,
      [reader(), tool(add.tool), rowTool(remove)],
      [
        view({ kind: 'press', tool: add.tool, label: 'Add' }),
        { ...view(button('records'), button('Other')), applied: true },
        view(button('Other')),
      ],
      [add, { answer: 'Proposed result' }, ...(edit ? [press('Other')] : [])],
    )
    const result = await f.run()
    assert.equal(f.input(2, add.tool), undefined)
    assert.deepEqual(f.input(2, remove).properties.row.enum, ['records', 'Other'])
    assert.equal(f.requests.length, edit ? 4 : 3)
    assert.deepEqual(
      result.steps.map((s) => s.tool),
      edit ? [add.tool, remove] : [add.tool],
    )
    assert.deepEqual(f.calls.slice(1), edit ? [add, press('Other')] : [add])
  }
})
