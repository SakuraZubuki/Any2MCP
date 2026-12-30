import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { libraryProject } from '../examples/rpc/project.mjs'
import { generate } from '../dist/generate/index.js'
import { startLibrary } from '../examples/rpc/service.mjs'
import { authorizedTools } from '../dist/catalog.js'
import { learned, loadTools } from '../dist/capability.js'
import { call, pipe, withClient } from '../dist/client.js'
import { describeRpc, importRpc, isRpcIdentity, rpcContract, runRpc } from '../dist/rpc/index.js'

const file = 'examples/rpc/openrpc.json'
const source = await readFile(file)
const doc = () => JSON.parse(source.toString())
const url = 'http://127.0.0.1:3147/rpc'
const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-rpc-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('OpenRPC import stays offline, reports selection and requires both endpoint and per-tool approval for stdio MCP', async (t) => {
  const app = await startLibrary()
  t.after(app.close)
  const dir = await temp(t)
  const { files, report, authorization } = await cli(
    'import-rpc',
    file,
    '--url',
    app.url,
    '--method',
    'lookupBook',
    '--method',
    'lookupHall',
    '--tools',
    dir,
  )
  assert.equal(authorization, 'none')
  assert.equal(files.length, 2)
  assert.deepEqual(report.summary, { accepted: 2, skipped: 1 })
  assert.deepEqual(report.operations[2], { methodIndex: 2, status: 'skipped' })
  const tools = await loadTools(dir)
  assert.equal(tools.length, 2)
  const base = { allowWrite: [], allowOrigin: [] }
  for (const policy of [
    base,
    { ...base, allowOrigin: [app.origin] },
    { ...base, allowRpc: ['lookupBook'] },
    { ...base, allowOrigin: [app.origin], allowRpc: ['formatTitle'] },
  ])
    assert.deepEqual(authorizedTools(tools, policy), [])
  const allowed = { ...base, allowOrigin: [app.origin], allowRpc: ['lookupBook', 'lookupHall'] }
  assert.deepEqual(
    authorizedTools(tools, { ...allowed, only: ['lookupBook'] }).map((t) => t.name),
    ['lookupBook'],
  )
  await withClient(dir, { ...allowed, allowRpc: ['lookupBook'] }, async (client) => {
    const visible = (await client.listTools()).tools
    assert.deepEqual(
      visible.map((t) => t.name),
      ['lookupBook'],
    )
    assert.equal(visible[0].annotations.readOnlyHint, true)
    await assert.rejects(call(client, 'lookupHall', { code: 'H-10' }))
    await assert.rejects(call(client, 'lookupBook', { code: '001', method: 'lookupHall' }))
    assert.equal(app.requests.length, 0)
    assert.deepEqual(await call(client, 'lookupBook', { code: '001' }), {
      title: '长河',
      hall: 'H-10',
    })
    await assert.rejects(call(client, 'lookupBook', { code: '999' }), /RPC_FAILED/)
  })
  await withClient(dir, allowed, async (client) => {
    assert.deepEqual(await pipe(client, 'lookupBook.hall', 'lookupHall.code', { code: '002' }), {
      name: '西馆',
    })
  })
  assert.deepEqual(
    app.requests.map((r) => r.params),
    [{ code: '001' }, { code: '999' }, { code: '002' }, ['H-20']],
  )
  assert.equal(new Set(app.requests.map((r) => r.id)).size, 4)
  for (const r of app.requests) {
    assert.equal(r.jsonrpc, '2.0')
    assert.equal(typeof r.id, 'string')
    assert.deepEqual(Object.keys(r).sort(), ['id', 'jsonrpc', 'method', 'params'])
  }
})

