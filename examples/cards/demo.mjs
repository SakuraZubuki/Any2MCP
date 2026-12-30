import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { learned, saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'
import { discoverSite } from '../../dist/site/index.js'
import { studio } from './app.mjs'

const dir = await mkdtemp(join(tmpdir(), 'any2mcp-studio-'))
const app = await studio()
try {
  const { tools, report } = await discoverSite([app.origin, app.origin + '/events'], 'studio')
  assert.deepEqual(
    app.requests.map(({ path }) => path),
    ['/', '/events'],
  )
  assert.equal(report.summary.generated, 3)
  for (const tool of tools) await saveTool(dir, learned(tool))
  const [depot, events] = report.pages
  const result = await withClient(
    dir,
    { allowOrigin: [app.origin], allowWrite: [] },
    async (c) => ({
      current: await call(c, depot.cards[0].tool, { sku: 'IN-03' }),
      previous: await call(c, depot.tables[0].tool, { sku: 'IN-03' }),
      workshop: await call(c, events.cards[0].tool, { column_1: 'W-23' }),
    }),
  )
  assert.equal(result.current.available, '24')
  assert.equal(result.previous.available, '10')
  assert.equal(result.workshop.column_2, '蓝染')
  assert.deepEqual(
    app.requests.map(({ path }) => path),
    ['/', '/events', '/', '/', '/events'],
  )
  console.log(JSON.stringify({ summary: report.summary, ...result }, null, 2))
} finally {
  app.close()
  await rm(dir, { recursive: true, force: true })
}
