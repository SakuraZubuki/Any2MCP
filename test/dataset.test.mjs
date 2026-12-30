import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { loadTools } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'
import { call, withClient } from '../dist/client.js'
import {
  datasetContract,
  describeDataset,
  isDatasetIdentity,
  learnDataset,
  loadDatasets,
  runDataset,
} from '../dist/dataset/index.js'

const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
const base = { allowOrigin: [], allowWrite: [] }
const works = 'examples/dataset/works.csv'
const halls = 'examples/dataset/halls.tsv'
const visits = 'examples/dataset/visits.json'

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-dataset-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function put(dir, text, name = 'input.csv') {
  const file = join(dir, name)
  await writeFile(file, text)
  return file
}

test('learn CLI keeps only content and layout evidence, scopes grants, and composes three formats over stdio', async (t) => {
  const root = await folder(t)
  const dir = join(root, 'tools')
  const flags = ['--tools', dir]
  const learn = (file, name, ...opts) =>
    cli('learn-dataset', file, '--name', name, ...opts, ...flags)
  const report = await learn(works, 'notes', '--column', '导览备注', '--column', '展品')
  assert.equal(report.authorization, 'none')
  assert.deepEqual(report.selected, [4, 2])
  assert.equal(report.keyColumn, 1)
  assert.equal(report.automatic, true)
  assert.equal(report.rows, 3)
  assert.equal(report.columns, 4)
  assert.match(report.sourceDigest, /^[a-f0-9]{64}$/)
  const original = await readFile(report.file, 'utf8')
  assert.doesNotMatch(original, /works\.csv|examples|导览备注|展品|编号|潮汐线|H-10|"001"|海岸/)
  assert.equal(original.includes(root), false)
  await assert.rejects(learn(works, 'notes'), /already exists/)
  assert.equal(await readFile(report.file, 'utf8'), original)
  await learn(works, 'hall_code', '--column', '展厅代码')
  await learn(halls, 'hall_name', '--column', '馆名')
  const explicit = await learn(
    visits,
    'visit_info',
    '--key',
    '馆名',
    '--column',
    '开放',
    '--column',
    '票价',
  )
  assert.equal(explicit.automatic, false)
  const tools = await loadTools(dir)
  assert.deepEqual(authorizedTools(tools, base), [])
  const allowed = await loadDatasets([works])
  assert.deepEqual(
    authorizedTools(tools, base, new Map(), new Map(), allowed)
      .map((t) => t.name)
      .sort(),
    ['hall_code', 'notes'],
  )
  await withClient(dir, { ...base, allowDataset: [works], only: ['notes'] }, async (client) => {
    const visible = (await client.listTools()).tools
    assert.deepEqual(
      visible.map((t) => t.name),
      ['notes'],
    )
    assert.ok(visible[0].annotations.readOnlyHint)
    assert.deepEqual(await call(client, 'notes', { key: '001' }), {
      value_1: '入口, 第一展柜\n标签为"海岸"',
      value_2: '潮汐线',
    })
    await assert.rejects(call(client, 'notes', { key: '1' }), /DATASET_NOT_FOUND/)
    await assert.rejects(call(client, 'notes', { key: '001', file: halls }))
    await assert.rejects(call(client, 'hall_code', { key: '001' }))
  })
  const grants = [works, halls, visits].flatMap((f) => ['--allow-dataset', f])
  assert.deepEqual(
    await cli('run', 'examples/dataset/visit.json', '{"key":"001"}', ...flags, ...grants),
    {
      hall: '东馆',
      open: 'true',
      price: '12',
    },
  )
})

test('strict quoted CSV/TSV preserves escaped quotes, embedded newlines, tabs and exact keys', async (t) => {
  const root = await folder(t)
  const csv = await put(
    root,
    '\ufeffID,Label,Notes\r\n01,"A, B","first\r\nsecond"\r\n02,"He said ""hello""",\r\n',
  )
  const { contract } = await learnDataset(csv, 'lookup', { key: 'auto' })
  const grants = await loadDatasets([csv])
  assert.ok(isDatasetIdentity('lookup', contract))
  assert.ok(!isDatasetIdentity('other', contract))
  assert.doesNotMatch(describeDataset(contract), /01|Label|Notes/)
  assert.deepEqual(await runDataset(contract, { key: '01' }, grants), {
    value_1: 'A, B',
    value_2: 'first\r\nsecond',
  })
  assert.deepEqual(await runDataset(contract, { key: '02' }, grants), {
    value_1: 'He said "hello"',
    value_2: '',
  })
  const tsv = await put(root, '编号\t标题\n冊一\t"春\t夏"\n冊二\t秋\n', 'data.tsv')
  const spec = await learnDataset(tsv, 'title')
  assert.deepEqual(await runDataset(spec.contract, { key: '冊一' }, await loadDatasets([tsv])), {
    value: '春\t夏',
  })
})

