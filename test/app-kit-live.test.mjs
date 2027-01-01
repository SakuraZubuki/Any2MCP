import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { call } from '../dist/client.js'
import { sandbox } from '../examples/app-kit/sandbox.mjs'
const image = process.env.ANY2MCP_COLLECTION_IMAGE
for (const [title, target, mode] of [
  ['verify generated tools against real MPD, Taskwarrior and Calibre collections', image, 'base'],
  [
    'verify native Timewarrior readback and the reviewed Audacious translator',
    process.env.ANY2MCP_BRIDGES_IMAGE,
    'bridges',
  ],
  [
    'verify pinned silent files in the paused Quod Libet queue and a GNU tar archive',
    process.env.ANY2MCP_FILES_IMAGE,
    'files',
  ],
  ['verify compact UTC deadlines, tags and row counts in Taskwarrior', image, 'deadlines'],
  [
    'verify khal calendar intervals with separate ICS readback',
    process.env.ANY2MCP_CALENDAR_IMAGE,
    'calendar',
  ],
  [
    'verify Todoman Unix deadlines against independent VTODO files',
    process.env.ANY2MCP_TODOMAN_IMAGE,
    'todoman',
  ],
  ['verify exact Taskwarrior projects and a single-project service', image, 'projects'],
  [
    'verify separate stored MPD playlists and a fixed Liked service',
    process.env.ANY2MCP_PLAYLIST_IMAGE,
    'playlists',
  ],
]) {
  test(title, { skip: !target, timeout: 180000 }, async () => {
    await sandbox(target, mode)
  })
}

// Exercise the same host configs and review commands a user receives.
// The MCP clients here live outside the container.
const playlists = process.env.ANY2MCP_PLAYLIST_IMAGE
test(
  'the MPD studio publishes a new host connection from an author lesson',
  { skip: !playlists, timeout: 120000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-studio-'))
    const out = join(dir, 'session')
    const script = fileURLToPath(new URL('../examples/app-kit/sandbox.mjs', import.meta.url))
    const host = async (cmd, ...args) =>
      (
        await promisify(execFile)(process.execPath, [script, cmd, out, ...args], {
          signal: t.signal,
        })
      ).stdout.trim()
    const job = spawn(process.execPath, [script, playlists, out], {
      stdio: ['ignore', 'pipe', 'inherit'],
      signal: t.signal,
    })
    const closed = once(job, 'close')
    t.after(async () => {
      job.kill('SIGTERM')
      const [exit] = await closed
      await rm(dir, { recursive: true, force: true })
      assert.equal(exit, 0)
    })
    await Promise.race([
      once(job.stdout, 'data'),
      closed.then(() => {
        throw Error('Studio did not start')
      }),
    ])
    async function run(file, action) {
      const config = JSON.parse(await readFile(join(out, file + '.json'), 'utf8'))
      const client = new Client({ name: 'studio-client', version: '1' })
      try {
        await client.connect(new StdioClientTransport(config.mcpServers[file]))
        return await action((name, args = {}) => call(client, name, args))
      } finally {
        await client.close()
      }
    }
    const pinned = await run('author', async (ask) => {
      const { catalog } = await ask('a2m_catalog')
      const inputs = catalog.actions[0].demos.map(({ args }) => ({
        track: args.song,
        playlist: args.mix,
      }))
      return ask('a2m_publish', { tools: [{ name: 'save_for_work', inputs, scopeValue: 'Focus' }] })
    })
    const service = 'tool-' + pinned.pin
    assert.equal(await host('connect', pinned.pin), join(out, service + '.json'))
    const track = 'Quiet 4.wav'
    const invoke = () =>
      run(service, (ask) => ask('save_for_work', { track, requestId: 'studio_request_0001' }))
    const read = () =>
      run('reader', (ask) => ask('find_playlist_track', { where: { song: track } }))
    const pending = await invoke()
    assert.equal(pending.status, 'approval_required')
    const grant = JSON.parse(await host('review', pending.request))
    assert.deepEqual(grant.write.slice(-3), ['addplaylist', 'Focus', track])
    assert.equal((await read()).total, 0)
    await host('review', pending.request, '--confirm-write')
    assert.equal((await invoke()).status, 'verified')
    assert.equal((await invoke()).status, 'prior_confirmation')
    const { items, total } = await read()
    assert.equal(total, 1)
    assert.deepEqual(items[0].fields, { mix: 'Focus', song: track })
  },
)
