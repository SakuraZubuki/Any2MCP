import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { saveTool } from '../dist/capability.js'
import { discoverPandoc } from '../dist/pandoc.js'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { planWorkflow, runWorkflow } from '../dist/workflows/index.js'
import { withClient } from '../dist/client.js'
import { learnedLab, demonstration } from '../examples/demo.mjs'

const branched = {
  version: 1,
  inputs: { topic: { type: 'string', minLength: 1, maxLength: 32 } },
  steps: [
    { id: 'merge', tool: 'combine', args: { left: 'a.text', right: 'b.text' } },
    { id: 'a', tool: 'upper', args: { text: 'source.text' } },
    { id: 'b', tool: 'lower', args: { text: 'source.text' } },
    { id: 'source', tool: 'pass', args: { text: 'input.topic' } },
    { id: 'save', tool: 'store', args: { text: 'merge.text' }, write: true },
  ],
  outputs: { receipt: 'save.id' },
}
const secret = 'DO_NOT_LEAK'
const input = { topic: 'MiXeD' }
const clientInfo = { name: 'workflow-test', version: '1' }
async function fixture(t) {
  const client = new Client(clientInfo)
  const server = new McpServer(clientInfo)
  const events = []
  const state = { fail: null, modify: false }
  const one = { text: z.string().min(1).max(32) }
  const add = (name, inputs, outputs, execute, readOnlyHint = true) => {
    return server.registerTool(
      name,
      {
        inputSchema: z.strictObject(inputs),
        outputSchema: z.strictObject(outputs),
        annotations: { readOnlyHint, destructiveHint: !readOnlyHint },
      },
      async (args) => {
        events.push({ name, args })
        if (state.fail === name) return { isError: true, content: [{ type: 'text', text: secret }] }
        return { content: [], structuredContent: execute(args) }
      },
    )
  }
  add('upper', one, one, ({ text }) => ({ text: text.toUpperCase() }))
  add('lower', one, one, ({ text }) => ({ text: text.toLowerCase() }))
  add('small', { text: z.string().max(2) }, one, (x) => x)
  add('large', { text: z.string().min(4) }, one, (x) => x)
  add('first', { text: z.enum(['red', 'blue']) }, one, (x) => x)
  add('second', { text: z.enum(['green', 'grey']) }, one, (x) => x)
  add('combine', { left: z.string(), right: z.string() }, one, ({ left, right }) => ({
    text: left + ' / ' + right,
  }))
  const writer = add('store', one, { id: z.string() }, () => ({ id: 'saved' }), false)
  add('pass', one, one, (x) => {
    if (state.modify) writer.disable()
    return x
  })
  const [channel, peer] = InMemoryTransport.createLinkedPair()
  await server.connect(peer)
  await client.connect(channel)
  t.after(async () => {
    await client.close()
    await server.close()
  })
  return { client, events, state }
}

test('MCP fan-out and fan-in resolve out of order and share one upstream result', async (t) => {
  const { client, events } = await fixture(t)
  const doc = structuredClone(branched)
  doc.inputs.topic.enum = [input.topic, secret]
  const plan = await planWorkflow(client, doc)
  assert.deepEqual(
    plan.steps.map((n) => n.id),
    ['source', 'a', 'b', 'merge', 'save'],
  )
  assert.deepEqual(plan.steps[3].dependsOn, ['a', 'b'])
  assert.equal(plan.steps[4].effect, 'write')
  assert.equal(JSON.stringify(plan).includes(secret), false)
  assert.equal(events.length, 0)
  assert.deepEqual(await runWorkflow(client, doc, input), { receipt: 'saved' })
  assert.deepEqual(
    events.map((e) => e.name),
    ['pass', 'upper', 'lower', 'combine', 'store'],
  )
  assert.deepEqual(events[4].args, { text: 'MIXED / mixed' })
})

