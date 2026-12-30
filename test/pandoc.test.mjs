import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { capability, loadTools } from '../dist/capability.js'
import { convert } from '../dist/pandoc.js'
import { learnedLab, demonstration } from '../examples/demo.mjs'
import { withClient, pipe, call } from '../dist/client.js'
const installed = spawnSync('pandoc', ['--version']).status === 0

test(
  'use discovered Pandoc operations with a real browser action',
  { skip: !installed && 'Pandoc optional' },
  async (t) => {
    const { apps, dir, policy, cleanup } = await learnedLab()
    t.after(cleanup)
    await promisify(execFile)(process.execPath, ['dist/cli.js', 'learn-pandoc', '--tools', dir])
    const tools = await loadTools(dir)
    const name = 'pandoc_gfm_to_plain'
    const file = join(dir, name + '.json')
    const gfm = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(gfm.evidence.source, 'verified-conversion')
    assert.equal(gfm.contract.from, 'gfm')
    assert.throws(() =>
      capability.parse({ ...gfm, contract: { ...gfm.contract, executable: 'other' } }),
    )
    await assert.rejects(convert({ ...gfm.contract, version: '0.0' }, 'Hello'), /version changed/)
    await withClient(dir, policy, async (client) => {
      assert.equal((await client.listTools()).tools.length, 2)
    })
    await withClient(dir, { ...policy, allowPandoc: true }, async (client) => {
      assert.equal((await client.listTools()).tools.length, tools.length)
      assert.deepEqual(await call(client, name, { text: '**立夏**' }), { text: '立夏' })
      await assert.rejects(call(client, name, { text: 'intro', flags: ['-v'] }))
      const saved = await pipe(client, name + '.text', 'save_note.title', {
        text: '## Hello **MCP**',
      })
      assert.deepEqual(saved, { confirmed: 'Hello MCP' })
      assert.deepEqual(
        (await apps.read()).map((n) => n.title),
        [demonstration, 'Hello MCP'],
      )
    })
  },
)
