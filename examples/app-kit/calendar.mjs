// Disposable local calendars. No account, sync, attendees or reminders.
// https://khal.readthedocs.io/en/latest/usage.html
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'

const run = promisify(execFile)
const executable = '/usr/bin/khal'

// Parse the persisted files independently of the programs' own caches.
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
    [event] = Calendar.from_ical(path.read_bytes()).walk(sys.argv[2])
    uid = str(event['UID'])
    assert path.stem == uid and uid
    row = dict(uid=uid, title=str(event['SUMMARY']))
    if event.name == 'VTODO':
        row.update(due=stamp(event.decoded('DUE')))
    else:
        row.update(start=stamp(event.decoded('DTSTART')), end=stamp(event.decoded('DTEND')))
    rows.append(row)
print(json.dumps(sorted(rows, key=lambda row: row.get('start') or row['due'])))
`

const utc = (stamp) => stamp.replace(' ', 'T') + ':00Z'
async function persisted(vdir, type, options) {
  const args = ['-I', '-c', inspectCalendar, vdir, type]
  const { stdout } = await run('/usr/bin/python3', args, options)
  const saved = JSON.parse(stdout)
  assert.equal(new Set(saved.map(({ uid }) => uid)).size, saved.length)
  return saved
}

async function desk(root, options) {
  const executable = '/usr/bin/todoman'
  const pinFile = root + '/conf.py'
  const vdir = root + '/lists/Desk'
  await mkdir(vdir, { recursive: true })
  await writeFile(
    pinFile,
    `path = '${root}/lists/*'
default_list = 'Desk'
date_format = '%Y-%m-%d'
time_format = '%H:%M'
default_due = 0
cache_path = '${root}/todoman.db'
`,
    { flag: 'wx', mode: 0o600 },
  )
  const inputs = [
    { title: 'Review meeting notes', due: '2032-03-01T09:15:00Z' },
    { title: 'Check supply inventory', due: '2032-03-04T14:30:00Z' },
    { title: 'Prepare weekly report', due: '2032-03-07T17:45:00Z' },
    { title: '回访供应商', due: '2032-03-11T10:25:00Z' },
    { title: '校对目录', due: '2032-03-29T23:40:00Z' },
  ]
  const flags = ['-c', pinFile]
  const write = ({ due, title }) => [
    ...flags,
    'new',
    '--list',
    'Desk',
    '--due',
    due.slice(0, 16).replace('T', ' '),
    '--',
    title,
  ]
  const recipe = {
    app: 'Todoman',
    revision: (await run(executable, ['--version'], options)).stdout.trim(),
    executable,
    read: [...flags, '--porcelain', 'list', '--status', 'ANY', 'Desk'],
    format: 'json',
    idField: 'id',
    timeWindow: { from: '2032-03-01T00:00:00Z', until: '2032-04-01T00:00:00Z' },
    action: {
      id: 'add_desk_task',
      description:
        'Create a Desk task due in March 2032. Set due to a UTC timestamp with zero seconds.',
      fields: { title: 'text', due: 'utc' },
    },
    examples: inputs.slice(0, 3).map((args) => ({ args, argv: write(args) })),
    lookup: {
      name: 'find_desk_tasks',
      description: 'Find tasks in Desk by title or UTC deadline, including completed tasks.',
      fields: ['title', 'due'],
    },
  }
  let prior = []
  async function list() {
    const saved = await persisted(vdir, 'VTODO', options)
    const raw = JSON.parse((await run(executable, recipe.read, options)).stdout)
    const rows = raw.sort((a, b) => a.due - b.due)
    assert.equal(rows.length, saved.length)
    const records = saved.map(({ uid, title, due }, i) => {
      assert.equal(rows[i].summary, title)
      assert.equal(rows[i].due, Date.parse(utc(due)) / 1000)
      return { uid, recordId: rows[i].id, fields: { title, due: utc(due) } }
    })
    // Inputs are appended in deadline order. Neither ID may change on replays.
    assert.deepEqual(records.slice(0, prior.length), prior)
    prior = records
    return records
  }
  assert.deepEqual(await list(), [])
  return { recipe, inputs, list, pinFile, write }
}

export async function withCalendar(action, mode = 'calendar') {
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
    if (mode === 'todoman') return await action(await desk(root, options))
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
    async function list() {
      const pages = (await command(read))
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
      assert.equal(pages.length, 31)
      assert.ok(pages.every(Array.isArray))
      const saved = await persisted(vdir, 'VEVENT', options)
      assert.deepEqual(pages.flat(), saved)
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
    const stamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
    const write = ({ startAt, minutes, topic }) => [
      ...flags,
      'new',
      '--',
      stamp(startAt),
      stamp(Date.parse(startAt) + Number(minutes) * 60000),
      'UTC',
      topic,
    ]
    return await action({ recipe, inputs, list, baseline, pinFile: config, write })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
