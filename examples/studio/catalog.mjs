import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises'
import { Command } from 'commander'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { testGrants } from './permissions.mjs'

const opts = new Command()
  .requiredOption(
    '--out <directory>',
    'new private directory for this catalog and its generated service',
  )
  .option('--installed', 'use a trusted local npm installation in the current project')
  .option('--with-office', 'also test and approve the fixed LibreOffice filters')
  .parse()
  .opts()
const file = (path) => fileURLToPath(new URL(path, import.meta.url))
const cli = opts.installed ? resolve('node_modules/any2mcp/dist/cli.js') : file('../../dist/cli.js')
const dest = resolve(opts.out)
await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
await mkdir(dest, { mode: 0o700 })
const root = await realpath(dest)
const save = (name, data) =>
  writeFile(join(root, name), JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
const run = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(process.execPath, [cli, ...args], { cwd: root, timeout: 240000 }))
      .stdout,
  )
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
async function client(config, action) {
  const c = new Client({ name: 'any2mcp-catalog-demo', version: '1' })
  try {
    await c.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
    const call = async (name, args) => {
      const result = await c.callTool({ name, arguments: args }, undefined, { timeout: 240000 })
      assert.ok(!result.isError, result.content[0]?.text)
      return result.structuredContent
    }
    return await action(c, call)
  } finally {
    await c.close()
  }
}
const kit = await run('learn-kit', '--out', 'kit', ...(opts.withOffice ? ['--with-office'] : []))
await save('kit-report.json', kit)
const studio = await run(
  'studio-config',
  '--workspace',
  'tasks',
  '--tools',
  'kit',
  '--confirm-samples',
  ...testGrants(opts.withOffice),
)
await save('studio.json', studio)
const { name, examples, maxSteps, maxCalls } = await read(file('../generate/distinct.json'))
const lesson = { name, examples, maxSteps, maxCalls }
await save('lesson.json', lesson)
const decision = await client(studio.mcpServers.any2mcp_studio, async (_, call) => {
  const catalog = await call('a2m_catalog', {})
  assert.equal(catalog.approved, kit.total)
  await save('catalog.json', catalog)
  const task = await call('a2m_learn', lesson)
  assert.deepEqual(
    task.selected.map((t) => t.name),
    ['sort_unique'],
  )
  return task
})
await save('decision.json', decision)
const service = (await read(join(root, 'tasks', decision.config))).mcpServers.any2mcp
assert.deepEqual(service.args.slice(service.args.indexOf('--only')), [
  '--only',
  'sort_unique',
  '--allow-pack',
  'sort',
])
const results = await client(service, async (c, call) => {
  assert.deepEqual(
    (await c.listTools()).tools.map((t) => t.name),
    [name],
  )
  const rows = []
  for (let i = 0; i < 20; i++) {
    const items = ['A' + i, '甲' + (20 - i), 'R' + i, 'A' + i, '甲' + (20 - i), 'Item ' + i]
    const expected =
      [...new Set(items)]
        .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
        .join('\n') + '\n'
    const input = { records: items.join('\n') + (i % 2 ? '\n' : '') }
    const output = await call(name, input)
    assert.deepEqual(output, { result: expected })
    rows.push({ input, output })
  }
  return rows
})
await save('results.json', results)
console.log(
  JSON.stringify(
    {
      approved: kit.total,
      selected: decision.selected[0].name,
      search: decision.search,
      verified: decision.verification.passed,
      newInputs: results.length,
      directory: root,
    },
    null,
    2,
  ),
)
