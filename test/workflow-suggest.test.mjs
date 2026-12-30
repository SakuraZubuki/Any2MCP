import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { suggestWorkflow } from '../dist/workflows/suggest.js'
import { runWorkflow } from '../dist/workflows/index.js'
import { call, withClient } from '../dist/client.js'
import { fromLocalTool, saveTool } from '../dist/capability.js'
import { discoverPandoc } from '../dist/pandoc.js'
import { discoverPacks } from '../dist/toolpacks/index.js'
import { learnedLab, demonstration } from '../examples/demo.mjs'
import { planner } from '../examples/planner.mjs'
import { examples, learnPlanner } from '../examples/showcase.mjs'

async function request(name) {
  return JSON.parse(
    await readFile(new URL('../examples/suggestions/' + name + '.json', import.meta.url), 'utf8'),
  )
}
async function fixture(t) {
  const client = new Client({ name: 'test', version: '1' })
  const server = new McpServer({ name: 'tools', version: '1' })
  const events = []
  const add = (name, input, output, execute, read = true) => {
    server.registerTool(
      name,
      {
        inputSchema: z.strictObject(input),
        outputSchema: z.strictObject(output),
        annotations: { readOnlyHint: read, destructiveHint: !read },
      },
      async (args) => {
        events.push(name)
        return { content: [], structuredContent: execute(args) }
      },
    )
  }
  const str = z.string()
  add('locate', { topic: str }, { sectionId: str }, (x) => ({ sectionId: x.topic.toUpperCase() }))
  add('translate', { sectionId: str }, { title: str.min(2) }, (x) => ({ title: x.sectionId + '!' }))
  add('summarize', { sectionId: str }, { caption: str }, (x) => ({ caption: x.sectionId + '?' }))
  add(
    'save',
    { title: str.min(2), caption: str },
    { receipt: str },
    (x) => ({ receipt: x.title + x.caption }),
    false,
  )
  add('dangerous', { topic: str }, { title: str }, () => ({ title: 'ignored' }), false)
  add('invalid_type', { topic: str }, { title: z.boolean() }, () => ({ title: true }))
  add('invalid_bounds', { topic: str }, { title: str.max(1) }, () => ({ title: 'x' }))
  add('first_rank', { topic: str }, { rank: str }, (x) => ({ rank: x.topic }))
  add('second_rank', { topic: str }, { rank: str }, (x) => ({ rank: x.topic }))
  add('use_rank', { rank: str }, { value: str }, (x) => ({ value: x.rank }))
  add('circle_a', { loopB: str }, { loopA: str }, (x) => ({ loopA: x.loopB }))
  add('circle_b', { loopA: str }, { loopB: str }, (x) => ({ loopB: x.loopA }))
  add('use_loop', { loopA: str }, { final: str }, (x) => ({ final: x.loopA }))
  for (let i = 0; i < 8; i++) add('text_filter_' + i, { text: str }, { text: str }, (args) => args)
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  t.after(async () => {
    await client.close()
    await server.close()
  })
  return { client, events }
}

test('discover a four-step diamond, exclude incompatible providers, reuse shared upstream, execute only on explicit run', async (t) => {
  const { client, events } = await fixture(t)
  const result = await suggestWorkflow(client, {
    target: 'save',
    allowWrite: true,
    inputs: { topic: 'string' },
  })
  assert.deepEqual(events, [])
  assert.deepEqual(
    result.workflow.steps.map((s) => s.tool),
    ['locate', 'translate', 'summarize', 'save'],
  )
  assert.equal(result.workflow.steps.at(-1).write, true)
  assert.equal(result.search.steps, 4)
  assert.equal(result.explanation.length, 5)
  assert.deepEqual(await runWorkflow(client, result.workflow, { topic: 'alpha' }), {
    receipt: 'ALPHA!ALPHA?',
  })
  assert.deepEqual(events, ['locate', 'translate', 'summarize', 'save'])
})

test('highly interchangeable filters stop at the search budget and never select a partial winner', async (t) => {
  const { client, events } = await fixture(t)
  await assert.rejects(
    suggestWorkflow(client, {
      target: 'text_filter_7',
      inputs: { text: 'string' },
      maxSteps: 8,
      via: Array.from({ length: 7 }, (_, i) => 'text_filter_' + i),
    }),
    /SEARCH_LIMIT/,
  )
  assert.deepEqual(events, [])
})

test('reject ties, accept a named disambiguator and refuse unapproved or infeasible graphs', async (t) => {
  const { client, events } = await fixture(t)
  const goal = { target: 'use_rank', inputs: { topic: 'string' } }
  await assert.rejects(suggestWorkflow(client, goal), /AMBIGUOUS_WORKFLOW.*first_rank.*second_rank/)
  await assert.rejects(
    suggestWorkflow(client, { ...goal, via: [{ intent: 'rank' }] }),
    /AMBIGUOUS_INTENT/,
  )
  const result = await suggestWorkflow(client, { ...goal, via: ['first_rank'] })
  assert.deepEqual(
    result.workflow.steps.map((s) => s.tool),
    ['first_rank', 'use_rank'],
  )
  for (const [req, message] of [
    [{ ...goal, via: ['dangerous'] }, /REQUIRED_READ/],
    [{ ...goal, via: ['first_rank', 'first_rank'] }, /INVALID_VIA/],
    [{ ...goal, maxSteps: 9 }, /INVALID_SUGGESTION/],
    [{ ...goal, target: 'use_loop', inputs: {} }, /NO_WORKFLOW/],
    [{ ...goal, target: 'missing' }, /NOT_AUTHORIZED/],
    [{ ...goal, target: 'save' }, /WRITE_PERMISSION/],
    [{ ...goal, target: 'save', allowWrite: true, maxSteps: 3 }, /NO_WORKFLOW/],
    [{ ...goal, inputs: { topic: 'NO_DEMO_VALUES' } }, /^Error: INVALID_SUGGESTION_REQUEST$/],
  ])
    await assert.rejects(suggestWorkflow(client, req), message)
  assert.deepEqual(events, [])
})

