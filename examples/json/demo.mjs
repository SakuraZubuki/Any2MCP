import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { warehouse } from './warehouse.mjs'
import { withClient, call } from '../../dist/client.js'
const root = await mkdtemp(join(tmpdir(), 'any2mcp-json-'))
const tools = join(root, 'tools')
const app = await warehouse()
const file = (path) => fileURLToPath(new URL(path, import.meta.url))
const run = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, [
        file('../../dist/cli.js'),
        ...args,
        '--tools',
        tools,
      ])
    ).stdout,
  )
try {
  const { file: manifest, ...learned } = await run(
    'learn-json',
    app.url,
    '--name',
    'inventory',
    '--examples',
    file('./examples.json'),
    '--confirm-read',
  )
  const { contract } = JSON.parse(await readFile(manifest, 'utf8'))
  const verified = []
  await withClient(tools, { allowOrigin: [app.origin], allowWrite: [] }, async (client) => {
    for (const aisle of ['北 & 南', 'Drawer', 'Empty']) {
      const before = app.seen.length
      const result = await call(client, 'inventory', { aisle })
      const want = app.expected.get(aisle) ?? []
      assert.deepEqual(JSON.parse(result.rows), want)
      assert.equal(result.count, String(want.length))
      assert.equal(result.label, want.length === 1 ? want[0].label : '')
      assert.equal(result.stock, want.length === 1 ? String(want[0].stock) : '')
      verified.push({ requests: app.seen.length - before, records: want.length })
    }
  })
  assert.deepEqual(
    verified.map((v) => v.requests),
    [3, 1, 1],
  )
  console.log(
    JSON.stringify(
      {
        learned,
        query: contract.query,
        collection: contract.collection,
        columns: contract.columns,
        verified,
      },
      null,
      2,
    ),
  )
} finally {
  app.close()
  await rm(root, { recursive: true, force: true })
}