test('by-position parameters follow the reviewed order, reject unknown arguments, and preserve enum constraints', async (t) => {
  const app = await startLibrary()
  t.after(app.close)
  const {
    tools: [tool],
  } = importRpc(source, app.url, ['formatTitle'])
  const c = tool.contract
  assert.equal(c.paramStructure, 'by-position')
  assert.equal(c.result, 'string')
  assert.deepEqual(c.inputs[1].choices, ['book', 'plain'])
  assert.equal(isRpcIdentity(tool.name, tool.path, c), true)
  assert.equal(isRpcIdentity(tool.name, '/other', c), false)
  assert.equal(isRpcIdentity('lookupBook', tool.path, c), false)
  assert.match(describeRpc(c), /formatTitle/)
  assert.throws(() => learned({ ...tool, origin: 'http://127.0.0.1:12345', path: '/other' }))
  const args = { style: 'book', title: '春山' }
  for (const invalid of [
    { ...args, style: 'wrap' },
    { ...args, title: 123 },
    { ...args, title: 'x'.repeat(81) },
    { ...args, title: '\n' },
    { ...args, title: 'https://example.invalid' },
    { ...args, title: '../books' },
    { ...args, url: app.url },
    { title: '春山' },
  ])
    await assert.rejects(runRpc(app.url, c, invalid), /RPC_INVALID_INPUT/)
  await assert.rejects(runRpc(app.url + '/other', c, args), /RPC_INVALID_BINDING/)
  for (const altered of [
    { ...c, operation: 'writeBook' },
    { ...c, endpoint: 'https://example.invalid/rpc' },
    { ...c, body: 'custom' },
    { ...c, source: { ...c.source, readOnly: false } },
    { ...c, inputs: [c.inputs[0], c.inputs[0]] },
    { ...c, outputs: [...c.outputs, { name: 'other', min: 1, max: 3 }] },
  ]) {
    assert.equal(rpcContract.safeParse(altered).success, false)
    await assert.rejects(runRpc(app.url, altered, args), /RPC_INVALID_BINDING/)
  }
  assert.equal(app.requests.length, 0)
  assert.deepEqual(await runRpc(app.url, c, args), { formatted: '《春山》' })
  assert.deepEqual(app.requests[0].params, ['春山', 'book'])
})

