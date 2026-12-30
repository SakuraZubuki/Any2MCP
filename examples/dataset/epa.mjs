// Accept an explicitly reviewed, local copy of the public US EPA AQS Units CSV.
// This script does not download data or persist local paths.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

if (process.argv.length !== 3) throw new Error('Supply one reviewed AQS units.csv file')
const file = resolve(process.argv[2])
const dir = await mkdtemp(join(tmpdir(), 'any2mcp-units-'))
const cli = async (...args) => {
  try {
    return JSON.parse(
      (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args, '--tools', dir]))
        .stdout,
    )
  } catch {
    throw new Error('Check the reviewed AQS unit file and the local build')
  }
}
try {
  const { sourceDigest, rows } = await cli(
    'learn-dataset',
    file,
    '--name',
    'unit_name',
    '--key',
    'Unit Code',
    '--column',
    'Units',
  )
  for (const [key, expected] of [
    ['007', 'Parts per million'],
    ['011', 'Meters/second'],
  ]) {
    const { value } = await cli(
      'call',
      'unit_name',
      JSON.stringify({ key }),
      '--allow-dataset',
      file,
      '--only',
      'unit_name',
    )
    assert.ok(value === expected, 'Check for an updated public units table')
  }
  console.log(JSON.stringify({ sourceDigest, rows, verified: 2 }, null, 2))
} finally {
  await rm(dir, { recursive: true, force: true })
}