test('invalid graphs and known preconditions fail before tools/call', async (t) => {
  const { client, events } = await fixture(t)
  const examples = [
    [(d) => (d.steps[1].args.text = 'merge.text'), /CYCLE/],
    [(d) => (d.steps[0].args.left = 'a.missing'), /UNKNOWN_SOURCE/],
    [(d) => delete d.steps[0].args.left, /MISSING_ARGUMENT/],
    [(d) => (d.steps[1].args.other = 'input.topic'), /UNKNOWN_ARGUMENT/],
    [(d) => (d.steps[0].id = 'a'), /DUPLICATE_STEP/],
    [(d) => (d.steps[0].id = 'input'), /INVALID_WORKFLOW/],
    [(d) => (d.steps[0].tool = 'missing'), /NOT_AUTHORIZED/],
    [(d) => delete d.steps[4].write, /WRITE_POLICY/],
    [(d) => d.steps.reverse(), /WRITE_POLICY/],
    [(d) => (d.steps[1].write = true), /WRITE_POLICY/],
    [(d) => (d.steps[2].args.text = 'save.id'), /WRITE_MUST_BE_TERMINAL/],
    [(d) => (d.outputs.receipt = 'input.topic'), /INVALID_RESULT/],
    [(d) => (d.inputs.topic = { type: 'boolean' }), /INCOMPATIBLE_FIELDS/],
    [(d) => (d.inputs.topic = { type: 'string', minLength: 45 }), /INCOMPATIBLE_FIELDS/],
    [
      (d) => {
        d.steps[1].tool = 'small'
        d.steps[2].tool = 'large'
      },
      /INCOMPATIBLE_FIELDS/,
    ],
    [
      (d) => {
        d.steps[1].tool = 'first'
        d.steps[2].tool = 'second'
      },
      /INCOMPATIBLE_FIELDS/,
    ],
    [(d) => (d.steps[2].args.text = 'input.constructor'), /INVALID_WORKFLOW/],
    [(d) => (d.outputs.receipt = 'merge.text'), /UNUSED_STEP/],
    [(d) => (d.steps[1].args.text = secret), /INVALID_WORKFLOW/],
  ]
  for (const [mutate, reason] of examples) {
    const doc = structuredClone(branched)
    mutate(doc)
    await assert.rejects(runWorkflow(client, doc, input), reason)
  }
  for (const bad of [{}, { topic: 1 }, { topic: 'x'.repeat(33) }, { ...input, extra: secret }]) {
    await assert.rejects(runWorkflow(client, branched, bad), /INVALID_INPUT/)
  }
  assert.equal(events.length, 0)
})

test('stop before another branch when a produced value violates a consumer constraint', async (t) => {
  const { client, events } = await fixture(t)
  const doc = structuredClone(branched)
  doc.steps[2].tool = 'small'
  await assert.rejects(runWorkflow(client, doc, input), /INCOMPATIBLE_VALUE/)
  assert.deepEqual(
    events.map((e) => e.name),
    ['pass'],
  )
})

test('reads stop the graph on error, failed writes are not retried and messages omit raw data', async (t) => {
  const { client, events, state } = await fixture(t)
  state.fail = 'upper'
  await assert.rejects(runWorkflow(client, branched, { topic: secret }), {
    message: 'READ_FAILED at a',
  })
  assert.deepEqual(
    events.map((e) => e.name),
    ['pass', 'upper'],
  )
  state.fail = 'store'
  await assert.rejects(
    runWorkflow(client, branched, input),
    (e) => /OUTCOME_UNKNOWN/.test(e.message) && !e.message.includes(secret),
  )
  assert.equal(events.filter((e) => e.name === 'store').length, 1)
})

test('a tool withdrawn after a read cannot be invoked as the final write', async (t) => {
  const { client, events, state } = await fixture(t)
  state.modify = true
  await assert.rejects(runWorkflow(client, branched, input), /CATALOG_CHANGED/)
  assert.equal(
    events.some((e) => e.name === 'store'),
    false,
  )
})

test(
  'plan and run through the actual stdio server, with an independent browser readback',
  { timeout: 45000 },
  async (t) => {
    const { apps, dir, policy, cleanup } = await learnedLab()
    t.after(cleanup)
    const doc = JSON.parse(
      await readFile(new URL('../examples/workflows/note.json', import.meta.url), 'utf8'),
    )
    await withClient(dir, { ...policy, allowWrite: [] }, async (c) => {
      await assert.rejects(runWorkflow(c, doc, input), /NOT_AUTHORIZED/)
    })
    await withClient(dir, policy, async (c) => {
      const plan = await planWorkflow(c, doc)
      assert.equal(plan.steps.length, 2)
      assert.equal(apps.state.reads, 0)
      assert.deepEqual(await runWorkflow(c, doc, { topic: '组合' }), {
        confirmed: 'Reading · 组合',
      })
    })
    assert.equal(apps.state.reads, 1)
    assert.deepEqual(
      (await apps.read()).map((n) => n.title),
      [demonstration, 'Reading · 组合'],
    )
  },
)

test(
  'real Pandoc to OpenAPI to browser chain, with downstream length validated before network activity',
  { timeout: 45000, skip: spawnSync('pandoc', ['--version']).status !== 0 && 'Pandoc optional' },
  async (t) => {
    const { apps, policy, dir, cleanup } = await learnedLab()
    t.after(cleanup)
    for (const t of await discoverPandoc()) await saveTool(dir, t)
    const doc = JSON.parse(
      await readFile(new URL('../examples/workflows/reading-list.json', import.meta.url), 'utf8'),
    )
    await withClient(dir, { ...policy, allowPandoc: true }, async (c) => {
      await assert.rejects(runWorkflow(c, doc, { markdown: 'x'.repeat(65) }), /INCOMPATIBLE_VALUE/)
      assert.equal(apps.state.reads, 0)
      assert.deepEqual(await runWorkflow(c, doc, { markdown: '# **Systems**' }), {
        confirmed: 'Reading · Systems',
      })
    })
    assert.equal(apps.state.reads, 1)
    assert.deepEqual(
      (await apps.read()).map((n) => n.title),
      [demonstration, 'Reading · Systems'],
    )
  },
)