test('OpenRPC rejects ambiguous documents, unsafe methods and unresolved or unsupported schema features before installation', async (t) => {
  const dir = await temp(t)
  const choose = (d) => importRpc(d, url, ['lookupBook'])
  const learned = choose(source).tools[0].contract
  assert.match(learned.source.documentDigest, /^[a-f0-9]{64}$/)
  assert.deepEqual(choose(doc()).tools[0].contract, learned)
  const changed = doc()
  changed.methods[0].description = 'DO_NOT_COPY_DOCUMENT_CONTENT'
  changed.methods[0].paramStructure = 'either'
  const result = choose(changed)
  assert.equal(result.tools[0].contract.paramStructure, 'by-name')
  assert.notEqual(result.tools[0].contract.source.documentDigest, learned.source.documentDigest)
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_COPY_DOCUMENT_CONTENT|Library demo/)
  for (const address of [
    'https://127.0.0.1:9999/rpc',
    'http://localhost:9999/rpc',
    'http://127.0.0.1:80/rpc',
    'http://127.0.0.1:9999/rpc?test',
    'http://127.0.0.1:9999/a/../rpc',
    'http://127.0.0.1:9999/login',
    'http://127.0.0.1:9999/update',
    'http://127.0.0.1:9999/rpc#part',
  ])
    assert.throws(() => importRpc(source, address, ['lookupBook']), /RPC_INVALID_ENDPOINT/)
  for (const methods of [
    [],
    ['lookupBook', 'lookupBook'],
    ['lookupBook', 'lookupBOOK'],
    ['getMissing'],
    ['rpc.discover'],
    ['*'],
  ])
    assert.throws(() => importRpc(source, url, methods), /RPC_/)
  for (const name of [
    'putBook',
    'lookupAndDelete',
    'getToken',
    'getQuery',
    'getCommand',
    'getSession',
    'rpc.discover',
  ]) {
    const d = doc()
    d.methods[0].name = name
    assert.throws(() => importRpc(d, url, [name]), /RPC_INVALID_SELECTION/)
  }
  for (const m of [
    (d) => d.methods.push(d.methods[0]),
    (d) => (d.methods[0]['x-any2mcp-read-only'] = false),
    (d) => delete d.methods[0]['x-any2mcp-read-only'],
    (d) => delete d.methods[0].result,
    (d) => (d.methods[0].deprecated = true),
    (d) => (d.methods[0].servers = []),
    (d) => (d.servers = [{ name: 'other', url: 'http://127.0.0.1:9999/rpc' }]),
    (d) => (d.security = []),
    (d) => d.methods[0].params.push(d.methods[0].params[0]),
    (d) => (d.methods[0].params[0].$ref = 'https://example.invalid/descriptor'),
    (d) => (d.components.contentDescriptors.Code.required = false),
    (d) => (d.components.contentDescriptors.Code.name = 'access_token'),
    (d) => (d.components.contentDescriptors.Code.name = 'query'),
    (d) => (d.components.contentDescriptors.Code.name = 'cmd'),
    (d) => (d.components.contentDescriptors.Code.schema.pattern = '.*'),
    (d) => (d.components.contentDescriptors.Code.schema.type = 'number'),
    (d) => (d.components.contentDescriptors.Code.schema.minLength = 9),
    (d) => (d.methods[0].result.schema.additionalProperties = true),
    (d) => (d.methods[0].result.schema.required = ['title']),
    (d) => (d.methods[0].result.schema.properties.hall = { $ref: '#/components/schemas/Missing' }),
    (d) => (d.methods[0].result.schema.properties.title = { $ref: 'file:///local' }),
    (d) => (d.components.schemas.Title = { $ref: '#/components/schemas/Title' }),
  ]) {
    const d = doc()
    m(d)
    assert.throws(() => choose(d), /RPC_/, String(m))
  }
  for (const bad of [
    Buffer.from([255]),
    Buffer.alloc(1024 * 1024 + 1),
    Buffer.from(source.toString().replace('"openrpc":', '"open\\u0072pc":"1.4.0","openrpc":')),
  ]) {
    assert.throws(() => choose(bad), { message: 'RPC_INVALID_DOCUMENT' })
  }
  const denied = doc()
  delete denied.methods[1]['x-any2mcp-read-only']
  const path = join(dir, 'denied.json')
  await writeFile(path, JSON.stringify(denied))
  await assert.rejects(
    cli(
      'import-rpc',
      path,
      '--url',
      url,
      '--method',
      'lookupBook',
      '--method',
      'lookupHall',
      '--tools',
      dir,
    ),
    (e) => e.stderr.trim() === 'RPC_UNSUPPORTED_METHOD',
  )
  assert.deepEqual(await readdir(dir), ['denied.json'])
})