test('a preferred ID must be unique and complete, ambiguous or duplicate columns require review', async (t) => {
  const root = await folder(t)
  for (const [data, code] of [
    ['name,zone\nEast,Blue\nWest,Orange', 'AMBIGUOUS_KEY'],
    ['id,编号\nX,001\nY,002', 'AMBIGUOUS_KEY'],
    ['id,title\n01,A\n01,B', 'DUPLICATE_KEY'],
    ['id,title\né,A\ne\u0301,B', 'DUPLICATE_KEY'],
    ['id,title\n A,A\nB,B', 'INVALID_KEY'],
    ['id,title\n,A\nB,B', 'INVALID_KEY'],
    ['title,zone\na,x\na,x', 'NO_UNIQUE_KEY'],
    ['ID,ｉｄ\n01,X\n02,Y', 'DUPLICATE_COLUMN'],
    ['id,,zone\n01,x,y\n02,z,w', 'COLUMN_NAME'],
    ['id,label\n01,A', 'SIZE'],
  ]) {
    const file = await put(root, data)
    await assert.rejects(learnDataset(file, 'lookup'), { message: 'DATASET_' + code })
  }
  const file = await put(root, 'Group,Symbol\nA,é\nA,雪')
  const { contract } = await learnDataset(file, 'lookup')
  assert.equal(contract.keyColumn, 2)
  assert.deepEqual(await runDataset(contract, { key: 'e\u0301' }, await loadDatasets([file])), {
    value: 'A',
  })
  for (const options of [
    { key: 'Group' },
    { key: 'notFound' },
    { columns: ['Group', 'group'] },
    { columns: ['Symbol'] },
    { columns: ['absent'] },
  ])
    await assert.rejects(learnDataset(file, 'lookup', options))
})

test('flat JSON keeps first record column order, enforces shape and detects escaped duplicate property names', async (t) => {
  const root = await folder(t)
  const json =
    '[{"id":"x","20":"a","10":"b","ok":false,"cost":1.25},{"10":"d","id":"y","cost":0,"20":"c","ok":true}]'
  const file = await put(root, json, 'input.json')
  const { contract } = await learnDataset(file, 'item')
  assert.deepEqual(await runDataset(contract, { key: 'x' }, await loadDatasets([file])), {
    value_1: 'a',
    value_2: 'b',
    value_3: 'false',
    value_4: '1.25',
  })
  for (const bad of [
    '[{"id":"x","i\\u0064":"y","text":1},{"id":"z","text":2}]',
    '[{"id":1,"q":1},{"id":2,"q":1,"q":2}]',
    '[{"id":1,"q":"a"},{"id":2,"text":"b"}]',
    '[{"id":1,"q":"a"},{"id":2,"q":{"r":"b"}}]',
    '[{"id":1,"q":false},{"id":2,"q":0}]',
    '[{"id":1,"q":null},{"id":2,"q":null}]',
    '[{"id":1,"q":9007199254740992},{"id":2,"q":1}]',
    '[{"id":1,"q":"\\ud800"},{"id":2,"q":"q"}]',
    '[]',
    '{}',
    '[1,2]',
  ]) {
    await writeFile(file, bad)
    await assert.rejects(learnDataset(file, 'item'), /DATASET_/)
  }
  const tricky = JSON.stringify([
    { id: 1, q: 'An example "field": and a \\' },
    { id: 2, q: '"hello": "world"' },
  ])
  await writeFile(file, tricky)
  const result = await learnDataset(file, 'example')
  assert.deepEqual(await runDataset(result.contract, { key: '2' }, await loadDatasets([file])), {
    value: '"hello": "world"',
  })
})

