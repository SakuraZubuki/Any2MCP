import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { launch } from '../dist/browser.js'
import { withClient, call } from '../dist/client.js'
import { teachFlow } from '../dist/flow.js'
import { flow } from '../dist/flow-contract.js'
import { planner, schedule } from '../examples/planner.mjs'
import { examples, learnPlanner } from '../examples/showcase.mjs'

test(
  'demonstrations compile to a reusable five-step MCP operator',
  { timeout: 90000 },
  async (t) => {
    const app = await planner()
    t.after(app.close)
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-flow-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const tool = await learnPlanner(app, dir)
    const spec = tool.contract
    await t.test(
      'alignment resolves one ambiguous observation without recording typed values',
      async () => {
        assert.equal(spec.demonstrations, 2)
        assert.equal(spec.inputs.length, 3)
        assert.deepEqual(spec.result, { match: 'title', tag: 'strong', reload: true })
        assert.equal(spec.post, '/sessions')
        assert.deepEqual(
          spec.steps.map((s) => s.action),
          ['set', 'set', 'set', 'click', 'click'],
        )
        const text = await readFile(join(dir, 'schedule.json'), 'utf8')
        for (const row of examples)
          for (const typed of [row.title, row.owner]) assert.ok(!text.includes(typed))
        assert.deepEqual(await app.read(), examples)
        assert.throws(() => flow.parse({ ...spec, steps: spec.steps.slice(1) }))
        assert.throws(() => flow.parse({ ...spec, post: '//other' }))
      },
    )
    const saved = [...examples]
    const policy = { allowOrigin: [app.url], allowWrite: ['schedule'] }
    await withClient(dir, policy, async (client) => {
      const run = (row) => call(client, 'schedule', row)
      const row = { title: 'New content', owner: 'Casey', track: 'design' }
      await t.test(
        'choices survive MCP schema generation and reject unseen options before any write',
        async () => {
          const { tools } = await client.listTools()
          assert.equal(tools[0].annotations.readOnlyHint, false)
          assert.deepEqual(tools[0].inputSchema.properties.track.enum, [
            'design',
            'research',
            'systems',
          ])
          await assert.rejects(run({ ...row, track: 'other' }))
          assert.equal(app.state.posts, 2)
        },
      )
      await t.test(
        '20 new submissions with full reload match an independent read of all fields',
        async () => {
          for (let i = 0; i < 20; i++) {
            const next = {
              title: 'Session ' + i + ' · 自动化',
              owner: 'Guest ' + i,
              track: ['systems', 'research', 'design'][i % 3],
            }
            assert.deepEqual(await run(next), { confirmed: next.title })
            saved.push(next)
            assert.equal(app.state.posts, saved.length)
            assert.deepEqual(await app.read(), saved)
          }
        },
      )
      await t.test('existing confirmations cannot disguise duplicate writes', async () => {
        await assert.rejects(run(saved.at(-1)), /OUTCOME_UNKNOWN|PRECONDITION_FAILED/)
        assert.equal(app.state.posts, saved.length)
      })
      await t.test('changed select semantics stop before the first action', async () => {
        const before = app.state.html
        app.state.html = before.replace('>Design</option>', '>Other department</option>')
        assert.notEqual(before, app.state.html)
        try {
          await assert.rejects(run(row), /PRECONDITION_FAILED/)
        } finally {
          app.state.html = before
        }
        assert.equal(app.state.posts, saved.length)
      })
      await t.test('a changed submission destination cannot receive the write', async () => {
        const before = app.state.html
        app.state.html = before.replace("fetch('/sessions',", "fetch('/other',")
        assert.notEqual(before, app.state.html)
        try {
          await assert.rejects(run(row), /OUTCOME_UNKNOWN/)
        } finally {
          app.state.html = before
        }
        assert.deepEqual(await app.read(), saved)
        assert.equal(app.state.posts, saved.length)
      })
    })
  },
)

test('incompatible demonstrations and ambiguous bindings do not produce tools', async (t) => {
  const app = await planner()
  t.after(app.close)
  const browser = await launch()
  t.after(() => browser.close())
  const request = { name: 'ambiguous', url: app.url }
  await assert.rejects(
    teachFlow(browser, request, (p) => schedule(p, examples[0])),
    /No unique/,
  )
  await assert.rejects(
    teachFlow(browser, { ...request, examples: 2 }, async (p, i) => {
      if (i) await p.getByLabel('Presenter').evaluate((e) => e.setAttribute('maxlength', '32'))
      await schedule(p, { ...examples[i], title: 'Example number ' + i })
    }),
    /different steps/,
  )
  assert.equal(app.state.posts, 3)
})
