import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const adapter = await readFile(new URL('../examples/app-kit/tmeet.mjs', import.meta.url), 'utf8')
const sha = (value) => createHash('sha256').update(value).digest('hex')
const args = {
  subject: '项目 "蓝图" --attachment=x',
  start_time: '2098-02-28T23:45:00Z',
  duration: '45',
}
const id = '6953553464429888300'
const row = {
  meeting_id: id,
  subject: args.subject,
  start_time: '2098-03-01T07:45:00+08:00',
  end_time: '2098-03-01T08:30:00+08:00',
  records: [{ subject: 'extra private field' }],
}
const success = (...rows) => ({ ok: true, code: 0, data: { meeting_info_list: rows } })
const option = { skip: process.platform === 'win32' }

// No installed CLI, home directory or network is needed. Load the reviewed
// bytes as a data URL, like the production runtime, with a private test double.
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-tmeet-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const binary = join(root, 'tmeet'),
    log = join(root, 'calls'),
    response = join(root, 'response')
  const backend = `#!${process.execPath}
import('node:fs').then(fs => {
  fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2))+'\\n')
  process.stdout.write(fs.readFileSync(${JSON.stringify(response)}))
})
`
  await writeFile(binary, backend, { mode: 0o700 })
  const source = adapter
    .replace("const executable = ''", 'const executable = ' + JSON.stringify(binary))
    .replace("const sha256 = ''", "const sha256 = '" + sha(backend) + "'")
  const load = (revision = '') =>
    import(
      'data:text/javascript;base64,' + Buffer.from(source + '\n' + revision).toString('base64')
    )
  const input = { root, action: 'schedule_meeting', args, requestId: 'request-00000001' }
  return {
    ...(await load()),
    load,
    input,
    binary,
    log,
    file: join(root, 'tmeet-' + sha(input.requestId) + '.id'),
    respond: (data) => writeFile(response, JSON.stringify(data)),
    calls: async () =>
      (await readFile(log, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  }
}

test(
  'tmeet schedules once, then verifies an independent get by string ID after restart',
  option,
  async (t) => {
    const f = await fixture(t)
    const { input } = f
    assert.equal(await f.read(input), null)
    await assert.rejects(stat(f.log), { code: 'ENOENT' })
    await f.respond(success({ meeting_id: id }))
    await f.write(input)
    assert.equal((await stat(f.file)).mode & 0o777, 0o600)
    assert.equal(await readFile(f.file, 'utf8'), id)
    const restarted = await f.load('// restart')
    await assert.rejects(restarted.write(input), { code: 'EEXIST' })
    await f.respond(success(row))
    assert.deepEqual(await restarted.read(input), { id, fields: args })
    assert.deepEqual(await f.calls(), [
      [
        'meeting',
        'create',
        '--subject=' + args.subject,
        '--start',
        args.start_time,
        '--end',
        '2098-03-01T00:30:00Z',
        '--format',
        'json',
      ],
      ['meeting', 'get', '--meeting-id', id, '--format', 'json'],
    ])
  },
)

test(
  'tmeet cannot run without configuration, after CLI drift, or with unsupported actions or fields',
  option,
  async (t) => {
    const f = await fixture(t)
    const { input } = f
    const blank = await import(
      'data:text/javascript;base64,' + Buffer.from(adapter).toString('base64')
    )
    await assert.rejects(blank.write(input), /TMEET_INVALID/)
    for (const change of [
      { action: 'start_meeting' },
      { requestId: '../request-00000001' },
      ...[
        { subject: ' ' },
        { subject: 'A\nB' },
        { duration: '01' },
        { duration: '1441' },
        { duration: 2 },
        { start_time: '2098-02-29T09:00:00Z' },
        { start_time: '2000-01-01T00:00:00Z' },
        { start_time: '2098-03-01T07:45:00+08:00' },
        { attachment: 'unexpected' },
      ].map((item) => ({ args: { ...args, ...item } })),
    ])
      await assert.rejects(f.write({ ...input, ...change }), /TMEET_INVALID/)
    await writeFile(f.binary, 'changed')
    await assert.rejects(f.write(input), /TMEET_INVALID/)
    await assert.rejects(stat(f.log), { code: 'ENOENT' })
    await symlink(f.binary, f.file)
    await assert.rejects(f.read(input))
  },
)

test(
  'tmeet refuses malformed, ambiguous and drifting responses and never reissues a create',
  option,
  async (t) => {
    const f = await fixture(t)
    await f.respond(success(row))
    await f.write(f.input)
    for (const data of [
      { ...success(row), ok: false },
      { ...success(row), code: 1 },
      success(),
      success(row, row),
      ...[
        { meeting_id: '1' },
        { meeting_id: 42 },
        { subject: 'changed' },
        { end_time: '2098-03-01T08:30:01+08:00' },
        { start_time: '2098-03-01T07:45:00' },
        { start_time: '2098-03-01T07:45:00Z' },
      ].map((item) => success({ ...row, ...item })),
    ]) {
      await f.respond(data)
      await assert.rejects(f.read(f.input), /^Error: TMEET_(?:INVALID|UNVERIFIED)$/)
    }
    const other = { ...f.input, requestId: 'request-00000002' }
    await f.respond(success({ meeting_id: 'untrusted id' }))
    await assert.rejects(f.write(other), /TMEET_UNVERIFIED/)
    await assert.rejects(f.read(other), /TMEET_INVALID/)
    await assert.rejects(f.write(other), { code: 'EEXIST' })
    assert.equal((await f.calls()).filter((call) => call[1] === 'create').length, 2)
  },
)
