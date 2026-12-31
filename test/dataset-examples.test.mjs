import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { fingerprint } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'
import {
  datasetContract,
  learnDataset,
  learnDatasetExamples,
  loadDatasets,
  runDataset,
} from '../dist/dataset/index.js'
import { sqlitePython } from '../dist/dataset/sqlite.js'

const sampleFile = 'examples/dataset-examples/samples.json'
const examples = JSON.parse(await readFile(sampleFile, 'utf8'))
const csv = await readFile('examples/dataset-examples/catalog.csv', 'utf8')
const run = (...args) => promisify(execFile)(process.execPath, args)
const cli = (...args) => run('dist/cli.js', ...args)
async function setup(t, contents = csv, ext = 'csv') {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-examples-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'restricted-fixture.' + ext)
  await writeFile(file, contents)
  return { root, file, dir: join(root, 'tools') }
}
const row = (key, output) => ({ input: { key }, output })

test(
  'six source layouts, the same examples, real stdio MCP calls on a fourth key',
  { timeout: 30000 },
  async () => {
    const { stdout } = await run('examples/dataset-examples/demo.mjs')
    const { sources, skipped, response } = JSON.parse(stdout)
    const sqlite = await sqlitePython()
    assert.deepEqual(skipped, sqlite ? [] : ['DATASET_SQLITE_UNAVAILABLE'])
    assert.deepEqual(
      sources.map((s) => s.format),
      ['csv', 'tsv', 'json', 'xlsx', 'ods', ...(sqlite ? ['sqlite'] : [])],
    )
    assert.deepEqual(response, { price: '80', zone: 'East' })
    for (const [i, s] of sources.entries()) {
      const position = (n) => ((n + 5 - i) % 6) + 1
      assert.equal(s.training, 2)
      assert.equal(s.heldOut, 1)
      assert.equal(s.keyColumn, position(3))
      assert.deepEqual(s.selected, [position(5), position(2)])
    }
  },
)

test('CLI avoids values, enforces exclusive options and only exposes the projected read', async (t) => {
  const { file, dir } = await setup(t)
  const learn = (...args) =>
    cli('learn-dataset', file, '--name', 'quote', '--tools', dir, '--examples', sampleFile, ...args)
  await assert.rejects(learn('--key', '编号'), /DATASET_SOURCE_OPTIONS/)
  await assert.rejects(learn('--column', '名称'), /DATASET_SOURCE_OPTIONS/)
  const { stdout } = await learn()
  const report = JSON.parse(stdout)
  assert.equal(report.authorization, 'none')
  assert.equal(report.automatic, false)
  assert.equal(report.keyColumn, 3)
  assert.deepEqual(report.outputs, ['price', 'zone'])
  assert.deepEqual(report.selected, [5, 2])
  assert.match(report.projection.binding, /^[0-9a-f]{64}$/)
  assert.deepEqual(await readdir(dir), ['quote.json'])
  const saved = await readFile(report.file, 'utf8')
  const privateData =
    /restricted-fixture|catalog\.csv|样本|仓区|货号|单价|编号|气泡袋|纸箱|Lot\d|A10|B20|C30|D40|E50|North|South|West|East|"42"|"63"|"35"/
  assert.doesNotMatch(saved + stdout, privateData)
  await assert.rejects(cli('call', 'quote', '{"key":"D40"}', '--tools', dir), /No tools authorized/)
  await withClient(
    dir,
    { allowOrigin: [], allowWrite: [], allowDataset: [file], only: ['quote'] },
    async (client) => {
      const [tool] = (await client.listTools()).tools
      assert.equal(tool.annotations.readOnlyHint, true)
      assert.deepEqual(Object.keys(tool.outputSchema.properties), ['price', 'zone'])
      assert.match(tool.description, /column 5 as price, column 2 as zone/)
      assert.doesNotMatch(JSON.stringify(tool), privateData)
      const query = (key) => call(client, 'quote', { key })
      assert.deepEqual(await query('E50'), { price: '51', zone: 'West' })
      await assert.rejects(query('e50'), /DATASET_NOT_FOUND/)
      await assert.rejects(call(client, 'quote', { key: 'D40', column: 4 }))
      await writeFile(file, csv.replace('Lot11', 'Lot99'))
      await assert.rejects(query('E50'), /DATASET_CHANGED/)
    },
  )
  const { contract } = JSON.parse(saved)
  await assert.rejects(
    runDataset(contract, { key: 'E50' }, await loadDatasets([file])),
    /DATASET_NOT_APPROVED/,
  )
})

