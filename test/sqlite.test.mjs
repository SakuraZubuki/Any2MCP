import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { call, withClient } from '../dist/client.js'
import { datasetContract, learnDataset, loadDatasets, runDataset } from '../dist/dataset/index.js'
import { sqlitePython } from '../dist/dataset/sqlite.js'
import { libraryImage } from '../examples/sqlite/sample.mjs'

const python = await sqlitePython()
const needsSqlite = { skip: python ? false : 'requires Python 3.11+ with SQLite deserialize' }
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-sqlite-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)

// Produce independent images using the real SQLite serializer. Only these
// hard-coded fixtures create objects. No filesystem path enters sqlite3.
const fixtures = String.raw`import base64, json, sqlite3
images = {}

def save(db, name):
    db.commit()
    images[name] = base64.b64encode(db.serialize()).decode("ascii")
    db.close()

def empty(): return sqlite3.connect(":memory:")

def simple():
    db = empty()
    db.execute("CREATE TABLE inventory (id TEXT, title TEXT)")
    db.executemany("INSERT INTO inventory VALUES (?,?)", [("01","X"), ("02","Y")])
    return db

db = empty()
db.execute('CREATE TABLE scores (id INTEGER PRIMARY KEY, "event title" TEXT, count INT) STRICT')
db.executemany("INSERT INTO scores VALUES (?,?,?)", [(1,"A, B",9007199254740993), (2,"春\n夏",-1)])
save(db,"scores")

db = simple()
db.execute("CREATE TABLE second (id TEXT, label TEXT)")
save(db,"multiple")

db = simple()
db.execute("CREATE VIEW visible AS SELECT * FROM inventory")
save(db,"view")

db = simple()
db.execute("CREATE TRIGGER on_add AFTER INSERT ON inventory BEGIN SELECT 1; END")
save(db,"trigger")

db = simple()
db.execute("CREATE INDEX by_title ON inventory(title)")
save(db,"index")

db = simple()
db.execute("ALTER TABLE inventory ADD COLUMN computed TEXT GENERATED ALWAYS AS (title) VIRTUAL")
save(db,"computed")

db = simple()
db.execute("ALTER TABLE inventory ADD COLUMN count INTEGER DEFAULT 2")
save(db,"default")

db = simple()
db.execute("ALTER TABLE inventory RENAME TO \"inventory list\"")
save(db,"tableName")

db = simple()
db.execute("INSERT INTO inventory VALUES (?,?)", ("03",None))
save(db,"null")

db = simple()
db.execute("INSERT INTO inventory VALUES (?,?)", ("03",bytes([1])))
save(db,"blob")

db = simple()
db.execute("INSERT INTO inventory VALUES (?,?)", ("03","x"*4097))
save(db,"longCell")

db = simple()
db.executemany("INSERT INTO inventory VALUES (?,?)", [(str(i),"N") for i in range(3,2050)])
save(db,"tooMany")

db = simple()
db.execute("INSERT INTO inventory VALUES (?,?)", ("01","Z"))
save(db,"duplicate")

db = simple()
db.execute("ALTER TABLE inventory ADD COLUMN email TEXT")
db.execute("UPDATE inventory SET email = ?", ("synthetic-marker",))
save(db,"sensitive")

print(json.dumps(images))`

let images
async function database(name) {
  if (!images) {
    const result = await promisify(execFile)(
      python,
      ['-I', '-S', '-B', '-X', 'utf8', '-c', fixtures],
      { cwd: '/', env: { PATH: '/usr/bin:/bin' }, timeout: 4000 },
    )
    images = JSON.parse(result.stdout)
  }
  return Buffer.from(images[name], 'base64')
}

test(
  'SQLite CLI and MCP recheck a standalone copy and keep all lookup inputs out of the reader',
  needsSqlite,
  async (t) => {
    const root = await folder(t)
    const dir = join(root, 'tools')
    const file = join(root, 'books.sqlite')
    const bytes = await libraryImage()
    await writeFile(file, bytes)
    const report = await cli(
      'learn-dataset',
      file,
      '--name',
      'book_details',
      '--column',
      '书名',
      '--column',
      '价格',
      '--tools',
      dir,
    )
    assert.equal(report.format, 'sqlite')
    assert.equal(report.authorization, 'none')
    assert.equal(report.automatic, true)
    assert.equal(report.keyColumn, 1)
    assert.deepEqual(report.selected, [2, 5])
    const manifest = await readFile(report.file, 'utf8')
    assert.equal(manifest.includes(root), false)
    assert.doesNotMatch(
      manifest,
      /books\.sqlite|馆藏|编号|书名|展厅代码|长河|价格|H-10|SELECT|CREATE TABLE/,
    )
    const policy = { allowOrigin: [], allowWrite: [], only: ['book_details'] }
    await assert.rejects(
      cli('call', 'book_details', '{"key":"001"}', '--only', 'book_details', '--tools', dir),
      (e) => e.stderr.includes('all required grants') && e.stdout === '',
    )
    await withClient(dir, { ...policy, allowDataset: [file] }, async (client) => {
      const tools = (await client.listTools()).tools
      assert.deepEqual(
        tools.map((t) => t.name),
        ['book_details'],
      )
      assert.equal(tools[0].annotations.readOnlyHint, true)
      assert.deepEqual(await call(client, 'book_details', { key: '001' }), {
        value_1: '长河',
        value_2: '12.5',
      })
      await assert.rejects(call(client, 'book_details', { key: '1' }), /DATASET_NOT_FOUND/)
      await assert.rejects(call(client, 'book_details', { key: '001', sql: 'unsupported' }))
      assert.deepEqual(await readFile(file), bytes)
      assert.deepEqual((await readdir(root)).sort(), ['books.sqlite', 'tools'])
      await writeFile(file + '-journal', '')
      await assert.rejects(call(client, 'book_details', { key: '001' }), /DATASET_CHANGED/)
      await rm(file + '-journal')
      await writeFile(file, await database('scores'))
      await assert.rejects(call(client, 'book_details', { key: '001' }), /DATASET_CHANGED/)
    })
  },
)

