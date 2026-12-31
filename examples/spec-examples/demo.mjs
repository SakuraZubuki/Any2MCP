import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { call, withClient } from '../../dist/client.js'
import { commands } from '../walkthrough/support.mjs'
import { catalogue, candidates } from './catalogue.mjs'

const file = (path) => fileURLToPath(new URL(path, import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'any2mcp-spec-examples-'))
const app = await catalogue()
try {
  const { run } = commands(root)
  const name = 'exhibit_location'
  const report = await run(
    'import-spec',
    file('openapi.json'),
    '--origin',
    app.origin,
    '--examples',
    file('samples.json'),
    '--name',
    name,
    '--confirm-read',
    ...candidates.flatMap((op) => ['--candidate', op]),
    '--tools',
    'tools',
  )
  assert.equal(report.authorization, 'none')
  assert.equal(report.operation, 'museum_inventory')
  assert.equal(report.lookup.key, 'code')
  assert.deepEqual(
    app.requests.map((r) => r.url),
    ['/museum', '/reserve', '/museum'],
  )
  const grant = { allowOrigin: [app.origin], allowWrite: [], only: [name] }
  const unseen = await withClient(join(root, 'tools'), grant, async (client) => {
    const catalog = await client.listTools()
    assert.deepEqual(
      catalog.tools.map((t) => t.name),
      [name],
    )
    assert.deepEqual(Object.keys(catalog.tools[0].outputSchema.properties), ['item', 'hall'])
    return call(client, name, { key: 'J64' })
  })
  assert.deepEqual(unseen, { item: '深海', hall: 'H-40' })
  assert.deepEqual(
    app.requests.map((r) => r.url),
    ['/museum', '/reserve', '/museum', '/museum'],
  )
  const { operation, lookup, examples } = report
  console.log(
    JSON.stringify(
      {
        name,
        operation,
        key: lookup.key,
        bindings: examples.bindings,
        training: examples.training,
        heldOut: examples.heldOut,
        unseen,
        requests: app.requests,
      },
      null,
      2,
    ),
  )
} finally {
  app.close()
  await rm(root, { recursive: true, force: true })
}