test('a held-out record never chooses among rival keys or matching output vectors', async (t) => {
  const rows = [
    row('A', { area: '东' }),
    row('B', { area: '西' }),
    row('C', { area: '南' }),
    row('D', { area: '北' }),
  ]
  const { file } = await setup(t)
  for (const text of [
    'id,other,place\nA,A,东\nB,B,西\nC,Q,南\nD,R,北',
    'id,place,other\nA,东,东\nB,西,西\nC,南,北\nD,北,南',
  ]) {
    await writeFile(file, text)
    await assert.rejects(learnDatasetExamples(file, 'item', rows.slice(0, 3)), {
      message: 'DATASET_AMBIGUOUS',
    })
    const { contract } = await learnDatasetExamples(file, 'item', rows)
    assert.equal(contract.projection.training, 3)
    assert.equal(contract.keyColumn, 1)
    assert.deepEqual(await runDataset(contract, { key: 'C' }, await loadDatasets([file])), {
      area: '南',
    })
  }
  const twins = [
    row('A', { area: '东', other: '东' }),
    row('B', { area: '西', other: '西' }),
    row('C', { area: '南', other: '北' }),
  ]
  await assert.rejects(learnDatasetExamples(file, 'item', twins), /DATASET_AMBIGUOUS/)
  await writeFile(file, 'code,area\nA,东\nB,西\nC,南')
  await assert.rejects(learnDatasetExamples(file, 'item', twins), /DATASET_NO_MATCH/)
  await assert.rejects(
    learnDatasetExamples(file, 'item', [rows[0], rows[1], row('C', { area: 'SECRET_HOLDOUT' })]),
    { message: 'DATASET_HOLDOUT_FAILED' },
  )
  await assert.rejects(
    learnDatasetExamples(file, 'item', [rows[0], rows[1], rows[3]]),
    /DATASET_HOLDOUT_FAILED/,
  )
  await writeFile(file, 'code,area\nA,东\nB,西\nC,南\nZ,北\nZ,东')
  await assert.rejects(learnDatasetExamples(file, 'item', rows.slice(0, 3)), /DATASET_NO_MATCH/)
})

test('keys use NFC, while repeated values, leading zeroes and cell whitespace remain exact', async (t) => {
  const records = [
    { 地名: 'école', 号: '001', 备注: '春\n夏', 开放: true },
    { 地名: '東京', 号: '009', 备注: '春\n夏', 开放: false },
    { 地名: '青城', 号: '010', 备注: ' 未修剪 ', 开放: true },
    { 地名: '山海', 号: '011', 备注: '', 开放: false },
  ]
  const { file } = await setup(t, JSON.stringify(records), 'json')
  const cases = [
    row('e\u0301cole', { note: '春\n夏', code: '001', open: 'true' }),
    row('東京', { open: 'false', note: '春\n夏', code: '009' }),
    row('青城', { code: '010', note: ' 未修剪 ', open: 'true' }),
  ]
  const { contract } = await learnDatasetExamples(file, 'find', cases)
  assert.deepEqual(contract.selected, [3, 2, 4])
  const sources = await loadDatasets([file])
  assert.deepEqual(await runDataset(contract, { key: 'école' }, sources), cases[0].output)
  assert.deepEqual(await runDataset(contract, { key: '山海' }, sources), {
    note: '',
    code: '011',
    open: 'false',
  })
  cases[2].output.note = '未修剪'
  await assert.rejects(learnDatasetExamples(file, 'find', cases), /DATASET_HOLDOUT_FAILED/)
  cases[2].input.key = 'école'
  await assert.rejects(learnDatasetExamples(file, 'find', cases), /DATASET_EXAMPLES/)
})

