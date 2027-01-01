// One disposable MPD database per run. No playback, external music or user profile.
// https://www.musicpd.org/doc/mpc/html/  https://mpd.readthedocs.io/en/stable/user.html
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

// 1/8 s of mono PCM silence at 8 kHz. The database only needs local file metadata.
function silence() {
  const bytes = Buffer.alloc(44 + 2000)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24)
  bytes.writeUInt32LE(16000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  return bytes
}

async function withMpd(songs, baseline, action) {
  assert.equal(process.platform, 'linux')
  assert.notEqual(process.getuid(), 0)
  await access('/.dockerenv')
  assert.ok(
    Object.keys(networkInterfaces()).every((name) => name === 'lo'),
    'Use --network none',
  )
  const root = await mkdtemp('/tmp/any2mcp-media-')
  const options = { cwd: root, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: root } }
  const playlists = root + '/playlists'
  const executable = '/usr/bin/mpc'
  const socket = root + '/mpd.sock'
  const host = ['--host', socket]
  const read = [...host, '--format', '%file%', 'playlist']
  async function lines(args) {
    const { stdout } = await run(executable, args, { ...options, timeout: 4000, maxBuffer: 4096 })
    if (!stdout) return []
    assert.ok(stdout.endsWith('\n'))
    const names = stdout.slice(0, -1).split('\n')
    assert.ok(names.every((song) => songs.includes(song)))
    return names
  }
  const queue = () => lines(read)
  let server, closed
  try {
    await mkdir(root + '/music')
    const wav = silence()
    for (const song of songs) await writeFile(root + '/music/' + song, wav, { flag: 'wx' })
    if (baseline.length) {
      await mkdir(playlists)
      for (const { mix, song } of baseline)
        await writeFile(`${playlists}/${mix}.m3u`, song + '\n', { flag: 'wx' })
    }
    const config = root + '/mpd.conf'
    // MPD checks "control" for playlistadd and "add" for the playback queue.
    const permission = baseline.length ? 'control' : 'add'
    await writeFile(
      config,
      `music_directory "${root}/music"
${baseline.length ? `playlist_directory "${playlists}"` : ''}
db_file "${root}/database"
bind_to_address "${socket}"
zeroconf_enabled "no"
default_permissions "read"
local_permissions "read,${permission}"
audio_output {
  type "null"
  name "Discard"
}
`,
      { flag: 'wx', mode: 0o600 },
    )
    server = spawn('/usr/bin/mpd', ['--no-daemon', '--stderr', config], {
      ...options,
      stdio: 'ignore',
    })
    closed = new Promise((resolve) => {
      server.once('error', resolve)
      server.once('close', resolve)
    })
    // A new database scans music_directory asynchronously. Never issue a play or update command.
    const deadline = Date.now() + 8000
    while (true) {
      assert.ok(
        server.pid && server.exitCode === null && Date.now() < deadline,
        'MPD startup failed',
      )
      if (
        await access(socket).then(
          () => true,
          () => false,
        )
      ) {
        const library = await lines([...host, '--format', '%file%', 'listall'])
        if (library.length === songs.length) {
          assert.deepEqual([...library].sort(), [...songs].sort())
          break
        }
      }
      await delay(50)
    }
    assert.deepEqual(await queue(), [])
    const { stdout: version } = await run(
      '/usr/bin/dpkg-query',
      ['-W', '-f=${Package}=${Version} ', 'mpc', 'mpd'],
      { ...options, timeout: 3000 },
    )
    const app = {
      app: 'Music Player Daemon',
      revision: version.trim(),
      executable,
      read: [...read],
      format: 'lines',
    }
    return await action({ app, host, queue, lines, playlists })
  } finally {
    if (server && closed) {
      server.kill('SIGTERM')
      const timeout = setTimeout(() => server.kill('SIGKILL'), 2000)
      await closed
      clearTimeout(timeout)
    }
    await rm(root, { recursive: true, force: true })
  }
}

export async function withMedia(action) {
  const songs = ['Morning Dawn.wav', 'Lake 2.wav', 'Cloud 3.wav', 'Quiet 4.wav', 'River 5.wav']
  return withMpd(songs, [], ({ app, host, queue }) => {
    const recipe = {
      ...app,
      action: {
        id: 'enqueue_track',
        description: '把一份指定的本地静音样本加入临时 MPD 队列。',
        fields: { song: 'text' },
        allowed: { song: [...songs] },
      },
      lookup: {
        name: 'find_queued_track',
        description: '查找临时队列里获准查看的静音样本。',
        fields: ['song'],
      },
      examples: songs.slice(0, 3).map((song) => ({ args: { song }, argv: [...host, 'add', song] })),
    }
    return action({ recipe, songs: [...songs], list: queue })
  })
}

export async function withPlaylists(action) {
  const baseline = [
    { mix: 'Focus', song: 'Focus Start.wav' },
    { mix: 'Liked', song: 'Liked Start.wav' },
  ]
  const inputs = [
    { mix: 'Focus', song: 'Morning Dawn.wav' },
    { mix: 'Liked', song: 'Lake 2.wav' },
    { mix: 'Focus', song: 'Cloud 3.wav' },
    { mix: 'Liked', song: 'Quiet 4.wav' },
    { mix: 'Focus', song: 'Quiet 4.wav' },
  ]
  const mixes = baseline.map(({ mix }) => mix)
  const songs = [...new Set([...baseline, ...inputs].map(({ song }) => song))]
  return withMpd(songs, baseline, async ({ app, host, queue, lines, playlists }) => {
    // Verify MPD's view against the stored playlist bytes, including order and duplicates.
    async function list() {
      assert.deepEqual(await queue(), [])
      assert.deepEqual((await readdir(playlists)).sort(), mixes.map((mix) => mix + '.m3u').sort())
      const rows = []
      for (const mix of mixes) {
        const tracks = await lines([...app.read, mix])
        const saved = await readFile(`${playlists}/${mix}.m3u`, 'utf8')
        assert.equal(saved, tracks.map((song) => song + '\n').join(''))
        rows.push(...tracks.map((song) => ({ mix, song })))
      }
      return rows
    }
    assert.deepEqual(await list(), baseline)
    const recipe = {
      ...app,
      read: [...app.read, { scope: 'mix' }],
      action: {
        id: 'add_playlist_track',
        description: '把指定的本地静音样本加入一份已有的临时 MPD 歌单。',
        fields: { mix: 'text', song: 'text' },
        allowed: { mix: [...mixes], song: [...songs] },
      },
      lookup: {
        name: 'find_playlist_track',
        description: '按歌单名或文件名查询临时 MPD 歌单中的静音样本。',
        fields: ['mix', 'song'],
      },
      examples: inputs.slice(0, 3).map(({ mix, song }) => ({
        args: { mix, song },
        argv: [...host, 'addplaylist', mix, song],
      })),
    }
    return action({ recipe, inputs, list, baseline })
  })
}
