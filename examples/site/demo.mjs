import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { learned, saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'
import { discoverSite } from '../../dist/site/index.js'
import { library } from '../table/serve.mjs'
import { foundry } from './app.mjs'

const dir = await mkdtemp(join(tmpdir(), 'any2mcp-sites-'))
const depot = await foundry()
const books = await library()
try {
  const first = await discoverSite(
    [depot.origin, depot.origin + '/partners', depot.origin + '/crosswalk'],
    'depot',
  )
  const second = await discoverSite([books.origin], 'library')
  assert.deepEqual(
    depot.requests.map((r) => r.path),
    ['/', '/partners', '/crosswalk'],
  )
  assert.equal(first.report.summary.generated, 3)
  assert.equal(first.report.pages[2].tables[0].reason, 'SITE_AMBIGUOUS_KEY')
  assert.equal(second.report.summary.generated, 1)
  const tools = [...first.tools, ...second.tools]
  for (const tool of tools) await saveTool(dir, learned(tool))
  const results = await withClient(
    dir,
    { allowOrigin: [depot.origin, books.origin], allowWrite: [] },
    async (c) => {
      const lookup = (key, value) =>
        call(c, tools.find((t) => t.contract.key === key).name, { [key]: value })
      return {
        part: await lookup('sku', 'CL-02'),
        dock: await lookup('dock_code', 'D-4'),
        partner: await lookup('name', 'Finch'),
        book: await lookup('column_1', 'BK-013'),
      }
    },
  )
  assert.equal(results.part.item, 'Blue clay')
  assert.equal(results.dock.opens, '09:30')
  assert.equal(results.partner.region, 'South')
  assert.equal(results.book.column_2, '沿河散步')
  console.log(
    JSON.stringify(
      { foundry: first.report.summary, library: second.report.summary, results },
      null,
      2,
    ),
  )
} finally {
  depot.close()
  books.close()
  await rm(dir, { recursive: true, force: true })
}
