import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

// Isolate the interactive wrapper. No application, model or GUI is needed.
const approval = 'a'.repeat(64)
const edit = ['--confirm-edit', '--approve-visible', approval]
async function desktopPreview(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-connect-window-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const installed = join(dir, 'node_modules/any2mcp/dist')
  await mkdir(installed, { recursive: true })
  await symlink(resolve('node_modules/commander'), join(dir, 'node_modules/commander'), 'junction')
  await copyFile(resolve('examples/live/connect.mjs'), join(dir, 'connect.mjs'))
  await writeFile(
    join(dir, 'local.mjs'),
    `import { appendFileSync } from 'node:fs'
    appendFileSync('calls', JSON.stringify(process.argv.slice(2)) + '\\n')`,
  )
  await mkdir(join(dir, 'Board.app'))
  await writeFile(join(dir, 'index.html'), '<title>Test</title>')
  await writeFile(
    join(installed, 'cli.js'),
    `const fs = require('node:fs')
    const args = process.argv.slice(2)
    fs.appendFileSync('calls', JSON.stringify(args) + '\\n')
    if (args[0] !== 'live-desktop') process.exit(1)
    const candidates = ['North', 'South'].map(group => ({
      name: 'desktop_press_' + group.toLowerCase(),
      title: group + ' › Reset', control: { label: 'Reset', groups: [group], kind: 'press' }
    }))
    if (args.includes('--menu=Review')) candidates.push({
      name: 'desktop_menu_reset', title: 'Review › North › Reset',
      control: { label: 'Reset', groups: ['Review', 'North'], kind: 'menu' }
    })
    const menus = args.some(a => a === '--menus' || a.startsWith('--menu=')) ? ['Review','窗口 工具'] : undefined
    const image = 'sha256:' + 'b'.repeat(64)
    console.log(JSON.stringify({pin:'${approval}', edit:args.includes('--confirm-edit'),
      actions:['desktop_read'],identity:{approval:'${approval}',candidates,menus,image}}))`,
  )
  return async (input, flags, target = 'Board.app') => {
    const file = join(dir, 'calls')
    await writeFile(file, '')
    const result = spawnSync(process.execPath, ['connect.mjs', target, '--installed', ...flags], {
      cwd: dir,
      env: { HOME: dir, PATH: dir },
      input,
      encoding: 'utf8',
      timeout: 10000,
    })
    const calls = (await readFile(file, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    const agent = calls.at(-1)?.[0] === '--agent' ? calls.pop() : []
    for (const args of calls) {
      assert.equal(args[0], 'live-desktop')
      if (target.startsWith('/usr/bin/')) assert.equal(args[1], target)
      assert.deepEqual(args.slice(2, 4), ['--confirm-open', '--out'])
    }
    return { ...result, agent, grants: calls.map((args) => args.slice(5)) }
  }
}

test('connect desktop passes only the explicit Linux image grant through preview, trials and agent', async (t) => {
  const run = await desktopPreview(t)
  const id = 'sha256:' + 'f03c'.repeat(16)
  const flags = ['--linux-image', id]
  const target = '/usr/bin/7Board+demo_v1.2-test'
  const cancel = await run('\n', flags, target)
  assert.equal(cancel.status, 0, cancel.stderr)
  assert.deepEqual(cancel.grants, [])
  const notice = cancel.stdout.split('输入 OPEN')[0]
  assert.ok(notice.includes(id) && notice.includes(target))
  assert.match(notice, /断网.*不挂载宿主.*不拉取镜像/)

  const declined = await run('OPEN\n1\n\n', flags, target)
  assert.equal(declined.status, 0, declined.stderr)
  assert.deepEqual(declined.grants, [flags])
  assert.match(declined.stdout, /输入 TRIAL/)
  const result = await run('OPEN\n2\nTRIAL\n执行操作\n', flags, target)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.grants, [
    flags,
    [...flags, ...edit, '--allow-tool', 'desktop_press_south', '--confirm-trials'],
  ])
  assert.ok(result.agent.includes('--confirm-edit'))
  const i = result.agent.indexOf('--linux-image')
  assert.deepEqual(result.agent.slice(i, i + 2), flags)
  const local = await run('OPEN\n\n读取\n', ['--window'])
  assert.equal(local.status, 0, local.stderr)
  assert.ok(local.agent.includes('--agent') && !local.agent.includes('--linux-image'))
})

test('connect desktop rejects ambiguous image IDs, host paths and non-Linux options before OPEN', async (t) => {
  const run = await desktopPreview(t)
  const id = 'sha256:' + 'e'.repeat(64)
  const target = '/usr/bin/Board'
  const reject = async (app, image, ...extra) => {
    const rejected = await run('OPEN\n', ['--linux-image=' + image, ...extra], app)
    assert.notEqual(rejected.status, 0)
    assert.deepEqual(rejected.grants, [])
    assert.doesNotMatch(rejected.stdout, /输入 OPEN/)
    assert.doesNotMatch(rejected.stderr, /ENOENT/)
  }
  for (const bad of [
    '',
    'board:latest',
    id.slice(7),
    id.slice(0, -1),
    id + '0',
    'sha256:' + 'E'.repeat(64),
  ])
    await reject(target, bad)
  for (const bad of [
    'Board.app',
    'index.html',
    target + '.app',
    target + '.html',
    '/bin/Board',
    'usr/bin/Board',
    '/usr/bin/x/../Board',
    '/usr/bin/.board',
    '/usr/bin/' + 'a'.repeat(121),
    target + ' --arg',
  ])
    await reject(bad, id)
  for (const opts of [
    ['--menus'],
    ['--menu', 'View'],
    ['--headless'],
    ['--asset', 'a.js'],
    ['--page', 'a.html'],
  ])
    await reject(target, id, ...opts)
})

// The mock only records arguments. No real desktop program is executed.
test(
  'connect desktop on Linux previews first and trials the exact controls in user order',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const run = await desktopPreview(t)
    const app = '/usr/bin/true'
    const preview = await run('OPEN\n\n\n', [], app)
    assert.equal(preview.status, 0, preview.stderr)
    assert.deepEqual(preview.grants, [[]])
    assert.match(preview.stdout, /Xvfb.*D-Bus.*宿主桌面/)
    assert.match(preview.stdout, /可信程序.*临时目录.*安全沙箱/)
    assert.doesNotMatch(preview.stdout, /输入 TRIAL/)
    for (const answer of ['', 'TEST']) {
      const denied = await run('OPEN\n1\n' + answer + '\n', [], app)
      assert.equal(denied.status, 0, denied.stderr)
      assert.deepEqual(denied.grants, [[]])
      assert.match(denied.stdout, /输入 TRIAL/)
    }
    const accepted = await run('OPEN\n2 1 2\nTRIAL\n\n', ['--window'], app)
    assert.equal(accepted.status, 0, accepted.stderr)
    assert.match(accepted.stdout, /编号顺序.*后续控件/)
    assert.match(accepted.stdout, /真实执行两轮/)
    assert.match(accepted.stdout, /所选动作.*South › Reset.*North › Reset/)
    assert.deepEqual(accepted.grants, [
      [],
      [
        ...edit,
        '--allow-tool',
        'desktop_press_south',
        '--allow-tool',
        'desktop_press_north',
        '--confirm-trials',
      ],
    ])
  },
)

