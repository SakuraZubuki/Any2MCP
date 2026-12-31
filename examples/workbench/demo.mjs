import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, copyFile, writeFile, readFile, realpath, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { libraryImage } from '../sqlite/sample.mjs'
import { cases } from './cases.mjs'

const options = new Command()
  .option('--out <folder>', 'keep a new private example directory')
  .option('--live', 'open an interactive read-only MCP client after verification')
  .option('--installed', 'use the reviewed any2mcp package installed in the current npm project')
  .parse()
  .opts()
const local = (file) => fileURLToPath(new URL(file, import.meta.url))
const cli = options.installed
  ? resolve('node_modules/any2mcp/dist/cli.js')
  : local('../../dist/cli.js')
async function destination() {
  if (!options.out) return mkdtemp(join(tmpdir(), 'any2mcp-workbench-'))
  const dir = resolve(options.out)
  await mkdir(dirname(dir), { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 })
  return dir
}
const root = await realpath(await destination())
const run = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(process.execPath, [cli, ...args], { cwd: root, timeout: 180000 }))
      .stdout,
  )
const load = async (file) => JSON.parse(await readFile(file, 'utf8'))
const save = (p, value) =>
  writeFile(join(root, p), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
const client = new Client({ name: 'workbench-verifier', version: '1' })
try {
  await mkdir(join(root, 'samples'), { mode: 0o700 })
  await writeFile(join(root, 'books.sqlite'), await libraryImage(true), { flag: 'wx', mode: 0o600 })
  await copyFile(local('../dataset/halls.tsv'), join(root, 'halls.tsv'))
  const tools = ['--tools', 'sources']
  await run('learn-packs', ...tools)
  await run(
    'learn-dataset',
    'books.sqlite',
    '--name',
    'book',
    '--column',
    '书名',
    '--column',
    '展厅代码',
    ...tools,
  )
  await run('learn-dataset', 'halls.tsv', '--name', 'hall', '--column', '馆名', ...tools)
  const vimFile = local('../vim-chain/lines.json')
  const vim = await run(
    'learn-vim',
    '--name',
    'normalize_codes',
    '--examples',
    vimFile,
    '--confirm-vim',
    '--max-steps',
    '2',
    ...tools,
  )
  assert.deepEqual(vim.steps, ['lowercase', 'sort_unique'])
  const catalog = (...names) => names.map((name) => ({ kind: 'catalog', name }))
  const pair = ([input, output]) => ({ input: { text: input }, output: { result: output } })
  const titles = ['长河', '海风', '远山'],
    venues = ['东馆', '西馆', '北馆']
  const books = (locate) =>
    titles.map((title, i) => ({
      input: { id: '00' + (i + 1) },
      output: locate ? { title, venue: venues[i] } : { title },
    }))
  const jobs = [
    await load(local('../generate/scores.json')),
    await load(local('../generate/review.json')),
    {
      version: 1,
      name: 'part_codes',
      sources: catalog('normalize_codes'),
      examples: (await load(vimFile)).map(({ input, output }) => pair([input, output])),
    },
    {
      version: 1,
      name: 'simplify_chinese',
      sources: catalog('uconv_chinese'),
      examples: [
        ['漢字', '汉字'],
        ['電腦', '电脑'],
        ['測試資料', '测试资料'],
      ].map(pair),
    },
    { version: 1, name: 'book_title', sources: catalog('book'), examples: books(false) },
    { version: 1, name: 'locate_book', sources: catalog('book', 'hall'), examples: books(true) },
  ]
  const files = jobs.map((t) => 'samples/' + t.name + '.json')
  for (const [i, job] of jobs.entries()) await save(files[i], job)
  const grants = [
    '--allow-pack',
    'sort',
    '--allow-pack',
    'cut',
    '--allow-pack',
    'wc',
    '--allow-pack',
    'uconv',
    '--allow-vim',
    '--allow-dataset',
    'books.sqlite',
    '--allow-dataset',
    'halls.tsv',
    '--confirm-samples',
  ]
  const report = await run('generate', ...files, ...tools, ...grants, '--out', 'bundle')
  assert.equal(report.tasks.length, jobs.length)
  const gateway = (await load(join(root, 'bundle/gateway.json'))).mcpServers.any2mcp
  assert.ok(gateway.args.includes(report.pin))
  await client.connect(new StdioClientTransport({ ...gateway, cwd: tmpdir() }))
  const exposed = (await client.listTools()).tools
  assert.deepEqual(
    exposed.map((t) => t.name),
    jobs.map((t) => t.name),
  )
  const results = []
  for (const { name, input, expected } of cases()) {
    const reply = await client.callTool({ name, arguments: input })
    assert.deepEqual(reply.structuredContent, expected, name + ': ' + JSON.stringify(reply.content))
    results.push({ name, input, output: reply.structuredContent })
  }
  const hidden = await client.callTool({ name: 'book', arguments: { key: '001' } })
  assert.equal(hidden.isError, true)
  const diagnosis = await run(
    'refresh',
    ...files,
    '--bundle',
    'bundle',
    '--pin',
    report.pin,
    ...grants,
  )
  assert.equal(diagnosis.status, 'healthy')
  const verified = diagnosis.tasks.reduce((n, t) => n + t.diagnosis.summary.passed, 0)
  assert.equal(verified, 18)
  await save('replays.json', results)
  await save('check.json', diagnosis)
  const template = await readFile(local('index.html'), 'utf8')
  const content = JSON.stringify({ report, results, verified }).replaceAll('<', '\\u003c')
  await writeFile(
    join(root, 'index.html'),
    template.replace('@@DATA@@', () => content),
    { flag: 'wx', mode: 0o600 },
  )
  console.log(
    JSON.stringify(
      {
        tasks: exposed.map((t) => t.name),
        verified,
        newInputs: results.length,
        maintenance: diagnosis.status,
        configuration: options.out ? join(root, 'bundle/gateway.json') : undefined,
        index: options.out ? join(root, 'index.html') : undefined,
        clientSettingsChanged: false,
      },
      null,
      2,
    ),
  )
  if (options.live) {
    const { withTrial } = await import('../trial/app.mjs')
    const examples = Object.fromEntries(
      jobs.map(({ name }) => [name, results.find((r) => r.name === name).input]),
    )
    await withTrial(gateway, { examples })
  }
} finally {
  await client.close()
  if (!options.out) await rm(root, { recursive: true, force: true })
}