test('JSON-RPC checks the response ID, exact schema, status, payload size and never follows redirects', async (t) => {
  let send,
    visits = 0
  const server = createServer(async (req, res) => {
    visits++
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/rpc')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    let text = ''
    for await (const chunk of req) text += chunk
    const { id } = JSON.parse(text)
    const envelope = { jsonrpc: '2.0', id, result: { title: '书', hall: 'H-10' } }
    const {
      status = 200,
      type = 'application/json',
      body = JSON.stringify(envelope),
      headers,
    } = send(envelope)
    res.writeHead(status, { 'content-type': type, ...headers }).end(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((r) => server.close(r)))
  const address = 'http://127.0.0.1:' + server.address().port + '/rpc'
  const {
    tools: [tool],
  } = importRpc(source, address, ['lookupBook'])
  const run = () => runRpc(address, tool.contract, { code: '001' })
  send = () => ({})
  assert.deepEqual(await run(), { title: '书', hall: 'H-10' })
  const asJson = (fn) => (env) => ({ body: JSON.stringify(fn(env)) })
  const malformed = [
    asJson((e) => ({ ...e, id: 'wrong' })),
    asJson((e) => ({ ...e, jsonrpc: '1.0' })),
    asJson((e) => ({ ...e, error: { code: -1, message: 'discard me' } })),
    asJson((e) => ({ ...e, extra: 'unsupported' })),
    asJson((e) => [e]),
    asJson((e) => ({ ...e, result: null })),
    asJson((e) => ({ ...e, result: { ...e.result, extra: 'x' } })),
    asJson((e) => ({ ...e, result: { ...e.result, title: 45 } })),
    asJson((e) => ({ ...e, result: { ...e.result, hall: 'Y' } })),
    asJson((e) => ({ ...e, result: { title: 'only' } })),
    (e) => ({ body: '{"id":"duplicate",' + JSON.stringify(e).slice(1) }),
    () => ({ body: '{"unclosed":' }),
    () => ({ body: Buffer.from([255]) }),
    () => ({ body: ' '.repeat(131073) }),
    () => ({ type: 'text/plain' }),
    () => ({ status: 500 }),
    () => ({ status: 307, headers: { location: address } }),
  ]
  for (const fn of malformed) {
    send = fn
    await assert.rejects(run(), { message: 'RPC_INVALID_RESPONSE' })
  }
  assert.equal(visits, malformed.length + 1)
})

test('inline OpenRPC compilation requires both grants before search, infers field wiring and publishes just the verified workflow', async (t) => {
  const app = await startLibrary()
  t.after(app.close)
  const dir = await temp(t)
  const file = join(dir, 'project.json')
  const out = join(dir, 'out')
  const project = await libraryProject(app.url)
  const repeated = JSON.stringify(project).replace(
    '"x-any2mcp-read-only":true',
    '"x-any2mcp-read-only":false,"x-any2mcp-read-onl\\u0079":true',
  )
  assert.notEqual(repeated, JSON.stringify(project))
  await writeFile(file, repeated)
  await assert.rejects(
    generate(file, join(dir, 'empty'), out, {
      allowOrigin: [app.origin],
      allowRpc: ['lookupBook', 'lookupHall'],
      allowWrite: [],
      confirmSamples: true,
    }),
    /GENERATE_INVALID_PROJECT_FILE/,
  )
  assert.equal(app.requests.length, 0)
  const run = async (overrides = {}, task = project) => {
    await writeFile(file, JSON.stringify(task))
    return generate(file, join(dir, 'empty'), out, {
      allowOrigin: [app.origin],
      allowRpc: ['lookupBook', 'lookupHall'],
      allowWrite: [],
      confirmSamples: true,
      ...overrides,
    })
  }
  await assert.rejects(run({ allowOrigin: [] }), /GENERATE_ORIGIN_REQUIRED/)
  await assert.rejects(run({ allowRpc: ['lookupBook'] }), /GENERATE_RPC_REQUIRED/)
  await assert.rejects(run({ confirmSamples: false }), /GENERATE_REQUIRES_READ_ONLY_BASE/)
  const renamed = structuredClone(project)
  renamed.sources[0].operation = 'formatTitle'
  await assert.rejects(run({}, renamed), /GENERATE_OPERATION/)
  assert.equal(app.requests.length, 0)
  assert.deepEqual(await readdir(dir), ['project.json'])
  const report = await run()
  assert.equal(report.verification.passed, 3)
  assert.equal(report.search.heldOut, 1)
  assert.deepEqual(
    report.plan.steps.map((s) => s.tool),
    ['lookupBook', 'lookupHall'],
  )
  assert.deepEqual(report.plan.steps[1].args, { code: 'lookupBook.hall' })
  const config = JSON.parse(await readFile(join(out, 'mcp.json'), 'utf8')).mcpServers.any2mcp
  assert.ok(!config.args.includes('formatTitle'))
  assert.equal(config.args.filter((s) => s === '--allow-rpc').length, 2)
  const client = new Client({ name: 'rpc-workflow-test', version: '1' })
  try {
    await client.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['locateBook'],
    )
    assert.deepEqual(await call(client, 'locateBook', { id: '004' }), { hall: '南馆' })
  } finally {
    await client.close()
  }
})