test('reject malformed, inconsistent and sensitive examples with fixed errors before opening the file', async (t) => {
  const bad = 'PRIVATE_SAMPLE'
  const { file } = await setup(t, csv.replace('批次', '密 钥'))
  const [a, b, c] = examples
  for (const raw of [
    null,
    { examples },
    [a, b],
    Array(13).fill(a),
    [a, b, { ...c, extra: bad }],
    [a, b, row('A10', { price: bad, zone: 'West' })],
    [a, b, { ...c, input: { key: 'C30', extra: bad } }],
    [a, b, row(' C30', c.output)],
    [a, b, row('C30', { price: 35, zone: 'South' })],
    [a, b, row('C30', { zone: 'South' })],
    [a, b, row('C30', { price: 'X'.repeat(4097), zone: bad })],
    [a, b, row('C30', { price: '\ud800', zone: 'South' })],
    ...[
      {},
      { Key: bad },
      { amount: bad, Amount: bad },
      { access_token: bad },
      { constructor: bad },
      JSON.parse('{"__proto__":"oops"}'),
      Object.fromEntries(Array.from({ length: 17 }, (_, i) => ['x' + i, bad])),
    ].map((output) => examples.map((s) => row(s.input.key, output))),
  ])
    await assert.rejects(learnDatasetExamples(file, 'quote', raw), { message: 'DATASET_EXAMPLES' })
  await assert.rejects(learnDatasetExamples(file, 'quote', examples), {
    message: 'DATASET_SENSITIVE_COLUMN',
  })
  await writeFile(file, csv.replace('单价', '仓区'))
  await assert.rejects(learnDatasetExamples(file, 'quote', examples), {
    message: 'DATASET_DUPLICATE_COLUMN',
  })
})

test(
  'bounded grouping handles 63 equivalent columns without enumerating assignments',
  { timeout: 10000 },
  async (t) => {
    const labels = Array.from({ length: 63 }, (_, i) => 'c' + i)
    const body = Array.from({ length: 2048 }, (_, i) =>
      ['K' + i, ...labels.map(() => 'same')].join(','),
    )
    const { file } = await setup(t, [['code', ...labels].join(','), ...body].join('\n'))
    const fields = Object.fromEntries(labels.slice(0, 16).map((label) => [label, 'same']))
    const cases = Array.from({ length: 12 }, (_, i) => row('K' + i, fields))
    await assert.rejects(learnDatasetExamples(file, 'wide', cases), /DATASET_(SIZE|SOURCE)/)
    await writeFile(file, (await readFile(file, 'utf8')).replaceAll('same', 'x'))
    for (const key of Object.keys(fields)) fields[key] = 'x'
    await assert.rejects(learnDatasetExamples(file, 'wide', cases), /DATASET_AMBIGUOUS/)
    const controls = Array.from({ length: 12 }, (_, i) => row('K' + i, { amount: String(i) }))
    await writeFile(
      file,
      'code,cost\n' +
        controls.map(({ input, output }) => input.key + ',' + output.amount).join('\n'),
    )
    const { contract } = await learnDatasetExamples(file, 'wide', controls)
    assert.equal(contract.projection.training, 11)
    assert.equal(contract.projection.heldOut, 1)
  },
)

test('evidence binds ordered aliases and positions. Legacy fingerprints remain unchanged', async (t) => {
  const { file } = await setup(t)
  const { contract } = await learnDatasetExamples(file, 'quote', examples)
  for (const mutate of [
    (c) => c.outputs.reverse(),
    (c) => c.selected.reverse(),
    (c) => (c.outputs[0].name = 'cost'),
    (c) => (c.operation = 'newName'),
    (c) => (c.sourceDigest = 'a'.repeat(64)),
    (c) => (c.projection.training = 3),
    (c) => (c.projection.heldOut = 2),
    (c) => (c.projection.binding = '0'.repeat(64)),
    (c) => (c.keyColumn = 4),
    (c) => (c.automatic = true),
    (c) => delete c.projection,
    (c) => (c.extra = 'bad'),
  ]) {
    const changed = structuredClone(contract)
    mutate(changed)
    assert.equal(datasetContract.safeParse(changed).success, false)
  }
  const original = await readFile('examples/dataset/works.csv', 'utf8')
  await writeFile(file, original.replaceAll('\r\n', '\n'))
  const spec = await learnDataset(file, 'works', { columns: ['展品', '展厅代码'] })
  assert.equal(Object.hasOwn(spec.contract, 'projection'), false)
  assert.equal(
    fingerprint({ origin: 'file:dataset', path: '/works', ...spec }),
    '66aed90d000b48fd2bf7d8fc165d5782917f1f2e0f518ce9fdd83f7a197bdd70',
  )
})
