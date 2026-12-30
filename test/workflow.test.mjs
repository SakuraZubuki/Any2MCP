import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { learnedLab, demonstration } from '../examples/demo.mjs'
import { withClient, call, pipe } from '../dist/client.js'
const exec = promisify(execFile)
const cli = (...args) => exec(process.execPath, ['dist/cli.js', ...args], { timeout: 30000 })

test('live software to MCP', { timeout: 120000 }, async (t) => {
  const { apps, dir, policy, cleanup } = await learnedLab()
  t.after(cleanup)
  const original = apps.state.html
  const notes = async () => (await apps.read()).map((n) => n.title)
  const expected = [demonstration]
  await t.test('learn from a real submission without retaining values', async () => {
    assert.deepEqual(await notes(), expected)
    const raw = await readFile(join(dir, 'save_note.json'), 'utf8')
    assert.ok(!raw.includes(demonstration))
    const manifest = JSON.parse(raw)
    assert.equal(manifest.evidence.source, 'observed-submit')
    assert.deepEqual(manifest.contract.inputs, [{ name: 'title', min: 1, max: 100 }])
  })
  await t.test('no write tools by default, even if the origin was allowed', async () => {
    await withClient(dir, { ...policy, allowWrite: [] }, async (c) => {
      const { tools } = await c.listTools()
      assert.deepEqual(
        tools.map((t) => t.name),
        ['make_title'],
      )
      await assert.rejects(call(c, 'save_note', { title: 'forbidden' }))
      await assert.rejects(pipe(c, 'make_title.title', 'save_note.title', { topic: 'x' }))
      assert.equal(apps.state.reads, 0)
      assert.deepEqual(await notes(), expected)
    })
  })
  await withClient(dir, policy, async (c) => {
    const run = (topic) => pipe(c, 'make_title.title', 'save_note.title', { topic })
    await t.test('two tools carry real input, output and side-effect metadata', async () => {
      const { tools } = await c.listTools()
      assert.equal(tools.length, 2)
      const read = tools.find((t) => t.name === 'make_title')
      const write = tools.find((t) => t.name === 'save_note')
      assert.equal(read.annotations.readOnlyHint, true)
      assert.equal(write.annotations.readOnlyHint, false)
      assert.equal(write.annotations.idempotentHint, false)
      assert.equal(read.outputSchema.properties.title.type, 'string')
      assert.equal(write.inputSchema.properties.title.maxLength, 100)
      assert.deepEqual(write.inputSchema.required, ['title'])
    })
    await t.test('reject invalid data and edges before writing', async () => {
      for (const args of [
        {},
        { title: 11 },
        { title: '' },
        { title: 'x'.repeat(101) },
        { title: 'extra', flag: 'x' },
        { title: 'a\nb' },
      ]) {
        await assert.rejects(call(c, 'save_note', args))
      }
      await assert.rejects(pipe(c, 'save_note.confirmed', 'make_title.topic', { title: 'test' }))
      await assert.rejects(pipe(c, 'make_title.absent', 'save_note.title', { topic: 'test' }))
      assert.deepEqual(await notes(), expected)
      assert.equal(apps.state.reads, 0)
    })
    await t.test('fail closed if an upstream result violates the contract', async () => {
      apps.state.malformed = true
      try {
        await assert.rejects(run('invalid'), /READ_FAILED/)
      } finally {
        apps.state.malformed = false
      }
      assert.deepEqual(await notes(), expected)
    })
    await t.test(
      '20 consecutive previously unseen inputs, exactly one persisted note per call',
      async () => {
        const start = apps.state.reads
        for (let i = 0; i < 20; i++) {
          const topic =
            ['协作', 'x & y = ?', '<strong>literal</strong>', '🧭', '"quote" / #'][i % 5] + ' ' + i
          const title = 'Reading · ' + topic
          assert.deepEqual(await run(topic), { confirmed: title })
          expected.push(title)
          assert.deepEqual(await notes(), expected)
        }
        assert.equal(apps.state.reads - start, 20)
      },
    )
    await t.test('semantic locator survives cosmetic change', async () => {
      apps.state.html = original.replace('Reading list', 'Notebook v2')
      try {
        await call(c, 'save_note', { title: 'Layout stable' })
      } finally {
        apps.state.html = original
      }
      expected.push('Layout stable')
      assert.deepEqual(await notes(), expected)
    })
    await t.test('constraint drift blocks submission before it writes', async () => {
      apps.state.html = original.replace('maxlength="100"', 'maxlength="90"')
      assert.notEqual(apps.state.html, original)
      try {
        await assert.rejects(
          call(c, 'save_note', { title: 'should not write' }),
          /PRECONDITION_FAILED/,
        )
      } finally {
        apps.state.html = original
      }
      assert.deepEqual(await notes(), expected)
    })
    await t.test('lost confirmation reports uncertainty and never retries a write', async () => {
      apps.state.html = original.replace('output.textContent', 'output.dataset.missing')
      assert.notEqual(apps.state.html, original)
      try {
        await assert.rejects(call(c, 'save_note', { title: 'Ambiguous' }), /OUTCOME_UNKNOWN/)
      } finally {
        apps.state.html = original
      }
      expected.push('Ambiguous')
      assert.deepEqual(await notes(), expected)
    })
  })
  await t.test(
    'generated configuration starts the MCP from a different working directory',
    async () => {
      const raw = await cli('config', '--tools', dir, '--allow-origin', apps.titles)
      const config = JSON.parse(raw.stdout).mcpServers.any2mcp
      const client = new Client({ name: 'external-client', version: '1.0.0' })
      try {
        await client.connect(new StdioClientTransport({ ...config, cwd: dir }))
        assert.deepEqual(await call(client, 'make_title', { topic: 'Single' }), {
          title: 'Reading · Single',
        })
        assert.deepEqual(
          (await client.listTools()).tools.map((t) => t.name),
          ['make_title'],
        )
      } finally {
        await client.close()
      }
    },
  )
  await t.test('CLI import, inspect, pipe and list exercise actual command parsing', async () => {
    const subdir = join(dir, 'other')
    const tools = ['--tools', subdir]
    await cli('import', 'examples/titles.openapi.json', '--origin', apps.titles, ...tools)
    const info = await cli('inspect', ...tools)
    assert.equal(JSON.parse(info.stdout)[0].name, 'make_title')
    const { stdout } = await cli('list', ...tools, '--allow-origin', apps.titles)
    assert.equal(JSON.parse(stdout).tools.length, 1)
    const res = await cli(
      'pipe',
      'make_title.title',
      'save_note.title',
      '{"topic":"CLI"}',
      '--tools',
      dir,
      '--allow-origin',
      apps.titles,
      '--allow-origin',
      apps.notebook,
      '--allow-write',
      'save_note',
    )
    assert.deepEqual(JSON.parse(res.stdout), { confirmed: 'Reading · CLI' })
    expected.push('Reading · CLI')
    assert.deepEqual(await notes(), expected)
  })
})