test(
  'connect desktop on Linux rejects command strings, scripts, ambiguous paths and foreign options',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const run = await desktopPreview(t)
    const app = '/usr/bin/true'
    const rejected = async (path, ...flags) => {
      const result = await run('OPEN\n', flags, path)
      assert.notEqual(result.status, 0)
      assert.deepEqual(result.grants, [])
      assert.doesNotMatch(result.stdout, /输入 OPEN/)
      return result.stderr
    }
    for (const path of [
      '../../usr/bin/true',
      '/bin/true',
      '/usr/bin/../bin/true',
      app + ' --help',
      app + ' && echo ok',
    ])
      await rejected(path)
    const script = '/usr/bin/ldd'
    if ((await readFile(script, 'utf8').catch(() => '')).startsWith('#!'))
      assert.match(await rejected(script), /ELF.*脚本/)
    await rejected(app, '--menus')
    await rejected(app, '--menu', 'Review')
    await rejected(app, '--page', 'info.html')
    await rejected(app, '--asset', 'app.js')
    await rejected(app, '--headless')
  },
)

test('connect desktop lists menu roots only on request and limits ordinary controls by tool', async (t) => {
  const run = await desktopPreview(t)
  const html = await run('OPEN\n', ['--menus'], 'index.html')
  assert.notEqual(html.status, 0)
  assert.deepEqual(html.grants, [])
  assert.deepEqual((await run('\n', ['--menu', 'Review'])).grants, [])
  const roots = await run('OPEN\n\n\n', ['--menus'])
  assert.equal(roots.status, 0, roots.stderr)
  assert.deepEqual(roots.grants, [['--menus']])
  assert.match(roots.stdout, /Review.*窗口 工具/)
  assert.doesNotMatch(roots.stdout, /Review › North|TRIAL/)

  for (const [flags, scope] of [
    [['--window'], []],
    [['--menu', 'Review'], ['--menu=Review']],
  ]) {
    const selected = await run('OPEN\n2\n\n', flags)
    assert.equal(selected.status, 0, selected.stderr)
    assert.match(selected.stdout, /South › Reset/)
    assert.doesNotMatch(selected.stdout, /TRIAL/)
    assert.deepEqual(selected.grants, [
      scope,
      [...scope, ...edit, '--allow-tool', 'desktop_press_south'],
    ])
  }
})

test('connect desktop requires explicit trials only for selected menu items', async (t) => {
  const run = await desktopPreview(t)
  const flags = ['--menu', 'Review', '--menu', '窗口 工具']
  const scope = ['--menu=Review', '--menu=窗口 工具']
  const invalid = await run('OPEN\n4\n', flags)
  assert.notEqual(invalid.status, 0)
  assert.deepEqual(invalid.grants, [scope])
  for (const confirmation of ['', 'TEST']) {
    const declined = await run('OPEN\n3\n' + confirmation + '\n', flags)
    assert.equal(declined.status, 0, declined.stderr)
    assert.deepEqual(declined.grants, [scope])
    assert.match(declined.stdout, /Review › North › Reset/)
    assert.match(declined.stdout, /真实执行.*重新启动应用两次/)
    assert.match(declined.stdout, /TRIAL/)
  }
  const accepted = await run('OPEN\n1，3 3\nTRIAL\n\n', flags)
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.deepEqual(accepted.grants, [
    scope,
    [
      ...scope,
      ...edit,
      '--allow-tool',
      'desktop_press_north',
      '--allow-tool',
      'desktop_menu_reset',
      '--confirm-trials',
    ],
  ])
})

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