test('each call reopens the approved regular file and rechecks its format and digest', async (t) => {
  const root = await folder(t)
  const file = join(root, 'source.csv')
  await copyFile(works, file)
  const { contract } = await learnDataset(file, 'record', { columns: ['展品'] })
  const approval = await loadDatasets([file])
  await assert.rejects(loadDatasets([file, works]), /DATASET_DUPLICATE_SOURCE/)
  assert.deepEqual(await runDataset(contract, { key: '003' }, await loadDatasets([works])), {
    value: '松林',
  })
  await assert.rejects(runDataset(contract, { key: '003' }, new Map()), /DATASET_NOT_APPROVED/)
  await assert.rejects(
    runDataset({ ...contract, format: 'tsv' }, { key: '003' }, approval),
    /DATASET_NOT_APPROVED/,
  )
  for (const altered of [
    { ...contract, file },
    { ...contract, selected: [contract.keyColumn] },
    { ...contract, keyColumn: 99 },
    { ...contract, outputs: [{ name: 'hidden', min: 0, max: 4096 }] },
    { ...contract, selected: [3, 3] },
  ])
    assert.equal(datasetContract.safeParse(altered).success, false)
  for (const input of [
    { key: '' },
    { key: '003 ' },
    { key: 'a\nb' },
    { key: 'K'.repeat(257) },
    { key: '003', column: 4 },
  ])
    await assert.rejects(runDataset(contract, input, approval), /DATASET_INPUT/)
  const dir = join(root, 'tools')
  await cli('learn-dataset', file, '--name', 'record', '--column', '展品', '--tools', dir)
  await withClient(dir, { ...base, allowDataset: [file] }, async (client) => {
    assert.deepEqual(await call(client, 'record', { key: '003' }), { value: '松林' })
    await writeFile(file, (await readFile(works, 'utf8')).replace('松林', '海洋'))
    await assert.rejects(call(client, 'record', { key: '003' }), /DATASET_CHANGED/)
  })
  await assert.rejects(runDataset(contract, { key: '003' }, approval), /DATASET_CHANGED/)
  await assert.rejects(
    runDataset(contract, { key: '003' }, await loadDatasets([file])),
    /DATASET_NOT_APPROVED/,
  )
  await rm(file)
  await assert.rejects(runDataset(contract, { key: '003' }, approval), /DATASET_CHANGED/)
  if (process.platform !== 'win32') {
    await symlink(join(process.cwd(), works), file)
    await assert.rejects(learnDataset(file, 'lookup'), /DATASET_SOURCE/)
    await assert.rejects(loadDatasets([file]), /DATASET_SOURCE/)
  }
})

test('sensitive headers, invalid records and over-limit files never yield a partial tool or echo a value', async (t) => {
  const root = await folder(t)
  for (const label of ['e-mail', 'API Key', 'Ｐａｓｓｗｏｒｄ', '用户电话', '密 钥', '身份证号']) {
    const file = await put(root, 'id,title,' + label + '\n001,X,private-column\n002,Y,sample')
    await assert.rejects(learnDataset(file, 'record', { columns: ['title'] }), {
      message: 'DATASET_SENSITIVE_COLUMN',
    })
    await assert.rejects(loadDatasets([file]), { message: 'DATASET_SENSITIVE_COLUMN' })
  }
  for (const data of [
    'id,n\n1,X\n2,Y,Z',
    'id,n\n1,X\n2,"unclosed',
    'id,n\nA,\0\nB,b',
    Buffer.from([255, 254, 253]),
    Buffer.alloc(512 * 1024 + 1),
    'id,n\n1,' + 'x'.repeat(4097) + '\n2,B',
    'id,n\n' + Array.from({ length: 2049 }, (_, i) => i + ',A').join('\n'),
  ]) {
    const file = await put(root, data)
    await assert.rejects(learnDataset(file, 'record'), (e) => /^DATASET_[A-Z_]+$/.test(e.message))
  }
  const file = await put(root, '{"private":"value"}', 'bad.txt')
  await assert.rejects(learnDataset(file, 'lookup'), /DATASET_FORMAT/)
  const input = await put(root, 'id,name\n1,private-raw-value\n1,another')
  await assert.rejects(
    cli('learn-dataset', input, '--name', 'bad', '--tools', join(root, 'bad')),
    (e) => {
      assert.equal(e.stderr.trim(), 'DATASET_DUPLICATE_KEY')
      assert.equal(e.stdout, '')
      return true
    },
  )
  assert.deepEqual((await readdir(root)).sort(), ['bad.txt', 'input.csv'])
})
