import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { timetable } from './service.mjs'

const dir = await mkdtemp(join(tmpdir(), 'any2mcp-graphql-'))
const app = await timetable()
const cli = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args, '--tools', dir])).stdout,
  )
try {
  const { report, authorization } = await cli(
    'import-graphql',
    'examples/graphql/timetable.graphql',
    '--url',
    app.url,
  )
  assert.equal(app.requests.length, 0)
  const grant = ['--allow-origin', app.origin]
  const list = await cli(
    'call',
    'graphql_departures',
    JSON.stringify({
      filter_region: 'COAST',
      filter_criteria_minRating: '4',
      filter_criteria_limit: '2',
      filter_criteria_includeFull: 'true',
    }),
    ...grant,
    '--only',
    'graphql_departures',
  )
  assert.equal(list.count, '2')
  const linked = await cli(
    'pipe',
    'graphql_trip.start_station',
    'graphql_directions.station',
    '{"code":"T1"}',
    ...grant,
    '--only',
    'graphql_trip',
    '--only',
    'graphql_directions',
  )
  assert.deepEqual(linked, { value: '海港 · 3 号站台' })
  console.log(
    JSON.stringify({ report, authorization, departures: JSON.parse(list.rows), linked }, null, 2),
  )
} finally {
  app.close()
  await rm(dir, { recursive: true, force: true })
}
