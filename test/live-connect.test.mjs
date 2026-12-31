import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

test('connect previews exactly the declared site and only publishes links with a second grant', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-connect-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(
    join(dir, 'index.html'),
    '<link rel="stylesheet" href="shared.css"><a href="info.html">Info</a>',
  )
  await writeFile(
    join(dir, 'info.html'),
    '<link rel="stylesheet" href="shared.css"><a href="index.html">Home</a>',
  )
  await writeFile(join(dir, 'shared.css'), 'body {color: black}')
  const run = (input, ...extra) =>
    spawnSync(
      process.execPath,
      [
        resolve('examples/live/connect.mjs'),
        'index.html',
        '--headless',
        '--page',
        'info.html',
        '--asset',
        'shared.css',
        ...extra,
      ],
      { cwd: dir, input, encoding: 'utf8', timeout: 90000 },
    )
  assert.notEqual(run('\n', '--unexpected').status, 0)
  const cancel = run('\n')
  assert.equal(cancel.status, 0, cancel.stderr)
  assert.match(cancel.stdout, /info\.html/)
  assert.match(cancel.stdout, /shared\.css/)
  assert.ok(!(await readdir(dir)).includes('.any2mcp'))
  const generated = run('OPEN\nTEST\n\n')
  assert.equal(generated.status, 0, generated.stderr)
  const home = join(dir, '.any2mcp')
  const [folder] = await readdir(home)
  const load = async (mode) =>
    JSON.parse(await readFile(join(home, folder, mode, 'report.json'), 'utf8'))
  const preview = await load('view'),
    tools = await load('service')
  assert.deepEqual(preview.actions, ['web_read'])
  assert.deepEqual(tools.actions, ['web_read', 'web_open_info', 'web_open_home'])
  assert.equal(preview.identity.resourceDigest, tools.identity.resourceDigest)
  assert.match(generated.stdout, /mcp\.json/)
  const keep = run('OPEN\nSTORE\n\n')
  assert.equal(keep.status, 0, keep.stderr)
  assert.match(keep.stdout, /read-only\.mcp\.json/)
  const newFolder = (await readdir(home)).find((f) => f !== folder)
  const state = JSON.parse(await readFile(join(home, newFolder, 'service', 'data.json'), 'utf8'))
  assert.equal(state.revision, 0)
  assert.equal(state.data, null)
})

test(
  'connect restricts native trials to the reviewed interface and refuses implicit edits',
  { skip: process.env.ANY2MCP_NATIVE_CODE_TEST !== '1' },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-connect-native-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const editor = '/Applications/Visual Studio Code.app'
    const cli = resolve('examples/live/connect.mjs')
    const run = (app, input, ...flags) =>
      spawnSync(process.execPath, [cli, app, ...flags], {
        cwd: dir,
        input,
        encoding: 'utf8',
        timeout: 45000,
      })
    const home = join(dir, '.any2mcp')
    const cancelled = run(editor, '\n')
    assert.equal(cancelled.status, 0, cancelled.stderr)
    assert.match(cancelled.stdout, /lsp_json_format/)
    assert.doesNotMatch(cancelled.stdout, /输入 OPEN/)
    for (const value of ['TEST 100', 'TEST -1', 'OPEN', 'EXPORT'])
      assert.notEqual(run(editor, value + '\n').status, 0)
    assert.match(run(editor, 'WINDOW\n\n').stdout, /输入 OPEN/)
    assert.match(run(editor, '\n', '--window').stdout, /输入 OPEN/)
    assert.deepEqual(await readdir(dir), [])
    const generated = run(editor, 'TEST 1\n\n')
    assert.equal(generated.status, 0, generated.stderr)
    const [folder] = await readdir(home)
    const read = async (folder) =>
      JSON.parse(await readFile(join(home, folder, 'service/report.json'), 'utf8'))
    const report = await read(folder)
    assert.deepEqual(report.actions, ['native_read', 'lsp_json_format'])
    assert.equal(report.edit, false)
    const app = process.env.ANY2MCP_NATIVE_OFFICE_APP
    if (!app) return
    assert.notEqual(run(app, 'TEST\n').status, 0)
    const fresh = run(app, 'EXPORT 4\n\n')
    assert.equal(fresh.status, 0, fresh.stderr)
    const other = await read((await readdir(home)).find((n) => n !== folder))
    assert.deepEqual(other.actions, ['native_read', 'export_ods'])
    assert.equal(other.edit, true)
  },
)