test(
  'SQLite INTEGER values stay exact; aliases bind by digest and format',
  needsSqlite,
  async (t) => {
    const root = await folder(t)
    const source = join(root, 'scores.db')
    const copy = join(root, 'scores.sqlite3')
    const bytes = await database('scores')
    await writeFile(source, bytes)
    await writeFile(copy, bytes)
    const { contract } = await learnDataset(source, 'lookup', {
      key: 'id',
      columns: ['count', 'event title'],
    })
    assert.equal(contract.format, 'sqlite')
    assert.equal(contract.automatic, false)
    const grant = await loadDatasets([copy])
    assert.deepEqual(await runDataset(contract, { key: '1' }, grant), {
      value_1: '9007199254740993',
      value_2: 'A, B',
    })
    assert.deepEqual(await runDataset(contract, { key: '2' }, grant), {
      value_1: '-1',
      value_2: '春\n夏',
    })
    await assert.rejects(runDataset(contract, { key: '2' }, new Map()), /DATASET_NOT_APPROVED/)
    for (const field of ['sql', 'table', 'file', 'query']) {
      assert.equal(
        datasetContract.safeParse({ ...contract, [field]: 'unsupported' }).success,
        false,
      )
      await assert.rejects(
        runDataset(contract, { key: '1', [field]: 'unsupported' }, grant),
        /DATASET_INPUT/,
      )
    }
  },
)

test('SQLite header, WAL mode and journal sidecars are checked before worker startup', async (t) => {
  const root = await folder(t)
  const file = join(root, 'offline.sqlite')
  const image = Buffer.alloc(512)
  await writeFile(file, image)
  await assert.rejects(learnDataset(file, 'lookup'), /DATASET_SQLITE_HEADER/)
  image.write('SQLite format 3\0')
  image.writeUInt16BE(512, 16)
  image.writeUInt32BE(1, 28)
  image.writeUInt32BE(1, 56)
  for (const offset of [18, 19]) {
    image[18] = image[19] = 1
    image[offset] = 2
    await writeFile(file, image)
    await assert.rejects(loadDatasets([file]), /DATASET_SQLITE_JOURNAL/)
  }
  image[18] = image[19] = 1
  await writeFile(file, image)
  for (const suffix of ['-wal', '-shm', '-journal']) {
    await writeFile(file + suffix, '')
    await assert.rejects(learnDataset(file, 'lookup'), /DATASET_SQLITE_JOURNAL/)
    await assert.rejects(loadDatasets([file]), /DATASET_SQLITE_JOURNAL/)
    await rm(file + suffix)
  }
  image.writeUInt32BE(2, 28)
  await writeFile(file, image)
  await assert.rejects(loadDatasets([file]), /DATASET_SQLITE_HEADER/)
})

test(
  'SQLite declines extra schema objects, unsupported data, duplicates and unselected sensitive fields',
  needsSqlite,
  async (t) => {
    const root = await folder(t)
    const file = join(root, 'snapshot.db')
    for (const name of [
      'multiple',
      'view',
      'trigger',
      'index',
      'computed',
      'default',
      'tableName',
      'null',
      'blob',
      'longCell',
      'tooMany',
    ]) {
      await writeFile(file, await database(name))
      await assert.rejects(
        learnDataset(file, 'lookup'),
        { message: 'DATASET_SQLITE_REJECTED' },
        name,
      )
      await assert.rejects(loadDatasets([file]), { message: 'DATASET_SQLITE_REJECTED' }, name)
    }
    await writeFile(file, await database('duplicate'))
    await assert.rejects(learnDataset(file, 'lookup'), { message: 'DATASET_DUPLICATE_KEY' })
    await writeFile(file, await database('sensitive'))
    await assert.rejects(learnDataset(file, 'lookup', { columns: ['title'] }), {
      message: 'DATASET_SENSITIVE_COLUMN',
    })
    await assert.rejects(loadDatasets([file]), { message: 'DATASET_SENSITIVE_COLUMN' })
    assert.deepEqual(await readdir(root), ['snapshot.db'])
  },
)
