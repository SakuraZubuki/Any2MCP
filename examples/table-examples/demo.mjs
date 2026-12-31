import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { learned, saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'
import { learnTableExamples } from '../../dist/table/index.js'
import { fixture } from './app.mjs'

const app = await fixture()
const directory = await mkdtemp(join(tmpdir(), 'any2mcp-quotes-'))
try {
  const raw = await readFile(new URL('./samples.json', import.meta.url), 'utf8')
  const spec = await learnTableExamples(app.url, JSON.parse(raw))
  await saveTool(directory, learned({ name: 'quote', ...spec }))
  const report = await withClient(
    directory,
    { allowOrigin: [app.origin], allowWrite: [], only: ['quote'] },
    async (client) => {
      const first = await call(client, 'quote', { key: 'D40' })
      const second = await call(client, 'quote', { key: 'E50' })
      assert.deepEqual(first, { price: '80', zone: 'East' })
      assert.deepEqual(second, { price: '51', zone: 'West' })
      return { first, second, differenceInYuan: Number(first.price) - Number(second.price) }
    },
  )
  assert.equal(app.requests.length, 4)
  assert.ok(app.requests.every((r) => r.path === '/catalog' && r.method === 'GET' && !r.cookie))
  const {
    caption,
    columns,
    projection: { training, heldOut },
  } = spec.contract
  console.log(
    JSON.stringify(
      { caption, columns, training, heldOut, ...report, documentReads: app.requests.length },
      null,
      2,
    ),
  )
} finally {
  app.close()
  await rm(directory, { recursive: true, force: true })
}
