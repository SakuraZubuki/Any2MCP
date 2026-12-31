import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fixture } from '../examples/table-examples/app.mjs'
import { call, withClient } from '../dist/client.js'
import { learnTableExamples, runTable, tableContract } from '../dist/table/index.js'

const sampleFile = 'examples/table-examples/samples.json'
const samples = JSON.parse(await readFile(sampleFile, 'utf8'))
async function setup(t) {
  const app = await fixture()
  t.after(app.close)
  return app
}
function readsOnly(app, count) {
  assert.equal(app.requests.length, count)
  assert.ok(
    app.requests.every(
      (r) => r.path === '/catalog' && r.method === 'GET' && r.cookie === undefined,
    ),
  )
}

test(
  'CLI learns only the requested columns and stdio MCP reads two fresh rows',
  { timeout: 60000 },
  async (t) => {
    const app = await setup(t)
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-table-examples-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const cli = (...args) =>
      promisify(execFile)(process.execPath, [
        'dist/cli.js',
        'learn-table',
        app.url,
        '--name',
        'quote',
        '--tools',
        dir,
        ...args,
      ])
    for (const extra of [
      [],
      ['--examples', sampleFile, '--key', '产品编号'],
      ['--examples', sampleFile, '--caption', '现货报价'],
    ])
      await assert.rejects(cli(...extra), /TABLE_SOURCE_OPTIONS/)
    readsOnly(app, 0)
    const initial = app.page.html.replace(
      '<main>',
      `<main>
     <script>document.querySelector('main').remove();fetch('/script')</script>
     <img src="/asset"><a href="/link">Fees</a><form action="/submit" method="post"></form>`,
    )
    app.page.html = initial
    const { stdout } = await cli('--examples', sampleFile)
    readsOnly(app, 2)
    assert.deepEqual(await readdir(dir), ['quote.json'])
    const file = await readFile(join(dir, 'quote.json'), 'utf8')
    assert.doesNotMatch(
      stdout + file,
      /A10|B20|C30|D40|E50|West|North|South|East|Lot\d|批次|名称|纸箱|"42"|"63"|"35"/,
    )
    const { contract: c } = JSON.parse(file)
    assert.equal(c.caption, '现货报价')
    assert.equal(c.key, 'key')
    assert.deepEqual(c.columns, [
      { header: '产品编号', alias: 'key' },
      { header: '单价（元）', alias: 'price' },
      { header: '配送仓区', alias: 'zone' },
    ])
    assert.deepEqual(c.projection.positions, [2, 3, 1])
    assert.equal(c.projection.training, 2)
    assert.equal(c.projection.heldOut, 1)
    await assert.rejects(
      promisify(execFile)(process.execPath, ['dist/cli.js', 'serve', '--tools', dir], {
        timeout: 5000,
      }),
      /No tools authorized/,
    )
    await withClient(
      dir,
      { allowOrigin: [app.origin], allowWrite: [], only: ['quote'] },
      async (client) => {
        const [tool] = (await client.listTools()).tools
        assert.equal(tool.annotations.readOnlyHint, true)
        assert.deepEqual(Object.keys(tool.inputSchema.properties), ['key'])
        assert.deepEqual(Object.keys(tool.outputSchema.properties), ['price', 'zone'])
        const lookup = (key) => call(client, 'quote', { key })
        assert.deepEqual(await lookup('D40'), { price: '80', zone: 'East' })
        assert.deepEqual(await lookup('E50'), { price: '51', zone: 'West' })
        app.page.html = initial.replace('>80<', '>81<')
        assert.deepEqual(await lookup('D40'), { price: '81', zone: 'East' })
        await assert.rejects(lookup('d40'), /TABLE_NOT_FOUND/)
        app.page.html = initial.replace('批次', '新版批号')
        await assert.rejects(lookup('D40'), /TABLE_DRIFT/)
        app.page.html = initial.replace('>E50<', '>A10<')
        await assert.rejects(lookup('D40'), /TABLE_DUPLICATE_KEY/)
      },
    )
    readsOnly(app, 8)
  },
)

test('validate the exact target and examples before network access', async (t) => {
  const app = await setup(t)
  for (const url of [
    app.url + '?x=y',
    app.url + '#page',
    app.url.replace('127.0.0.1', 'localhost'),
    app.url.replace('http://', 'http://u@'),
    'http://127.0.0.1:80/catalog',
    'file:///catalog',
  ]) {
    await assert.rejects(learnTableExamples(url, samples), /TABLE_TARGET/)
  }
  const [a, b, c] = samples
  for (const invalid of [
    null,
    { examples: samples },
    [a, b],
    [a, b, c, c],
    [a, b, a],
    [a, b, { ...c, input: { key: ' A10 ' } }],
    [a, b, { ...c, extra: true }],
    [a, b, { ...c, input: { key: 'C30', cost: '10' } }],
    [a, b, { ...c, output: { price: '35' } }],
    [a, b, { ...c, output: { price: 35, zone: 'South' } }],
    samples.map((s) => ({ ...s, output: { Key: s.output.zone } })),
    samples.map((s) => ({ ...s, output: { token: s.output.zone } })),
    samples.map((s) => ({ ...s, output: JSON.parse('{"__proto__":"value"}') })),
  ])
    await assert.rejects(learnTableExamples(app.url, invalid), /TABLE_EXAMPLES/)
  readsOnly(app, 0)
})

