import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { datasetRelations } from '../dist/dataset/relations.js'
import { learnDatasetExamples, loadDatasets, runDataset } from '../dist/dataset/index.js'
import { sqlitePython } from '../dist/dataset/sqlite.js'
import { writeWorkbook as writeXlsx } from '../examples/xlsx/workbook.mjs'
import { writeWorkbook as writeOds } from '../examples/ods/workbook.mjs'
import { libraryImage } from '../examples/sqlite/sample.mjs'

const digest = (text) => createHash('sha256').update(text).digest('hex')
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-relations-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function read(file) {
  const grants = await loadDatasets([file])
  const [approved] = grants.values()
  return datasetRelations(approved.file, approved.sourceDigest)
}
const link = (relations, key, column) => {
  const matches = relations.filter((r) => r.position.key === key && r.position.column === column)
  assert.equal(matches.length, 1)
  return matches[0]
}

async function confirm(file, keyColumn, selected, rows) {
  const relations = await read(file)
  const samples = rows.map(([key, a, b]) => ({ input: { key }, output: { a, b } }))
  const { contract } = await learnDatasetExamples(file, 'test_item', samples)
  assert.equal(contract.keyColumn, keyColumn)
  assert.deepEqual(contract.selected, selected)
  const grants = await loadDatasets([file])
  const [first, second] = selected.map((i) => link(relations, keyColumn, i))
  const keys = [...first.keys()]
  assert.deepEqual([...second.keys()], keys)
  assert.deepEqual([...first.keys()], keys)
  assert.equal(keys.length, contract.rows)
  for (const { input, output } of samples) {
    assert.ok(keys.includes(input.key))
    const observed = { a: first.read(input.key), b: second.read(input.key) }
    assert.deepEqual(observed, output)
    assert.deepEqual(observed, await runDataset(contract, input, grants))
  }
  assert.deepEqual(
    JSON.parse(JSON.stringify(relations)),
    relations.map(({ position: { key, column } }) => ({ position: { key, column } })),
  )
}

test('CSV, TSV and JSON coordinates and cell values agree with the published example lookup', async () => {
  await confirm(
    'examples/dataset-examples/catalog.csv',
    3,
    [5, 2],
    [
      ['A10', '42', 'West'],
      ['B20', '63', 'North'],
      ['C30', '35', 'South'],
    ],
  )
  await confirm(
    'examples/dataset/halls.tsv',
    1,
    [2, 3],
    [
      ['H-10', '东馆', '1'],
      ['H-20', '西馆', '2'],
      ['H-30', '北馆', '1'],
    ],
  )
  await confirm(
    'examples/dataset/visits.json',
    1,
    [3, 2],
    [
      ['东馆', '12', 'true'],
      ['西馆', '0', 'false'],
      ['北馆', '15', 'true'],
    ],
  )
})

test('XLSX and ODS use projected column order and preserve cell text', async (t) => {
  const root = await folder(t)
  const matrix = [
    ['名称', '类别', '货位', '差额'],
    ['竹简', '纸', '001', 4.5],
    ['青花瓷', '易碎', '002', 13],
    ['木雕', '纸', '003', -1],
  ]
  for (const [extension, write] of [
    ['xlsx', writeXlsx],
    ['ods', writeOds],
  ]) {
    const file = join(root, 'data.' + extension)
    await write(file, matrix)
    await confirm(
      file,
      3,
      [4, 1],
      [
        ['001', '4.5', '竹简'],
        ['002', '13', '青花瓷'],
        ['003', '-1', '木雕'],
      ],
    )
  }
})

test('a real serialized SQLite image uses the existing isolated decoder', async (t) => {
  if (!(await sqlitePython()))
    return t.skip('Requires SQLite deserialization in a supported Python build')
  const file = join(await folder(t), 'catalog.sqlite')
  await writeFile(file, await libraryImage(true))
  await confirm(
    file,
    1,
    [2, 5],
    [
      ['001', '长河', '12.5'],
      ['002', '海风', '18.75'],
      ['003', '远山', '24.0'],
    ],
  )
})

test('the intermediate value is read in memory and can be an exact key in a different file', async () => {
  const hall = link(await read('examples/dataset/works.csv'), 1, 3)
  const name = link(await read('examples/dataset/halls.tsv'), 1, 2)
  const price = link(await read('examples/dataset/visits.json'), 1, 3)
  const lookup = (key) => price.read(name.read(hall.read(key)))
  assert.deepEqual(['001', '002', '003'].map(lookup), ['12', '0', '12'])
})

