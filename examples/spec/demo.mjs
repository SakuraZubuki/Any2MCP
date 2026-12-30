import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { localOrigin } from '../../dist/primitives.js'
import { catalogue } from './catalogue.mjs'

// A caller can explicitly point this demonstration at the matching local FastAPI app.
const app = process.argv[2] === undefined ? await catalogue() : undefined
const origin = localOrigin.parse(app?.origin ?? process.argv[2])
const dir = await mkdtemp(join(tmpdir(), 'any2mcp-spec-'))
const cli = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args, '--tools', dir])).stdout,
  )
try {
  const { report } = await cli('import-spec', 'examples/spec/fastapi.json', '--origin', origin)
  const grants = ['--allow-origin', origin, '--only', 'exhibit_info', '--only', 'find_label']
  const input = JSON.stringify({ number: '3', language: 'zh' })
  const exhibit = await cli('call', 'exhibit_info', input, ...grants)
  assert.deepEqual(exhibit, {
    title: '盛夏',
    gallery_name: '东馆',
    gallery_level: '3',
    on_view: 'false',
  })
  const linked = await cli('pipe', 'exhibit_info.gallery_name', 'find_label.term', input, ...grants)
  assert.deepEqual(linked, { name: '东馆', level: '2' })
  console.log(
    JSON.stringify({ mode: app ? 'local fixture' : 'FastAPI', report, exhibit, linked }, null, 2),
  )
} finally {
  app?.close()
  await rm(dir, { recursive: true, force: true })
}
