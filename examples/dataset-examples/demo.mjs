import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'csv-parse/sync'
import { learned, saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'
import { learnDatasetExamples } from '../../dist/dataset/index.js'
import { sqlitePython } from '../../dist/dataset/sqlite.js'
import { writeWorkbook as writeOds } from '../ods/workbook.mjs'
import { writeWorkbook as writeXlsx } from '../xlsx/workbook.mjs'

// The demo exports the same synthetic catalog in different column orders.
// Its fixed SQLite fixture is built only in memory, using bound values.
async function copies(root) {
  const csv = fileURLToPath(new URL('./catalog.csv', import.meta.url))
  const rows = parse(await readFile(csv, 'utf8'))
  const rotate = (n) => rows.map((row) => [...row.slice(n), ...row.slice(0, n)])
  const fixture = (format) => join(root, 'catalog.' + format)
  const files = [csv, fixture('tsv'), fixture('json'), fixture('xlsx'), fixture('ods')]
  await writeFile(
    files[1],
    rotate(1)
      .map((row) => row.join('\t'))
      .join('\n'),
  )
  const [labels, ...items] = rotate(2)
  await writeFile(
    files[2],
    JSON.stringify(items.map((row) => Object.fromEntries(labels.map((h, i) => [h, row[i]])))),
  )
  await writeXlsx(files[3], rotate(3))
  await writeOds(files[4], rotate(4))
  const python = await sqlitePython()
  if (python) {
    const script = `import json,sqlite3,sys
db=sqlite3.connect(":memory:")
db.execute("CREATE TABLE stock (c1 TEXT,c2 TEXT,c3 TEXT,c4 TEXT,c5 TEXT,c6 TEXT)")
db.executemany("INSERT INTO stock VALUES (?,?,?,?,?,?)",json.load(sys.stdin))
db.commit()
sys.stdout.buffer.write(db.serialize())
db.close()`
    const bytes = execFileSync(python, ['-I', '-S', '-B', '-X', 'utf8', '-c', script], {
      cwd: '/',
      env: { PATH: '/usr/bin:/bin' },
      input: JSON.stringify(rotate(5).slice(1)),
      timeout: 4000,
    })
    await writeFile(fixture('sqlite'), bytes)
    files.push(fixture('sqlite'))
  }
  return { files, skipped: python ? [] : ['DATASET_SQLITE_UNAVAILABLE'] }
}

const examples = JSON.parse(await readFile(new URL('./samples.json', import.meta.url), 'utf8'))
const root = await mkdtemp(join(tmpdir(), 'any2mcp-dataset-examples-'))
try {
  const directory = join(root, 'tools')
  const { files, skipped } = await copies(root)
  const sources = []
  for (const file of files) {
    const name = 'quote_' + file.split('.').at(-1)
    const { contract } = await learnDatasetExamples(file, name, examples)
    await saveTool(directory, learned({ name, origin: 'file:dataset', path: '/' + name, contract }))
    const {
      format,
      keyColumn,
      selected,
      projection: { training, heldOut },
    } = contract
    sources.push({ name, format, keyColumn, selected, training, heldOut })
  }
  const only = sources.map((s) => s.name)
  const response = await withClient(
    directory,
    { allowOrigin: [], allowWrite: [], allowDataset: files, only },
    async (client) => {
      const catalog = await client.listTools()
      assert.equal(catalog.tools.length, only.length)
      assert.ok(catalog.tools.every((tool) => tool.annotations.readOnlyHint))
      let result
      for (const name of only) {
        result = await call(client, name, { key: 'D40' })
        assert.deepEqual(result, { price: '80', zone: 'East' })
      }
      return result
    },
  )
  console.log(JSON.stringify({ sources, skipped, response }, null, 2))
} finally {
  await rm(root, { recursive: true, force: true })
}