test('only valid globally unique keys are indexed, with NFC keys and original outputs', async (t) => {
  const file = join(await folder(t), 'names.json')
  const rows = [
    { label: 'e\u0301cole', alias: 'é', bad: ' leading', note: '' },
    { label: '東京', alias: 'e\u0301', bad: 'valid', note: '  tail ' },
    { label: '003', alias: 'other', bad: 'z'.repeat(257), note: 'line\nbreak' },
  ]
  await writeFile(file, JSON.stringify(rows))
  const relations = await read(file)
  assert.deepEqual(
    relations.map((r) => r.position),
    [
      { key: 1, column: 2 },
      { key: 1, column: 3 },
      { key: 1, column: 4 },
    ],
  )
  const result = link(relations, 1, 4)
  assert.deepEqual([...result.keys()], ['école', '東京', '003'])
  assert.equal(result.read('e\u0301cole'), '')
  assert.equal(result.read('école'), '')
  assert.equal(result.read('東京'), '  tail ')
  assert.equal(result.read('003'), 'line\nbreak')
  assert.equal(link(relations, 1, 2).read('東京'), 'e\u0301')
  for (const input of ['3', '003 ', 'École', '東京\n', '', 'a'.repeat(257), undefined])
    assert.equal(result.read(input), undefined)
  await writeFile(file, JSON.stringify(rows.map((r) => ({ ...r, label: 'same' }))))
  assert.deepEqual(await read(file), [])
})

test('equal observed values preserve competing keys and output columns', async (t) => {
  const file = join(await folder(t), 'ambiguous.csv')
  await writeFile(
    file,
    'id,other,first,second\nA,A,east,east\nB,B,west,west\nC,X,north,south\nD,Y,south,north',
  )
  const relations = await read(file)
  const candidates = relations.filter((r) => r.read('A') === 'east' && r.read('B') === 'west')
  assert.deepEqual(
    candidates.map((r) => r.position),
    [
      { key: 1, column: 3 },
      { key: 1, column: 4 },
      { key: 2, column: 3 },
      { key: 2, column: 4 },
    ],
  )
  assert.deepEqual(
    candidates.map((r) => r.read('C')),
    ['north', 'south', undefined, undefined],
  )
  const examples = ['east', 'west', 'north', 'south'].map((area, i) => ({
    input: { key: 'ABCD'[i] },
    output: { area },
  }))
  await assert.rejects(
    learnDatasetExamples(file, 'place', examples.slice(0, 3)),
    /DATASET_AMBIGUOUS/,
  )
  const { contract } = await learnDatasetExamples(file, 'place', examples)
  assert.deepEqual([contract.keyColumn, ...contract.selected], [1, 3])
})

test('an exact grant precedes decoding, source changes cannot silently replace the indexed snapshot', async (t) => {
  const dir = await folder(t)
  const file = join(dir, 'private-name.csv')
  const original = 'id,title\n01,PRIVATE_VALUE\n02,Second\n03,Third'
  for (const missing of [undefined, '', digest(original).toUpperCase(), 'not-a-digest'])
    await assert.rejects(datasetRelations(file, missing), { message: 'DATASET_NOT_APPROVED' })
  await writeFile(file, original)
  const relations = await datasetRelations(file, digest(original))
  assert.doesNotMatch(JSON.stringify(relations), /private-name|PRIVATE_VALUE|title|Second|03/)
  const sensitive = original.replace('title', 'API Key')
  await writeFile(file, sensitive)
  await assert.rejects(datasetRelations(file, digest(original)), { message: 'DATASET_CHANGED' })
  await assert.rejects(datasetRelations(file, digest(sensitive)), {
    message: 'DATASET_SENSITIVE_COLUMN',
  })
  assert.equal(link(relations, 1, 2).read('01'), 'PRIVATE_VALUE')
  const invalid = 'ID,ｉｄ\n001,X\n002,Y'
  await writeFile(file, invalid)
  await assert.rejects(datasetRelations(file, digest(invalid)), {
    message: 'DATASET_DUPLICATE_COLUMN',
  })
  if (process.platform !== 'win32') {
    const indirect = join(dir, 'link.csv')
    await symlink(file, indirect)
    await assert.rejects(datasetRelations(indirect, digest(invalid)), { message: 'DATASET_SOURCE' })
  }
  await rm(file)
  await assert.rejects(datasetRelations(file, digest(original)), { message: 'DATASET_SOURCE' })
})

test(
  '64 identical unique columns retain every directed pair and share one key iterator factory per column',
  { timeout: 10000 },
  async (t) => {
    const file = join(await folder(t), 'wide.csv')
    const labels = Array.from({ length: 64 }, (_, i) => 'c' + i)
    const rows = Array.from({ length: 2048 }, (_, i) => labels.map(() => i.toString(36)).join(','))
    const data = [labels.join(','), ...rows].join('\n')
    await writeFile(file, data)
    const relations = await datasetRelations(file, digest(data))
    assert.equal(relations.length, 64 * 63)
    assert.equal(new Set(relations.map((r) => r.keys)).size, 64)
    assert.ok(relations.every((r) => r.position.key !== r.position.column))
    assert.equal([...link(relations, 1, 64).keys()].length, 2048)
    const last = (2047).toString(36)
    assert.equal(link(relations, 64, 1).read(last), last)
  },
)
