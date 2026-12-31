import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { runAgent } from '../dist/live/agent.js'

// Only the model is simulated. MCP discovery, validation and calls go
// through an actual SDK client and server connected by InMemoryTransport.
async function fixture(t, reply) {
  const info = { name: 'local-cards', version: '1' }
  const client = new Client(info)
  const server = new McpServer(info)
  const calls = []
  const requests = []
  const events = []
  const state = { id: randomUUID(), copies: 0 }
  function register(name, description, params, run) {
    server.registerTool(
      name,
      { description, inputSchema: z.strictObject(params) },
      async (input) => {
        calls.push({ name, input })
        return run(input)
      },
    )
  }
  register('view_card', 'Inspect the currently open card', {}, () => ({
    structuredContent: { id: state.id, title: 'Card' },
    content: [{ type: 'text', text: 'ignored fallback' }],
  }))
  register(
    'print_card',
    'Print the selected card',
    {
      id: z.string(),
      count: z.number().int().min(1).max(3),
      size: z.enum(['A4', 'A5']),
    },
    (input) => {
      if (input.id !== state.id)
        return { isError: true, content: [{ type: 'text', text: 'unexpected card' }] }
      state.copies += input.count
      return { content: [{ type: 'text', text: JSON.stringify({ copies: state.copies }) }] }
    },
  )
  register('unconfirmed', 'Action with a lost acknowledgement', {}, () => {
    state.copies++
    return { isError: true, content: [{ type: 'text', text: 'PRIVATE_ERROR' }] }
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  const endpoint = createServer(async (req, res) => {
    const body = await json(req)
    requests.push({ url: req.url, headers: req.headers, method: req.method, body })
    const choice = reply(body, requests.length)
    if (choice === null) {
      res.writeHead(307, { Location: '/blocked' }).end()
      return
    }
    const content = typeof choice === 'string' ? choice : JSON.stringify(choice)
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content, reasoning_content: 'PRIVATE_REASONING' },
          },
        ],
      }),
    )
  })
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  t.after(async () => {
    await client.close()
    await server.close()
    endpoint.close()
    endpoint.closeAllConnections()
  })
  const run = (options = {}) =>
    runAgent(client, {
      endpoint: 'http://127.0.0.1:' + endpoint.address().port,
      model: 'test-alias',
      goal: 'Print two A5 copies of this card.',
      maxSteps: 4,
      onEvent: (event) => events.push(event),
      ...options,
    })
  return { run, requests, calls, events, state }
}

test('model discovers an arbitrary MCP catalog and uses a real prior result', async (t) => {
  const f = await fixture(t, (body, round) => {
    if (round === 1) return '<think>PRIVATE_BLOCK</think>\n{"tool":"view_card","input":{}}'
    if (round === 2) {
      const id = /"id":"([0-9a-f-]+)"/.exec(body.messages.at(-1).content)?.[1]
      return { tool: 'print_card', input: { id, count: 2, size: 'A5' } }
    }
    return { answer: 'Printed two copies.' }
  })
  const result = await f.run({ maxSteps: 2 })
  const input = { id: f.state.id, count: 2, size: 'A5' }
  assert.deepEqual(result, {
    answer: 'Printed two copies.',
    steps: [
      { tool: 'view_card', input: {}, output: { id: f.state.id, title: 'Card' } },
      { tool: 'print_card', input, output: { copies: 2 } },
    ],
  })
  assert.deepEqual(f.calls, [
    { name: 'view_card', input: {} },
    { name: 'print_card', input },
  ])
  assert.equal(f.requests.length, 3)
  const [first, second, last] = f.requests.map((r) => r.body)
  assert.match(first.messages[0].content, /Inspect the currently open card/)
  assert.match(first.messages[1].content, /two A5 copies/)
  assert.equal(first.response_format.type, 'json_schema')
  const variants = first.response_format.json_schema.schema.anyOf
  assert.deepEqual(variants.flatMap((v) => v.properties.tool?.enum ?? []).sort(), [
    'print_card',
    'unconfirmed',
    'view_card',
  ])
  const print = variants.find((v) => v.properties.tool?.enum?.[0] === 'print_card')
  assert.equal(print.properties.input.properties.count.type, 'integer')
  assert.deepEqual(print.properties.input.properties.size.enum, ['A4', 'A5'])
  assert.equal(print.properties.input.additionalProperties, false)
  assert.match(second.messages.at(-1).content, new RegExp(f.state.id))
  assert.match(last.messages.at(-1).content, /"copies":2/)
  assert.deepEqual(last.response_format.json_schema.schema.required, ['answer'])
  for (const request of f.requests) {
    assert.equal(request.method, 'POST')
    assert.equal(request.url, '/v1/chat/completions')
    assert.equal(request.headers.authorization, undefined)
    assert.equal(request.headers.cookie, undefined)
    assert.equal(request.body.model, 'test-alias')
    assert.equal(request.body.stream, false)
    assert.equal(request.body.chat_template_kwargs.enable_thinking, false)
  }
  assert.deepEqual(
    f.events.map((e) => e.type),
    ['call', 'result', 'call', 'result'],
  )
  assert.deepEqual(f.events[3], {
    type: 'result',
    tool: 'print_card',
    input,
    output: { copies: 2 },
  })
  assert.doesNotMatch(JSON.stringify([f.requests, f.events, result]), /PRIVATE_|ignored fallback/)
})

