// 网易云音乐歌单适配模板，默认关闭。只在私有工作区副本中完成配置。
// https://github.com/NetEase/skills/blob/master/netease-music-cli/SKILL.md
// https://www.npmjs.com/package/@music163/ncm-cli/v/0.1.7
// 公开说明没有承诺成员查询的完整输出。0.1.7 在未配置的空环境中连
// commands 和 --help 都要求 API Key。未核实本机版本的接口时，保持关闭。
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { promisify } from 'node:util'

// 固定官方包 dist/index.js 的真实路径、摘要和本人已配置的独立 HOME。
// 只填公开账号 ID 和本人创建的目标歌单 ID，勿填凭据。ID 会出现在进程参数中。
const entry = ''
const sha256 = ''
const home = ''
const account = ''
const playlist = ''

// 依据该版本 commands、子命令 --help 和脱敏回执，在此源码内实现三个固定映射。
// 只能调用传入的 run(固定参数数组)，禁止从请求、环境和文件接收命令或选项。
// 下列结构是本模板的内部约定，并非对 ncm-cli 原始输出的假设。
// account(run)  从当前登录状态独立取出公开账号 ID，只有“已登录”不足以判定。
// members(run, playlistId)  从完整单页响应提取
//   { ownerId, playlistId, offset, hasMore, trackCount, songIds }。
// add(run, playlistId, songId)  只添加一首歌，明确成功时返回 true。
// 缺字段、分页、权限不足或格式不明确应抛错，禁止以请求值补齐读回。
const protocol = null

const execute = promisify(execFile)
const publicId = (v) => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(v)
const songId = (v) => typeof v === 'string' && /^[a-fA-F0-9]{32}$/.test(v)
function check(ok) {
  if (!ok) throw Error('NCM_UNVERIFIED')
}

function query(intent) {
  let used = false
  return async (argv) => {
    check(!used)
    used = true
    check(
      Array.isArray(argv) &&
        argv.length > 0 &&
        argv.length <= 16 &&
        argv.every(
          (x) => typeof x === 'string' && /^[a-zA-Z0-9_.-]{1,96}$/.test(x) && x !== '--userInput',
        ),
    )
    check(
      isAbsolute(entry) &&
        entry.endsWith('/@music163/ncm-cli/dist/index.js') &&
        (await realpath(entry)) === entry &&
        /^[a-f0-9]{64}$/.test(sha256) &&
        isAbsolute(home) &&
        (await realpath(home)) === home,
    )
    const dir = await lstat(home)
    check(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o077))
    const file = await open(entry, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const s = await file.stat()
      check(
        s.isFile() &&
          !(s.mode & 0o022) &&
          s.size > 0 &&
          s.size <= 16 * 1024 * 1024 &&
          createHash('sha256')
            .update(await file.readFile())
            .digest('hex') === sha256,
      )
    } finally {
      await file.close()
    }
    const child = execute(process.execPath, [entry, ...argv, '--userInput', intent], {
      shell: false,
      timeout: 15000,
      maxBuffer: 512 * 1024,
      encoding: 'buffer',
      cwd: dirname(entry),
      env: { HOME: home, PATH: '/usr/bin:/bin', NO_COLOR: '1' },
    })
    child.child.stdin?.end()
    const { stdout, stderr } = await child
    check(!stderr.length)
    return new TextDecoder('utf-8', { fatal: true }).decode(stdout)
  }
}

async function snapshot(song) {
  check((await protocol.account(query('核对当前账号'))) === account)
  const page = await protocol.members(query('核对指定歌单的完整曲目列表'), playlist)
  const { ownerId, playlistId, offset, hasMore, trackCount, songIds } = page
  check(
    Object.keys(page).sort().join() === 'hasMore,offset,ownerId,playlistId,songIds,trackCount' &&
      ownerId === account &&
      playlistId === playlist &&
      offset === 0 &&
      hasMore === false &&
      Array.isArray(songIds) &&
      trackCount === songIds.length &&
      trackCount <= 200 &&
      songIds.every(songId),
  )
  const ids = new Set(songIds.map((s) => s.toLowerCase()))
  check(ids.size === trackCount && (!ids.has(song.toLowerCase()) || songIds.includes(song)))
  return { playlistId, songs: new Set(songIds) }
}

async function use({ action, args, requestId }, add) {
  if (!protocol) throw Error('NCM_UNBOUND')
  try {
    check(
      action === 'add_to_playlist' &&
        publicId(account) &&
        publicId(playlist) &&
        typeof requestId === 'string' &&
        /^[a-zA-Z0-9_-]{16,96}$/.test(requestId) &&
        Object.keys(args).sort().join(',') === 'playlist_id,song_id' &&
        args.playlist_id === playlist &&
        songId(args.song_id),
    )
    const song = args.song_id
    const { playlistId, songs } = await snapshot(song)
    const existing = [...songs].find((id) => id === song)
    if (!add)
      return existing
        ? { id: existing, fields: { playlist_id: playlistId, song_id: existing } }
        : null
    if (existing) return
    check(songs.size < 200)
    check((await protocol.add(query('将指定单曲加入本人指定的歌单'), playlistId, song)) === true)
    const after = await snapshot(song)
    check(
      after.songs.has(song) &&
        after.songs.size === songs.size + 1 &&
        [...songs].every((id) => after.songs.has(id)),
    )
  } catch {
    // 不回显上游输出，不重试、不触发登录。
    throw Error('NCM_UNVERIFIED')
  }
}

export const read = (input) => use(input, false)
export const write = (input) => use(input, true)