test('a held-out answer cannot distinguish two training tables, keys or output columns', async (t) => {
  const app = await setup(t)
  const html = app.page.html
  for (const source of [
    html.replace('>75<', '>63<'),
    html.replace('Lot11', 'A10').replace('Lot22', 'B20'),
    html.replace('Lot11', '42').replace('Lot22', '63'),
  ]) {
    app.page.html = source
    await assert.rejects(learnTableExamples(app.url, samples), { message: 'TABLE_AMBIGUOUS' })
  }
  readsOnly(app, 3)
  app.page.html = html
  const repeated = samples.map((s) => ({
    ...s,
    output: { price: s.output.price, fee: s.output.price },
  }))
  await assert.rejects(learnTableExamples(app.url, repeated), /TABLE_NO_MATCH/)
  app.page.html = html.replace('Lot11', '42').replace('Lot22', '63')
  await assert.rejects(learnTableExamples(app.url, repeated), /TABLE_AMBIGUOUS/)
  readsOnly(app, 5)
})

test('the held-out lookup reads a fresh page and cannot switch a failed projection', async (t) => {
  const app = await setup(t)
  const altered = structuredClone(samples)
  altered[2].output.price = 'PRIVATE_ANSWER'
  await assert.rejects(learnTableExamples(app.url, altered), { message: 'TABLE_HOLDOUT_FAILED' })
  const html = app.page.html
  Object.defineProperty(app.page, 'html', {
    get: () => (app.requests.length === 4 ? html.replace('>35<', '>37<') : html),
  })
  await assert.rejects(learnTableExamples(app.url, samples), { message: 'TABLE_HOLDOUT_FAILED' })
  readsOnly(app, 4)
})

test(
  'only visible, nonsensitive, unambiguous tables with a globally unique key qualify',
  { timeout: 45000 },
  async (t) => {
    const app = await setup(t)
    const html = app.page.html
    const cases = [
      html.replace('批次', 'API Key'),
      html.replace('批次', '邮箱'),
      html.replace('现货报价', 'password'),
      html.replace('现货报价', '上季度报价'),
      html.replace('>E50<', '>D40<'),
      html.replace('>Lot33<', '><span hidden>Lot33</span><'),
      html.replace('>63<', '><input value="63"><'),
      html.replace('>63<', ' colspan="2">63<'),
      html.replace('>63<', '>64<'),
    ]
    for (const source of cases) {
      assert.notEqual(source, html)
      app.page.html = source
      await assert.rejects(learnTableExamples(app.url, samples), /TABLE_NO_MATCH/)
    }
    app.page.html = '<link rel="stylesheet" href="/styles">' + html
    await assert.rejects(learnTableExamples(app.url, samples), /TABLE_PAGE/)
    app.page.redirect = true
    await assert.rejects(learnTableExamples(app.url, samples), /TABLE_PAGE/)
    readsOnly(app, cases.length + 2)
  },
)

test('aliases bind to fixed columns and target, with full-heading and visibility checks on every read', async (t) => {
  const app = await setup(t)
  const html = app.page.html
  const custom = samples.map((s) => ({
    input: { sku: s.input.key },
    output: { amount: s.output.price },
  }))
  const { origin, path, contract } = await learnTableExamples(app.url, custom)
  const read = () => runTable(origin, path, contract, { sku: ' D40 ' })
  assert.deepEqual(await read(), { amount: '80' })
  for (const patch of [
    (c) => c.projection.positions.reverse(),
    (c) => (c.projection.positions[1] = 0),
    (c) => (c.projection.schemaDigest = 'a'.repeat(64)),
    (c) => (c.projection.heldOut = 2),
    (c) => (c.caption = '上季度报价'),
    (c) => (c.columns[1].alias = 'another'),
    (c) => c.outputs.push(c.inputs[0]),
    (c) => (c.headings = ['产品编号', '单价（元）']),
    (c) => delete c.projection,
  ]) {
    const copy = structuredClone(contract)
    patch(copy)
    assert.equal(tableContract.safeParse(copy).success, false)
  }
  await assert.rejects(runTable(origin, '/elsewhere', contract, { sku: 'A10' }), /TABLE_TARGET/)
  await assert.rejects(
    runTable(origin, path, contract, { sku: 'A10', extra: 'B20' }),
    /TABLE_INPUT/,
  )
  readsOnly(app, 3)
  for (const source of [
    html.replace('现货报价', '新报价'),
    html.replace('批次', '账号'),
    html.replace('产品编号', '单价').replace('单价（元）', '产品编号'),
  ]) {
    app.page.html = source
    await assert.rejects(read(), /TABLE_DRIFT/)
  }
  app.page.html = html.replace('>Lot44<', '><span hidden>Lot44</span><')
  await assert.rejects(read(), /TABLE_CELL/)
  readsOnly(app, 7)
  // The page owner reordered the columns under the same caption. Relearning
  // requires a new, complete set of examples; it never mutates the old mapping.
  app.page.html = html.replace(/<tr>[\s\S]*?<\/tr>/g, (row) => {
    const cells = row.match(/<t[hd]>[^<]*<\/t[hd]>/g)
    return cells?.length === 5 ? '<tr>' + cells.reverse().join('') + '</tr>' : row
  })
  await assert.rejects(read(), /TABLE_DRIFT/)
  const revised = await learnTableExamples(app.url, [
    { input: { sku: 'D40' }, output: { amount: '80' } },
    { input: { sku: 'E50' }, output: { amount: '51' } },
    { input: { sku: 'A10' }, output: { amount: '42' } },
  ])
  assert.deepEqual(contract.projection.positions, [2, 3])
  assert.deepEqual(revised.contract.projection.positions, [2, 1])
  assert.deepEqual(await runTable(origin, path, revised.contract, { sku: 'B20' }), { amount: '63' })
  readsOnly(app, 11)
})
