#!/usr/local/bin/node
// Only the offline, single-playlist fixture. Use an immutable copy in the reviewed image.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { lstatSync, readFileSync, realpathSync, statfsSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual as same } from 'node:util'

const dir = '/tmp/silent/'
const names = ['Opal 1.wav', 'Dusk 2.wav', 'Moon 3.wav', 'Amber 6.wav', 'Rain 7.wav']
const bus = '/tmp/music-bus'
function check(ok, reason) {
  if (!ok) throw Error(reason)
}

function verify(name) {
  const path = dir + name
  const stat = lstatSync(path)
  check(
    realpathSync(path) === path &&
      stat.isFile() &&
      stat.uid === process.getuid() &&
      stat.nlink === 1 &&
      [2044, 16044].includes(stat.size),
    'Unexpected sample file',
  )
  // The only accepted files are the two exact silence() fixtures (125 ms or 1 s).
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex')
  check(
    [
      '81d7d20885f44635e6a2eae5e5a471d24ebd0328caf7b18b777bf8519f85ae3c',
      '56d4af65701c26df20bd4021eda95b6e830348ce3a746086079fe89285548dc9',
    ].includes(digest),
    'Expected the approved silent sample',
  )
}

function aud(...args) {
  const out = spawnSync('/usr/bin/audtool', ['select-displayed', ...args], {
    env: { LC_ALL: 'C.UTF-8', DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + bus },
    encoding: 'utf8',
    timeout: 1500,
    maxBuffer: 4096,
  })
  check(!out.error && out.status === 0 && !out.stderr, 'audtool failed')
  return out.stdout
}

function count() {
  const text = aud(
    'version',
    'playback-status',
    'number-of-playlists',
    'current-playlist',
    'current-playlist-name',
    'playqueue-length',
    'playlist-length',
  )
  const result = /^Audacious 4\.4\.2\nstopped\n1\n1\nNew Playlist\n0\n([0-5])\n$/.exec(text)
  check(result, 'Unexpected player or playlist state')
  return Number(result[1])
}

function snapshot() {
  const n = count()
  const rows = []
  for (let i = 1; i <= n; i++) {
    const path = aud('playlist-song-filename', String(i))
    const name = names.find((item) => path === dir + item + '\n')
    check(name && !rows.includes(name), 'Unknown or duplicate playlist member')
    verify(name)
    rows.push(name)
  }
  check(count() === n, 'Playlist changed during read')
  return rows
}

async function main() {
  const [action, name, ...extra] = process.argv.slice(2)
  check(
    !extra.length &&
      ((action === 'list' && name === undefined) || (action === 'append' && names.includes(name))),
    'Usage: queue.mjs list | append FILENAME',
  )
  check(
    process.platform === 'linux' && statfsSync('/tmp').type === 0x01021994,
    'Expected private tmpfs',
  )
  const socket = lstatSync(bus)
  check(socket.isSocket() && socket.uid === process.getuid(), 'Expected private session bus')

  // A Linux abstract socket serializes CLI calls without a persistent lock file.
  const lock = createServer((client) => client.destroy())
  await once(lock.listen('\0any2mcp-audacious-queue'), 'listening')
  try {
    const before = snapshot()
    check(same(before, snapshot()), 'Unstable playlist')
    if (action === 'list') {
      for (const item of before) console.log(item)
      return
    }
    check(!before.includes(name), 'Already listed')
    verify(name)
    check(aud('playlist-addurl', dir + name) === '', 'Unexpected append response')
    // Audacious may commit asynchronously. Never resend an append.
    for (let retry = 0; retry < 10; retry++) {
      const after = snapshot()
      if (same(after, [...before, name])) {
        check(same(after, snapshot()), 'Unstable append')
        return
      }
      check(same(after, before), 'Unexpected playlist change')
      await wait(40)
    }
    throw Error('Append unconfirmed')
  } finally {
    lock.close()
  }
}

main().catch((error) => {
  console.error(error.code || error.message)
  process.exitCode = 1
})