test(
  'real stdio title generation discovers the missing application bridge and checks write authorization',
  { timeout: 45000 },
  async (t) => {
    const { apps, dir, policy, cleanup } = await learnedLab()
    t.after(cleanup)
    const req = await request('note')
    await withClient(dir, { ...policy, allowWrite: [] }, async (c) => {
      await assert.rejects(suggestWorkflow(c, req), /NOT_AUTHORIZED/)
    })
    await withClient(dir, policy, async (c) => {
      const result = await suggestWorkflow(c, req)
      assert.deepEqual(
        result.workflow.steps.map((s) => s.tool),
        ['make_title', 'save_note'],
      )
      assert.equal(result.workflow.inputs.topic.maxLength, 64)
      assert.equal(apps.state.reads, 0)
      assert.deepEqual(
        (await apps.read()).map((n) => n.title),
        [demonstration],
      )
      await runWorkflow(c, result.workflow, { topic: 'New input' })
    })
    assert.equal(apps.state.reads, 1)
    assert.deepEqual(
      (await apps.read()).map((n) => n.title),
      [demonstration, 'Reading · New input'],
    )
  },
)

test(
  'real local programs and a demonstrated web workflow, via intent and automatic field propagation',
  { timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-suggest-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const packs = (await discoverPacks()).tools.map(fromLocalTool)
    if (!['sort_unique', 'wc_lines'].every((name) => packs.some((t) => t.name === name)))
      return t.skip('Missing sort or wc')
    for (const tool of packs) await saveTool(dir, tool)
    const policy = { allowOrigin: [], allowWrite: [], allowPack: ['sort', 'wc'] }
    await withClient(dir, policy, async (client) => {
      const result = await suggestWorkflow(client, await request('unique-lines'))
      assert.deepEqual(
        result.workflow.steps.map((s) => s.tool),
        ['sort_unique', 'wc_lines'],
      )
      assert.deepEqual(await runWorkflow(client, result.workflow, { text: 'z\na\nz\n' }), {
        text: '2',
      })
    })
    await t.test(
      'actual CLI generates a reusable artifact and the public MCP exposes only its workflow',
      async (t) => {
        const output = await mkdtemp(join(tmpdir(), 'any2mcp-reviews-'))
        t.after(() => rm(output, { recursive: true, force: true }))
        const path = join(output, 'unique-lines.json')
        const args = [
          'dist/cli.js',
          'suggest',
          'examples/suggestions/unique-lines.json',
          '--tools',
          dir,
          '--allow-pack',
          'sort',
          '--allow-pack',
          'wc',
          '--out',
        ]
        const cli = (out) =>
          promisify(execFile)(process.execPath, [...args, out], { timeout: 15000 })
        await assert.rejects(cli(join(dir, 'wrong.json')), /outside the manifest directory/)
        const review = JSON.parse((await cli(path)).stdout)
        assert.equal(review.search.steps, 2)
        assert.deepEqual(
          review.plan.steps.map((s) => s.tool),
          ['sort_unique', 'wc_lines'],
        )
        assert.equal(review.explanation.length, 2)
        await assert.rejects(cli(path), /EEXIST/)
        const generated = JSON.parse(await readFile(path, 'utf8'))
        assert.deepEqual(
          generated.steps.map((s) => s.tool),
          ['sort_unique', 'wc_lines'],
        )
        await withClient(dir, { ...policy, workflow: [path] }, async (client) => {
          assert.deepEqual(
            (await client.listTools()).tools.map((t) => t.name),
            ['unique_lines'],
          )
          await assert.rejects(call(client, 'sort_unique', { text: 'hidden' }))
          assert.deepEqual(await call(client, 'unique_lines', { text: 'x\ny\nz\nx\n' }), {
            text: '3',
          })
        })
      },
    )
    await t.test('merge independently transformed fields before scheduling', async (t) => {
      if (
        spawnSync('pandoc', ['--version']).status !== 0 ||
        !packs.some((t) => t.name === 'tr_squeeze_blanks')
      )
        return t.skip('Pandoc or tr optional')
      for (const tool of await discoverPandoc()) await saveTool(dir, tool)
      const app = await planner()
      t.after(() => app.close())
      await learnPlanner(app, dir)
      await withClient(
        dir,
        {
          allowOrigin: [app.url],
          allowWrite: ['schedule'],
          allowPack: ['tr', 'wc'],
          allowPandoc: true,
        },
        async (c) => {
          const result = await suggestWorkflow(c, await request('schedule'))
          assert.deepEqual(result.workflow.inputs.track.enum.slice().sort(), [
            'design',
            'research',
            'systems',
          ])
          assert.deepEqual(result.workflow.steps.at(-1).args, {
            title: 'pandoc_gfm_to_plain.text',
            owner: 'tr_squeeze_blanks.text',
            track: 'input.track',
          })
          assert.equal(app.state.posts, 2)
          const resp = await runWorkflow(c, result.workflow, {
            markdown: '## Project **demo**',
            speaker: 'Ava    Chen',
            track: 'systems',
          })
          assert.deepEqual(resp, { confirmed: 'Project demo' })
          assert.deepEqual(await app.read(), [
            ...examples,
            { title: 'Project demo', owner: 'Ava Chen', track: 'systems' },
          ])
          assert.equal(app.state.posts, 3)
        },
      )
    })
  },
)
