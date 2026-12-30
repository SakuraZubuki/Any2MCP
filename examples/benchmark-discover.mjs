import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const dir = await mkdtemp(join(tmpdir(), 'any2mcp-pool-'))
const client = new Client({ name: 'catalog-comparison', version: '1' })
const path = (name) => fileURLToPath(new URL(name, import.meta.url))
const run = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, [path('../dist/cli.js'), ...args], {
        cwd: dir,
        timeout: 240000,
      })
    ).stdout,
  )
const office = process.argv.includes('--with-office')
try {
  const kit = await run('learn-kit', '--out', 'tools', ...(office ? ['--with-office'] : []))
  // Authorize only the built-in test recipe families. Never derive flags from a manifest.
  const packs = [
    'column',
    'cut',
    'expand',
    'fmt',
    'fold',
    'head',
    'iconv',
    'jq',
    'nl',
    'paste',
    'plutil',
    'rev',
    'sort',
    'tail',
    'textutil',
    'tr',
    'uconv',
    'unexpand',
    'uniq',
    'wc',
  ]
  const flags = [
    ...packs.flatMap((name) => ['--allow-pack', name]),
    '--allow-help',
    'jq',
    '--allow-help',
    'python_json',
    '--allow-pandoc',
    ...(office ? ['--allow-office'] : []),
  ]
  const result = await run(
    'generate',
    path('./generate/distinct.json'),
    '--tools',
    'tools',
    '--confirm-samples',
    '--discover',
    '--out',
    'bundle',
    ...flags,
  )
  assert.equal(result.pool.length, kit.total)
  assert.deepEqual(
    result.selected.map((t) => t.name),
    ['sort_unique'],
  )
  const config = JSON.parse(await readFile(join(dir, 'bundle', 'mcp.json'), 'utf8')).mcpServers
    .any2mcp
  assert.deepEqual(config.args.slice(config.args.indexOf('--only')), [
    '--only',
    'sort_unique',
    '--allow-pack',
    'sort',
  ])
  await client.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    ['distinct_records'],
  )
  for (let i = 0; i < 20; i++) {
    const items = ['T' + i, 'A' + (20 - i), '甲' + i, 'T' + i, 'A' + (20 - i), 'Item ' + i]
    const expected =
      [...new Set(items)]
        .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
        .join('\n') + '\n'
    const response = await client.callTool({
      name: 'distinct_records',
      arguments: { records: items.join('\n') + (i % 2 ? '\n' : '') },
    })
    assert.deepEqual(response.structuredContent, { result: expected })
  }
  console.log(
    JSON.stringify(
      {
        tested: kit.total,
        providers: kit.providers,
        selected: result.selected[0].name,
        removed: result.discarded,
        search: result.search,
        verification: result.verification,
        newInputs: 20,
      },
      null,
      2,
    ),
  )
} finally {
  await client.close()
  await rm(dir, { recursive: true, force: true })
}
