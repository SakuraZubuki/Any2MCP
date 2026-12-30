import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { locate, readUsage } from '../dist/help/recipes.js'
import { withClient, call, pipe } from '../dist/client.js'

const exec = promisify(execFile)
const learn = async (program, file, tools) => {
  const { stdout } = await exec(
    process.execPath,
    ['dist/cli.js', 'learn-help', program, file, '--tools', tools],
    { timeout: 30000 },
  )
  return JSON.parse(stdout)
}

test(
  'learn-help CLI to real stdio MCP, with scoped grants and cross-program calls',
  { timeout: 60000 },
  async (t) => {
    const tmp = await mkdtemp(join(tmpdir(), 'any2mcp-help-'))
    t.after(() => rm(tmp, { recursive: true, force: true }))
    const toolsDir = join(tmp, 'tools')
    const candidate = await learn('notebook', 'examples/help/notebook.txt', toolsDir)
    assert.equal(candidate.report.options[0].name, '--format')
    assert.deepEqual(candidate.files, [])
    assert.deepEqual(await readdir(tmp), [])
    const registered = []
    for (const program of ['jq', 'python_json']) {
      const binary = await locate(program).catch(() => undefined)
      if (!binary) continue
      const file = join(tmp, program + '.txt')
      const help = await readUsage(program, binary)
      await writeFile(file, help)
      const { report, files } = await learn(program, file, toolsDir)
      assert.equal(files.length, report.verified)
      for (const path of files) {
        const manifest = JSON.parse(await readFile(path, 'utf8'))
        assert.equal(manifest.contract.program, program)
        assert.equal(manifest.contract.evidence.sourceDigest, report.sourceDigest)
        registered.push(manifest.name)
      }
    }
    const policy = { allowOrigin: [], allowWrite: [], allowHelp: ['jq', 'python_json'] }
    if (!registered.length) {
      t.diagnostic('No supported local CLI. Candidate report verified.')
      return
    }
    await withClient(toolsDir, policy, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((t) => t.name).sort(), registered.slice().sort())
      for (const { name, annotations, inputSchema } of tools) {
        assert.equal(annotations.readOnlyHint, true)
        const input = { text: '[true, null, 2]' }
        if (name.endsWith('_indent')) {
          assert.deepEqual(inputSchema.properties.width.enum, ['2', '4'])
          input.width = '2'
          await assert.rejects(call(client, name, { ...input, width: '8' }))
        }
        if (name === 'help_jq_unquote_text') input.text = '"Hello"'
        const output = await call(client, name, input)
        if (name === 'help_jq_unquote_text') assert.equal(output.text, 'Hello')
        else if (name === 'help_jq_quote_text') assert.equal(JSON.parse(output.text), input.text)
        else assert.deepEqual(JSON.parse(output.text), [true, null, 2])
      }
      if (
        registered.includes('help_jq_sort_keys') &&
        registered.includes('help_python_json_compact')
      ) {
        const value = await pipe(
          client,
          'help_jq_sort_keys.text',
          'help_python_json_compact.text',
          { text: '{"z": 3, "a": 2}' },
        )
        assert.deepEqual(value, { text: '{"a":2,"z":3}' })
      }
    })
    const selected = registered[0]
    await withClient(toolsDir, { ...policy, only: [selected] }, async (client) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        [selected],
      )
      if (registered.length > 1) await assert.rejects(call(client, registered[1], { text: '{}' }))
      await assert.rejects(call(client, selected, { text: '{}', args: [] }))
    })
    if (
      registered.some((n) => n.startsWith('help_jq_')) &&
      registered.some((n) => n.startsWith('help_python_json_'))
    ) {
      await withClient(toolsDir, { ...policy, allowHelp: ['jq'] }, async (client) => {
        assert.ok((await client.listTools()).tools.every((t) => t.name.startsWith('help_jq_')))
        await assert.rejects(call(client, 'help_python_json_compact', { text: '{}' }))
      })
    }
  },
)
