import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commands } from '../walkthrough/support.mjs'
import { collections } from './catalogue.mjs'

const work = await mkdtemp(join(tmpdir(), 'any2mcp-spec-lookup-'))
const app = await collections()
try {
  const { run } = commands(work)
  const opts = ['--tools', 'tools']
  for (const [fixture, id, key] of [
    ['../spec/fastapi.json', 'recent_exhibits', 'title'],
    ['floors.json', 'floor_wing', 'level'],
  ]) {
    const doc = fileURLToPath(new URL(fixture, import.meta.url))
    const imported = await run(
      'import-spec',
      doc,
      '--origin',
      app.origin,
      '--operation',
      id,
      '--lookup-key',
      key,
      ...opts,
    )
    assert.equal(imported.authorization, 'none')
    assert.equal(imported.report.summary.accepted, 1)
  }
  assert.deepEqual(app.requests, [])
  const input = JSON.stringify({ limit: '3', key: 'Cloud study' })
  opts.push('--allow-origin', app.origin, '--only', 'recent_exhibits')
  const exhibit = await run('call', 'recent_exhibits', input, ...opts)
  assert.deepEqual(exhibit, { gallery_name: 'East', gallery_level: '2', on_view: 'true' })
  const room = await run(
    'pipe',
    'recent_exhibits.gallery_level',
    'floor_wing.key',
    input,
    ...opts,
    '--only',
    'floor_wing',
  )
  assert.deepEqual(room, { wing: '绘画厅' })
  assert.deepEqual(
    app.requests.map((r) => r.url),
    ['/recent?limit=3', '/recent?limit=3', '/floors'],
  )
  console.log(JSON.stringify({ exhibit, room, requests: app.requests }, null, 2))
} finally {
  app.close()
  await rm(work, { force: true, recursive: true })
}
