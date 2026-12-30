import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { showcase } from '../examples/showcase.mjs'
import { withClient, call } from '../dist/client.js'
import { runtimeFor } from '../dist/server.js'
import { learnedLab } from '../examples/demo.mjs'
import { fromLocalTool } from '../dist/capability.js'
import { compileDesktop, demoApp } from '../dist/desktop/index.js'

const cli = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args], { timeout: 60000 }))
      .stdout,
  )
test('publish only a workflow, with underlying permissions required and no component tools visible', async (t) => {
  const { apps, policy, dir, cleanup } = await learnedLab()
  t.after(cleanup)
  const file = 'examples/workflows/note.json'
  const limited = { ...policy, workflow: [file] }
  await assert.rejects(runtimeFor(dir, { ...limited, allowWrite: [] }), /NOT_AUTHORIZED/)
  await assert.rejects(
    runtimeFor(dir, { ...limited, workflow: [file, file] }),
    /Duplicate workflow/,
  )
  const flags = [
    '--tools',
    dir,
    '--allow-origin',
    apps.titles,
    '--allow-origin',
    apps.notebook,
    '--allow-write',
    'save_note',
  ]
  const config = await cli('config', ...flags, '--workflow', file)
  assert.ok(config.mcpServers.any2mcp.args.some((a) => a.endsWith('/examples/workflows/note.json')))
  assert.equal((await cli('plan', file, ...flags)).steps.at(-1).effect, 'write')
  assert.equal((await apps.read()).length, 1)
  await withClient(dir, limited, async (c) => {
    const { tools } = await c.listTools()
    assert.deepEqual(
      tools.map((t) => t.name),
      ['note'],
    )
    assert.equal(tools[0].annotations.readOnlyHint, false)
    assert.equal(tools[0].outputSchema.properties.confirmed.type, 'string')
    await assert.rejects(call(c, 'save_note', { title: 'Hidden' }))
    await assert.rejects(call(c, 'note', { topic: 'Untrusted', unknown: 'not allowed' }))
    assert.equal(apps.state.reads, 0)
    assert.deepEqual(await call(c, 'note', { topic: 'Composed' }), {
      confirmed: 'Reading · Composed',
    })
    assert.equal(apps.state.reads, 1)
    assert.equal((await apps.read()).length, 2)
  })
})
test('desktop identity and provenance are constrained even without a Mac', () => {
  const tool = compileDesktop({
    app: demoApp,
    version: '1',
    controls: [{ id: 'lines', title: 'Lines' }],
    types: [],
    commands: [],
  }).tools[0]
  const manifest = fromLocalTool(tool)
  assert.equal(manifest.origin, 'desktop:' + demoApp)
  assert.equal(manifest.evidence.source, 'desktop-interface')
  assert.throws(() => fromLocalTool({ ...tool, name: 'other' }))
})

test(
  'CLI discovers local packs, checks scoped permissions, plans and runs a graph',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-packs-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const learned = await cli('learn-packs', '--tools', dir)
    if (
      !learned.files.some((f) => f.endsWith('sort_unique.json')) ||
      !learned.files.some((f) => f.endsWith('wc_bytes.json'))
    )
      return t.skip('Needs sort and wc')
    const file = 'examples/workflows/line-review.json'
    const flags = ['--tools', dir, '--allow-pack', 'sort', '--allow-pack', 'wc']
    const input = JSON.stringify({ text: 'b\na\nb\n' })
    await assert.rejects(cli('plan', file, '--tools', dir, '--allow-pack', 'wc'), /NOT_AUTHORIZED/)
    const plan = await cli('plan', file, ...flags)
    assert.equal(plan.steps.length, 3)
    assert.equal(plan.steps[1].dependsOn[0], 'unique')
    assert.deepEqual(await cli('run', file, input, ...flags), { uniqueLines: '2', utf8Bytes: '4' })
    const { tools } = await cli('list', ...flags, '--workflow', file)
    assert.deepEqual(
      tools.map((t) => t.name),
      ['line_review'],
    )
    assert.equal(tools[0].annotations.readOnlyHint, true)
    assert.deepEqual(await cli('call', 'line_review', input, ...flags, '--workflow', file), {
      uniqueLines: '2',
      utf8Bytes: '4',
    })
  },
)

test(
  'compose CLI, document conversion and a multi-step web submission',
  { skip: process.platform === 'win32' || spawnSync('pandoc', ['--version']).status !== 0 },
  async () => {
    const out = await showcase()
    assert.equal(out.readBack.owner, 'Alice Chen')
    assert.equal(out.result.words, '3')
  },
)
