import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const template = await readFile(new URL('../examples/app-kit/ncm.mjs', import.meta.url), 'utf8')
const load = (code) => import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
const account = 'owner1'
const playlist = 'list2'
const song = 'a'.repeat(32)
const previous = 'b'.repeat(32)
const input = {
  action: 'add_to_playlist',
  requestId: 'offline-request-01',
  args: { playlist_id: playlist, song_id: song },
}
const skip = process.platform === 'win32'

// A synthetic CLI contract, intentionally unrelated to the vendor's command
// names or response envelopes. No ncm-cli or user configuration is needed.
const program = `
const fs = require('node:fs')
const root = process.env.HOME
const file = root+'/state.json'
const state = JSON.parse(fs.readFileSync(file,'utf8'))
const argv = process.argv.slice(2)
const intent = argv.pop()
if (!intent || argv.pop() !== '--userInput' || process.env.PATH !== '/usr/bin:/bin' || process.env.NODE_OPTIONS) process.exit(2)
const [command, playlist, song] = argv
fs.appendFileSync(root+'/calls',command+' ')
if (state.mode === 'error') {
  console.error('fixture detail must not escape')
  process.exit(3)
}
if (command==='fixture-owner' && argv.length===1) console.log(JSON.stringify(state.account))
else if (command==='fixture-list' && argv.length===2 && playlist==='list2') console.log(JSON.stringify(state.page))
else if (command==='fixture-add' && argv.length===3 && playlist==='list2') {
  const songs = state.page.songIds
  if (state.mode === 'replace') songs.shift()
  songs.push(state.mode === 'other' ? 'c'.repeat(32) : song)
  state.page.trackCount = songs.length
  if (state.mode === 'logout') state.account='different'
  if (state.mode === 'partial') state.page.hasMore=true
  fs.writeFileSync(file,JSON.stringify(state))
  console.log('true')
} else process.exit(4)
`

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-music-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dist = join(root, '@music163/ncm-cli/dist')
  const entry = join(dist, 'index.js')
  const home = join(root, 'isolated')
  await mkdir(dist, { recursive: true })
  await mkdir(home, { mode: 0o700 })
  await writeFile(entry, program, { mode: 0o600 })
  const sha256 = createHash('sha256').update(program).digest('hex')
  const log = join(home, 'calls')
  await writeFile(log, '')
  let code = template
  for (const [key, value] of Object.entries({ entry, sha256, home, account, playlist }))
    code = code.replace('const ' + key + " = ''", 'const ' + key + ' = ' + JSON.stringify(value))
  const adapter = await load(
    code.replace(
      'const protocol = null',
      `const protocol = {
    account: async run=>JSON.parse(await run(['fixture-owner'])),
    members: async (run,id)=>JSON.parse(await run(['fixture-list',id])),
    add: async (run,id,song)=>JSON.parse(await run(['fixture-add',id,song])),
  }`,
    ),
  )
  async function reset(change = {}) {
    const page = {
      ownerId: account,
      playlistId: playlist,
      offset: 0,
      hasMore: false,
      trackCount: 1,
      songIds: [previous],
    }
    await writeFile(
      join(home, 'state.json'),
      JSON.stringify({ account, ...change, page: { ...page, ...change.page } }),
    )
    await writeFile(log, '')
  }
  await reset()
  return { adapter, entry, reset, calls: () => readFile(log, 'utf8') }
}

test('the public playlist template is unbound and never attempts authentication', async () => {
  const adapter = await load(template)
  for (const method of ['read', 'write'])
    await assert.rejects(adapter[method](input), /^Error: NCM_UNBOUND$/)
})

test(
  'a fixed fake client verifies exact playlist membership and suppresses duplicates',
  { skip },
  async (t) => {
    const { adapter, calls } = await fixture(t)
    assert.equal(await adapter.read(input), null)
    await adapter.write(input)
    assert.equal(
      await calls(),
      'fixture-owner fixture-list fixture-owner fixture-list fixture-add fixture-owner fixture-list ',
    )
    assert.deepEqual(await adapter.read(input), { id: song, fields: input.args })
    await adapter.write({ ...input, requestId: 'offline-request-02' })
    assert.equal((await calls()).split('fixture-add').length, 2)
  },
)

test(
  'reject unsupported actions, field injection, changed programs and ambiguous lists before writing',
  { skip },
  async (t) => {
    const { adapter, reset, calls, entry } = await fixture(t)
    for (const change of [
      { action: 'like_track' },
      { requestId: '-' },
      { args: { ...input.args, playlist_id: 'other' } },
      { args: { ...input.args, song_id: '--help' } },
      { args: { ...input.args, song_id: '123' } },
      { args: { ...input.args, option: 'extra' } },
    ])
      await assert.rejects(adapter.write({ ...input, ...change }), /NCM_UNVERIFIED/)
    assert.equal(await calls(), '')
    for (const change of [
      { account: 'other' },
      { page: { ownerId: 'other' } },
      { page: { playlistId: 'other' } },
      { page: { hasMore: true } },
      { page: { offset: 10 } },
      { page: { trackCount: 2 } },
      { page: { songIds: [previous, previous], trackCount: 2 } },
      { page: { songIds: [song.toUpperCase()] } },
      { page: { songIds: undefined } },
      { page: { cursor: 'more' } },
      { mode: 'error' },
    ]) {
      await reset(change)
      await assert.rejects(adapter.write(input), /^Error: NCM_UNVERIFIED$/)
      assert.doesNotMatch(await calls(), /fixture-add/)
    }
    await reset()
    await writeFile(entry, program + '\n')
    await assert.rejects(adapter.write(input), /NCM_UNVERIFIED/)
    assert.equal(await calls(), '')
  },
)

test(
  'an acknowledgement alone never proves insertion, retries or accepts collateral changes',
  { skip },
  async (t) => {
    const { adapter, calls, reset } = await fixture(t)
    for (const mode of ['other', 'replace', 'logout', 'partial']) {
      await reset({ mode })
      await assert.rejects(adapter.write(input), /NCM_UNVERIFIED/)
      assert.equal((await calls()).split('fixture-add').length, 2)
    }
  },
)
