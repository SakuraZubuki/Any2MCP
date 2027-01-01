#!/usr/local/bin/node
// Only the disposable, single-tag fixture. Timewarrior renumbers old intervals on insert.
import { lstatSync, statfsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual as same } from 'node:util'

const from = '20250401T000000Z',
  until = '20250501T000000Z'
const query = ['export', 'from', from, 'to', until, ':yes']
const labels = ['planning', 'writing', 'research', 'Review', 'Layout']

function requireValid(ok) {
  if (!ok) throw Error('Invalid interval or Timewarrior state')
}

function timew(argv) {
  return execFileSync('/usr/bin/timew', argv, {
    env: { HOME: process.cwd(), TZ: 'UTC', LANG: 'C.UTF-8', PATH: '/usr/bin:/bin' },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 512 * 1024,
    timeout: 3000,
  })
}

function instant(value) {
  const [, y, m, d, h, min, s] = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(value)
  const date = new Date(Date.UTC(+y, m - 1, +d, +h, +min, +s))
  requireValid(date.toISOString().replace(/[-:]|\.000/g, '') === value)
  return date.getTime()
}

function validate(start, end, tag) {
  const minutes = (instant(end) - instant(start)) / 60000
  requireValid(
    labels.includes(tag) &&
      start >= from &&
      end <= until &&
      Number.isInteger(minutes) &&
      minutes >= 1 &&
      minutes <= 1440,
  )
}

function read() {
  const raw = timew(query)
  const rows = JSON.parse(raw)
  requireValid(Array.isArray(rows) && rows.length <= 2048)
  requireValid(timew(['get', 'dom.tracked.count', ':yes']) === rows.length + '\n')
  // Reconstruct the exact export to reject field, ordinal, tag and wire-format changes.
  const lines = rows.map(({ start, end, tags }, i) => {
    validate(start, end, tags[0])
    requireValid(!i || rows[i - 1].end <= start)
    return JSON.stringify({ id: rows.length - i, start, end, tags: [tags[0]] })
  })
  const body = lines.length ? lines.join(',\n') + '\n' : ''
  requireValid(raw === '[\n' + body + ']\n')
  // The idField is excluded from app-kit's field inference.
  return rows.map(({ start, end, tags }) => ({ start, began: start, end, tag: tags[0] }))
}

function main(args) {
  requireValid(
    process.platform === 'linux' &&
      process.getuid() !== 0 &&
      statfsSync('/tmp').type === 0x01021994 &&
      process.env.HOME === process.cwd() &&
      process.cwd().startsWith('/tmp/') &&
      lstatSync('/.dockerenv').isFile(),
  )
  if (same(args, query)) return console.log(JSON.stringify(read()))
  const [, , start, , end, tag] = args
  requireValid(same(args, ['track', 'from', start, 'to', end, tag, ':yes']))
  validate(start, end, tag)
  const before = read()
  requireValid(before.length < 2048 && before.every((r) => r.end <= start || end <= r.start))
  timew(args)
  const after = read()
  requireValid(
    same(
      after.filter((r) => r.start !== start),
      before,
    ) &&
      same(
        after.find((r) => r.start === start),
        { start, began: start, end, tag },
      ),
  )
}

try {
  main(process.argv.slice(2))
} catch {
  console.error('Interval command or Timewarrior state rejected')
  process.exitCode = 1
}