test('repair has a finite budget and validates before dispatch', async (t) => {
  const f = await fixture(
    t,
    (_, round) =>
      [
        { tool: 'absent', input: { debug: 'private bad request' } },
        { tool: 'print_card', input: { id: 'x', count: 9, size: 'A4' } },
        { tool: 'view_card', input: {} },
        { answer: 'The card is open.' },
      ][round - 1],
  )
  const answer = await f.run()
  assert.equal(answer.steps.length, 1)
  assert.deepEqual(f.calls, [{ name: 'view_card', input: {} }])
  assert.equal(f.requests.length, 4)
  assert.doesNotMatch(JSON.stringify(f.requests), /private bad request/)
})

test('malformed decisions, extra fields and duplicate keys never reach MCP', async (t) => {
  const f = await fixture(
    t,
    (_, round) =>
      [
        '{"tool":"view_card","tool":"unconfirmed","input":{}}',
        { tool: 'view_card', input: { unexpected: true } },
        { tool: 'unconfirmed', input: {}, reasoning: 'private' },
      ][round - 1],
  )
  await assert.rejects(f.run(), /LIVE_AGENT_INVALID_ACTION/)
  assert.equal(f.requests.length, 3)
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.events, [])
})

test('tool acknowledgement loss halts the session after exactly one dispatch', async (t) => {
  const f = await fixture(t, () => ({ tool: 'unconfirmed', input: {} }))
  await assert.rejects(f.run(), (e) => e.message === 'LIVE_AGENT_TOOL_FAILED')
  assert.equal(f.requests.length, 1)
  assert.equal(f.state.copies, 1)
  assert.deepEqual(f.events, [{ type: 'call', tool: 'unconfirmed', input: {} }])
})

test('model cannot issue a further operation after the action budget', async (t) => {
  const f = await fixture(t, () => ({ tool: 'view_card', input: {} }))
  await assert.rejects(f.run({ maxSteps: 1 }), /LIVE_AGENT_LIMIT/)
  assert.equal(f.calls.length, 1)
  assert.equal(f.requests.length, 2)
})

test('reject nonliteral endpoints and refuse all redirects without following Location', async (t) => {
  const f = await fixture(t, () => null)
  for (const endpoint of [
    'https://127.0.0.1:3000',
    'http://localhost:3000',
    'http://127.1:3000',
    'http://127.0.0.1:3000/v1',
    'http://127.0.0.1:3000?x=y',
    'http://user@127.0.0.1:3000',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:3000#abc',
  ])
    await assert.rejects(f.run({ endpoint }), /LIVE_AGENT_ENDPOINT/)
  for (const maxSteps of [0, 1.5, 33])
    await assert.rejects(f.run({ maxSteps }), /LIVE_AGENT_OPTIONS/)
  assert.deepEqual(f.requests, [])
  await assert.rejects(f.run(), /LIVE_MODEL_HTTP_307/)
  assert.equal(f.requests.length, 1)
  assert.deepEqual(f.calls, [])
})

test('oversized model output fails closed without sending any tool call', async (t) => {
  const f = await fixture(t, () => ({ answer: 'x'.repeat(132000) }))
  await assert.rejects(f.run(), /LIVE_MODEL_SIZE/)
  assert.equal(f.calls.length, 0)
})
