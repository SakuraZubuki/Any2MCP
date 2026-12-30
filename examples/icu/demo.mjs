import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { call, withClient } from '../../dist/client.js'
import { verifySuite } from '../../dist/verification/index.js'
import { validation } from './validation.mjs'

const dir = await mkdtemp(join(tmpdir(), 'any2mcp-icu-'))
const tools = join(dir, 'tools')
const file = (path) => fileURLToPath(new URL(path, import.meta.url))
const cli = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, [file('../../dist/cli.js'), ...args], {
        timeout: 60000,
      })
    ).stdout,
  )
const client = new Client({ name: 'icu-validation', version: '1' })
try {
  const { report } = await cli('discover-icu', '--tools', tools).catch((error) => {
    if (error.stdout) return JSON.parse(error.stdout)
    throw error
  })
  const { status, version, listed, reviewed, verified, skipped, checks } = report
  const summary = { status, version, listed, reviewed, verified, skipped }
  if (!verified) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    const cases = checks
      .filter((check) => check.status === 'verified')
      .map(({ name }) => {
        const [input, expected] = validation[name]
        return { name, tool: name, input: { text: input }, expected: { text: expected } }
      })
    const run = await withClient(tools, { allowOrigin: [], allowWrite: [], allowIcu: true }, (c) =>
      verifySuite(c, { version: 1, cases }),
    )
    assert.equal(run.summary.passed, verified)
    const result = { ...summary, validation: run.summary }
    const needed = ['icu_han_latin', 'icu_pinyin_numeric']
    if (needed.every((name) => cases.some((c) => c.tool === name))) {
      const bundle = join(dir, 'bundle')
      const generated = await cli(
        'generate',
        file('task.json'),
        '--tools',
        tools,
        '--out',
        bundle,
        '--confirm-samples',
        '--allow-icu',
        ...needed.flatMap((name) => ['--only', name]),
      )
      const { mcpServers } = JSON.parse(await readFile(join(bundle, 'mcp.json'), 'utf8'))
      await client.connect(new StdioClientTransport(mcpServers.any2mcp))
      assert.deepEqual(
        (await client.listTools()).tools.map((tool) => tool.name),
        ['catalog_pinyin'],
      )
      const lookup = await call(client, 'catalog_pinyin', { place: '北京大学' })
      assert.deepEqual(lookup, { romanized: 'bei3 jing1 da4 xue2' })
      result.workflow = {
        steps: generated.plan.steps.map((s) => s.tool),
        verified: generated.verification.passed,
        lookup,
      }
    }
    console.log(JSON.stringify(result, null, 2))
  }
} finally {
  await client.close()
  await rm(dir, { recursive: true, force: true })
}
