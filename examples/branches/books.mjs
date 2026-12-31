import assert from 'node:assert/strict'
import { Command } from 'commander'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { commands, using } from '../walkthrough/support.mjs'
import { startLibrary } from '../rpc/service.mjs'

const opts = new Command()
  .requiredOption('--out <new-directory>')
  .option('--installed')
  .parse()
  .opts()
const folder = resolve(opts.out)
await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
await mkdir(folder, { mode: 0o700 })
const { run, save, read } = commands(await realpath(folder), opts.installed)
const document = JSON.parse(await readFile(new URL('../rpc/openrpc.json', import.meta.url), 'utf8'))
// Narrow the two codes to this fixture's published input lengths. Do not
// use candidate trial errors as a mechanism for discovering valid inputs.
for (const method of document.methods) {
  const n = { lookupBook: 3, lookupHall: 4 }[method.name]
  if (n)
    method.params = [
      { name: 'code', required: true, schema: { type: 'string', minLength: n, maxLength: n } },
    ]
}
await save('books.json', document)
const methods = ['formatTitle', 'lookupHall', 'lookupBook']
const row = (id, style, title, location) => ({ input: { id, style }, output: { title, location } })
const q = {
  version: 1,
  name: 'book_label',
  maxSteps: 3,
  sources: methods.map((name) => ({ kind: 'catalog', name })),
  examples: [
    row('001', 'book', '《长河》', '东馆'),
    row('002', 'plain', '海风', '西馆'),
    row('003', 'plain', '远山', '北馆'),
    row('004', 'book', '《秋日》', '南馆'),
  ],
}
const checks = [
  row('001', 'plain', '长河', '东馆'),
  row('002', 'book', '《海风》', '西馆'),
  row('003', 'book', '《远山》', '北馆'),
  row('004', 'plain', '秋日', '南馆'),
]
await save('find.json', q)
const app = await startLibrary()
try {
  const tools = ['--tools', 'tools']
  await run(
    'import-rpc',
    'books.json',
    '--url',
    app.url,
    ...methods.flatMap((m) => ['--method', m]),
    ...tools,
  )
  assert.equal(app.requests.length, 0)
  const report = await run(
    'discover',
    'find.json',
    ...tools,
    '--allow-origin',
    app.origin,
    ...methods.flatMap((m) => ['--allow-rpc', m, '--only', m]),
    '--confirm-samples',
    '--confirm-handoffs',
    '--out',
    'bundle',
  )
  const {
    discovery: { graph, depth, bindings },
    verification,
  } = report
  assert.equal(depth, 3)
  assert.equal(bindings, 1)
  assert.equal(verification.passed, 4)
  assert.deepEqual(Object.fromEntries(graph.steps.map((s) => [s.tool, s.args])), {
    lookupBook: { code: 'input.id' },
    lookupHall: { code: 'lookupBook.hall' },
    formatTitle: { title: 'lookupBook.title', style: 'input.style' },
  })
  assert.deepEqual(graph.outputs, { location: 'lookupHall.name', title: 'formatTitle.formatted' })
  const svc = (await read('bundle/mcp.json')).mcpServers.any2mcp
  for (const part of [checks.slice(0, 2), checks.slice(2)])
    await using(svc, async ({ client, request, call }) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        [q.name],
      )
      const before = app.requests.length
      assert.equal((await request(q.name, { id: '001', style: 'xml' })).isError, true)
      assert.equal(app.requests.length, before)
      for (const { input, output } of part) {
        const count = app.requests.length
        assert.deepEqual(await call(q.name, input), output)
        assert.deepEqual(
          app.requests
            .slice(count)
            .map((r) => r.method)
            .sort(),
          [...methods].sort(),
        )
      }
    })
  const summary = {
    task: q.name,
    depth,
    bindings,
    checked: verification.passed,
    newCombinations: checks.length,
    lookupsPerCall: 1,
    invalidStyleRefused: true,
  }
  await save('checks.json', summary)
  console.log(JSON.stringify(summary, null, 2))
} finally {
  await app.close()
}
