// 仅用于经本人逐次批准的普通预约。复制到私有工作区 adapter.mjs 后，
// 把下面两项设为本人审阅的官方 tmeet 原生程序的真实绝对路径和 SHA-256。
// 使用已由本人登录的本机账号。主题和时间会进入子进程参数，避免敏感内容。
// https://cloud.tencent.com/document/product/1095/133827
// https://github.com/TencentCloud/tencentmeeting-cli/tree/6b496aea7f5eeb446ff15e3162e8dc1226f2d266/cmd/meeting
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const executable = ''
const sha256 = ''
const hash = (value) => createHash('sha256').update(value).digest('hex')
const run = promisify(execFile)
const readonly = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z')
const meetingId = (id) => typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id)
function check(condition) {
  if (!condition) throw Error('TMEET_INVALID')
}

function timestamp(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(s),
  )
  const local = s.slice(0, 19) + 'Z'
  check(Number.isFinite(Date.parse(local)) && iso(Date.parse(local)) === local)
  const ms = Date.parse(s)
  check(Number.isFinite(ms) && iso(ms).length === 20)
  return ms
}

async function validate({ root, action, args, requestId }) {
  check(
    action === 'schedule_meeting' &&
      typeof requestId === 'string' &&
      /^[A-Za-z0-9_-]{16,96}$/.test(requestId),
  )
  check(args && Object.keys(args).sort().join(',') === 'duration,start_time,subject')
  const { subject, start_time, duration } = args
  check(
    typeof subject === 'string' &&
      subject.length <= 160 &&
      subject.trim() === subject &&
      /^[^\p{Cc}\p{Cf}\p{Cs}]+$/u.test(subject),
  )
  check(typeof duration === 'string' && /^[1-9]\d{0,3}$/.test(duration) && Number(duration) <= 1440)
  const start = timestamp(start_time)
  const end = iso(start + Number(duration) * 60000)
  check(start_time === iso(start) && end.length === 20)
  check(typeof process.getuid === 'function' && isAbsolute(root))
  const dir = await lstat(root)
  check(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o077))
  return { file: join(root, 'tmeet-' + hash(requestId) + '.id'), subject, start_time, start, end }
}

// 适配器随工作区封存。MCP 输入、环境变量和 PATH 都不能另选程序。
async function verifyBinary() {
  check(
    isAbsolute(executable) &&
      basename(executable) === 'tmeet' &&
      /^[0-9a-f]{64}$/.test(sha256) &&
      (await realpath(executable)) === executable,
  )
  const binary = await open(executable, readonly)
  try {
    const s = await binary.stat()
    check(
      s.isFile() &&
        !(s.mode & 0o022) &&
        !!(s.mode & 0o111) &&
        s.size > 0 &&
        s.size <= 128 * 1024 * 1024 &&
        hash(await binary.readFile()) === sha256,
    )
  } finally {
    await binary.close()
  }
}

async function meeting(args) {
  try {
    const { stdout } = await run(executable, ['meeting', ...args, '--format', 'json'], {
      shell: false,
      timeout: 30000,
      maxBuffer: 256 * 1024,
      encoding: 'buffer',
      env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', TZ: 'UTC' },
    })
    const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(stdout))
    const rows = envelope.data?.meeting_info_list
    check(envelope.ok === true && envelope.code === 0 && Array.isArray(rows) && rows.length === 1)
    const row = rows[0]
    check(meetingId(row.meeting_id))
    return row
  } catch {
    // 上游报错和响应可能含账号、会议链接、录制或纪要。禁止回显。
    throw Error('TMEET_UNVERIFIED')
  }
}

export async function read(input) {
  const { file, subject, start, end } = await validate(input)
  let saved
  try {
    saved = await open(file, readonly)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  let id
  try {
    const s = await saved.stat()
    check(
      s.isFile() &&
        s.nlink === 1 &&
        s.uid === process.getuid() &&
        !(s.mode & 0o077) &&
        s.size > 0 &&
        s.size <= 20,
    )
    id = await saved.readFile('utf8')
    check(meetingId(id))
  } finally {
    await saved.close()
  }
  await verifyBinary()
  const row = await meeting(['get', '--meeting-id', id])
  const from = timestamp(row.start_time),
    until = timestamp(row.end_time)
  check(row.meeting_id === id && row.subject === subject && from === start && iso(until) === end)
  return {
    id,
    fields: {
      subject: row.subject,
      start_time: iso(from),
      duration: String((until - from) / 60000),
    },
  }
}

export async function write(input) {
  const { file, subject, start_time, start, end } = await validate(input)
  await verifyBinary()
  check(start > Date.now())
  // 独占占位。异常或中断留下空文件时须人工核对，绝不自动重建。
  const saved = await open(file, 'wx', 0o600)
  try {
    const row = await meeting([
      'create',
      '--subject=' + subject,
      '--start',
      start_time,
      '--end',
      end,
    ])
    await saved.writeFile(row.meeting_id)
    await saved.sync()
  } finally {
    await saved.close()
  }
}
