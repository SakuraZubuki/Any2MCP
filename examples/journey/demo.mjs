import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workshop } from './app.mjs'
import { discoverJourney } from '../../dist/journey/index.js'
import { learned, saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'

const examples = JSON.parse(await readFile(new URL('./examples.json', import.meta.url), 'utf8'))
const app = await workshop()
const root = await mkdtemp(join(tmpdir(), 'any2mcp-journey-'))
const dir = join(root, 'tools')
try {
  const result = await discoverJourney(app.url, { examples })
  const tool = learned({ name: 'book_room', ...result })
  await saveTool(dir, tool)
  assert.equal(tool.contract.match, 'title')
  const policy = {
    allowOrigin: [app.origin],
    allowWrite: [tool.name],
    writeJournal: join(root, 'journal'),
  }
  const values = { title: '青花 · Pots & bowls', room: 'Studio C' }
  const input = { ...values, requestId: randomUUID() }
  const book = () => withClient(dir, policy, (c) => call(c, tool.name, input))
  const first = await book()
  const repeated = await book()
  assert.deepEqual(first, { confirmed: values.title, delivery: 'submitted' })
  assert.equal(repeated.delivery, 'prior_confirmation')
  assert.deepEqual(app.state.records, [...examples, values])
  assert.equal(app.state.posts, examples.length + 1)
  console.log(
    JSON.stringify(
      {
        demonstrations: examples.length,
        match: tool.contract.match,
        first: first.delivery,
        repeated: repeated.delivery,
        newReservations: app.state.posts - examples.length,
      },
      null,
      2,
    ),
  )
} finally {
  app.close()
  await rm(root, { recursive: true, force: true })
}
