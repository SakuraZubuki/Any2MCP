// A disposable local khal calendar. No account, sync, attendees or reminders.
// https://khal.readthedocs.io/en/latest/usage.html
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'

const run = promisify(execFile)
const executable = '/usr/bin/khal'

// Parse the persisted events independently of khal's SQLite cache and list command.
const inspectCalendar = `
import json, pathlib, sys
from datetime import datetime, timedelta
from icalendar import Calendar

def stamp(value):
    assert isinstance(value, datetime) and value.utcoffset() == timedelta(0)
    assert value.second == value.microsecond == 0
    return value.strftime('%Y-%m-%d %H:%M')

rows = []
for path in pathlib.Path(sys.argv[1]).glob('*.ics'):
    [event] = Calendar.from_ical(path.read_bytes()).walk('VEVENT')
    uid = str(event['UID'])
    assert path.stem == uid and uid
    rows.append(dict(uid=uid, title=str(event['SUMMARY']),
                     start=stamp(event.decoded('DTSTART')), end=stamp(event.decoded('DTEND'))))
print(json.dumps(sorted(rows, key=lambda row: row['start'])))
`

export async function withCalendar(action) {
  assert.equal(process.platform, 'linux')
  assert.notEqual(process.getuid(), 0)
  await access('/.dockerenv')
  assert.ok(Object.keys(networkInterfaces()).every((name) => name === 'lo'))
  const root = await mkdtemp('/tmp/any2mcp-calendar-')
  const options = {
    cwd: root,
    timeout: 5000,
    env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: root, TZ: 'UTC' },
  }
  try {
    const vdir = root + '/events'
    const config = root + '/khal.conf'
    await mkdir(vdir)
    await writeFile(
      config,
      `[calendars]
[[local]]
path = ${vdir}/
[sqlite]
path = ${root}/cache.db
[default]
default_calendar = local
[locale]
timeformat = %H:%M
dateformat = %Y-%m-%d
longdateformat = %Y-%m-%d
datetimeformat = %Y-%m-%d %H:%M
longdatetimeformat = %Y-%m-%d %H:%M
local_timezone = UTC
default_timezone = UTC
`,
      { flag: 'wx', mode: 0o600 },
    )
    const inputs = [
      { topic: 'Review budget', startAt: '2030-05-01T10:15:00Z', minutes: '45' },
      { topic: 'Draft release notes', startAt: '2030-05-07T14:40:00Z', minutes: '35' },
      { topic: 'Check schedule', startAt: '2030-05-20T09:05:00Z', minutes: '70' },
      { topic: '值班交接', startAt: '2030-05-20T23:35:00Z', minutes: '80' },
      { topic: 'Print labels', startAt: '2030-05-31T22:50:00Z', minutes: '55' },
    ]
    const flags = ['-c', config]
    const command = async (argv) => (await run(executable, argv, options)).stdout
    // Both dates are inclusive. khal prints an array for each day, even empty days.
    const read = [
      ...flags,
      'list',
      '--json',
      'uid',
      '--json',
      'title',
      '--json',
      'start',
      '--json',
      'end',
      '--once',
      '2030-05-01',
      '2030-05-31',
    ]
    const recipe = {
      app: 'khal',
      revision: (await command(['--version'])).trim(),
      executable,
      read: [...read],
      format: 'json-pages',
      pages: 31,
      idField: 'uid',
      timeWindow: {
        from: '2030-05-01T00:00:00Z',
        until: '2030-06-01T00:00:00Z',
        rejectOverlap: true,
      },
      action: {
        id: 'add_calendar_event',
        description: '在临时本地日历中按 UTC 开始时间和持续分钟数创建日程。',
        fields: { topic: 'text', startAt: 'utc', minutes: 'minutes' },
      },
      examples: [
        ['2030-05-01 10:15', '2030-05-01 11:00'],
        ['2030-05-07 14:40', '2030-05-07 15:15'],
        ['2030-05-20 09:05', '2030-05-20 10:15'],
      ].map(([start, end], i) => ({
        args: inputs[i],
        argv: [...flags, 'new', '--', start, end, 'UTC', inputs[i].topic],
      })),
      lookup: {
        name: 'find_calendar_event',
        description: '按标题、UTC 开始时间或持续分钟数查询临时日历中的日程。',
        fields: ['topic', 'startAt', 'minutes'],
      },
    }
    const utc = (stamp) => stamp.replace(' ', 'T') + ':00Z'
    async function list() {
      const pages = (await command(read))
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
      assert.equal(pages.length, 31)
      assert.ok(pages.every(Array.isArray))
      const { stdout } = await run('/usr/bin/python3', ['-I', '-c', inspectCalendar, vdir], options)
      const saved = JSON.parse(stdout)
      assert.deepEqual(pages.flat(), saved)
      assert.equal(new Set(saved.map(({ uid }) => uid)).size, saved.length)
      return saved.map(({ uid, title, start, end }) => {
        const minutes = (Date.parse(utc(end)) - Date.parse(utc(start))) / 60000
        assert.ok(Number.isInteger(minutes) && minutes > 0)
        return {
          recordId: uid,
          fields: { topic: title, startAt: utc(start), minutes: String(minutes) },
        }
      })
    }
    const baseline = await list()
    assert.deepEqual(baseline, [])
    return await action({ recipe, inputs, list, baseline })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
