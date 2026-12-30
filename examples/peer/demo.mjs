import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const file = 'examples/peer/service.mjs'
const works = 'examples/dataset/works.csv'
const dir = await mkdtemp(join(tmpdir(), 'any2mcp-peer-demo-'))
const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
try {
  const catalog = await cli('discover-peer', file, '--confirm-peer')
  assert.deepEqual(catalog.summary, { supported: 2, unsupported: 1 })
  for (const [operation, name, examples] of [
    ['deliveryZone', 'delivery_zone', 'examples/peer/zones.json'],
    ['estimateFreight', 'freight_cost', 'examples/peer/freight.json'],
  ]) {
    const report = await cli(
      'learn-peer',
      file,
      '--confirm-peer',
      '--operation',
      operation,
      '--name',
      name,
      '--examples',
      examples,
      '--tools',
      dir,
    )
    assert.equal(report.sourceDigest, catalog.sourceDigest)
    assert.equal(report.training, 2)
    assert.equal(report.heldOut, 1)
  }
  await cli('learn-dataset', works, '--name', 'hall_code', '--column', '展厅代码', '--tools', dir)
  const quote = await cli(
    'run',
    'examples/peer/quote.json',
    '{"item":"002","grams":"1501"}',
    '--tools',
    dir,
    '--allow-peer',
    file,
    '--allow-peer-tool',
    'delivery_zone',
    '--allow-peer-tool',
    'freight_cost',
    '--allow-dataset',
    works,
    '--only',
    'hall_code',
    '--only',
    'delivery_zone',
    '--only',
    'freight_cost',
  )
  assert.deepEqual(quote, { zone: 'West', days: '2', cents: '720' })
  console.log(JSON.stringify({ server: catalog.server, summary: catalog.summary, quote }, null, 2))
} finally {
  await rm(dir, { recursive: true, force: true })
}
