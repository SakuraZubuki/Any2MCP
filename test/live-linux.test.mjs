import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'

test('Linux bridge checks window containment, selection offsets and hidden menu items offline', async (t) => {
  const script = fileURLToPath(new URL('./linux-session.py', import.meta.url))
  try {
    await promisify(execFile)('python3', ['-I', '-B', script], { timeout: 15000 })
  } catch (error) {
    if (error.code === 'ENOENT') return t.skip('python3 unavailable')
    throw error
  }
})

// Run inside the Linux test image, or target the same image by full ID on the host.
const linuxImage = process.env.ANY2MCP_ATSPI_IMAGE
const linux = {
  skip:
    process.env.ANY2MCP_ATSPI_TEST !== '1' ||
    (process.platform !== 'linux' && linuxImage === undefined),
  timeout: 240000,
}
const previewGrant = { confirmOpen: true, linuxImage }
const grant = { ...previewGrant, confirmEdit: true }
const read = (client) => call(client, 'desktop_read', {})

function candidate(candidates, kind, label) {
  const matches = candidates.filter(
    ({ control }) => control.kind === kind && (label === undefined || control.label === label),
  )
  assert.equal(matches.length, 1, label ?? kind)
  return matches[0].name
}

async function generate(t, app, choose) {
  if (linuxImage !== undefined) assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-atspi-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const previewDir = join(root, 'preview')
  const preview = await createLive('desktop', app, { ...previewGrant, out: previewDir })
  assert.deepEqual(preview.actions, ['desktop_read'])
  assert.deepEqual(preview.identity.trials, [])
  assert.equal(preview.identity.backend, 'atspi')
  assert.equal(preview.identity.image, linuxImage)
  assert.match(preview.identity.launcher, /^\/usr\/share\/applications\/[^/]+\.desktop$/)
  assert.match(preview.identity.executableDigest, /^[a-f0-9]{64}$/)
  assert.match(preview.identity.launcherDigest, /^[a-f0-9]{64}$/)
  const { candidates, approval } = preview.identity
  assert.match(approval, /^[a-f0-9]{64}$/)
  const allowTool = choose(candidates)
  await withLive(previewDir, preview.pin, previewGrant, async (client) => {
    const before = await read(client)
    assert.ok(before.controls.every((c) => !c.tool))
    const first = candidates.find((c) => c.name === allowTool[0])
    const args = first.control.kind === 'multiline' ? { value: 'denied' } : {}
    await assert.rejects(call(client, allowTool[0], args), /not found/)
    assert.deepEqual(await read(client), before)
  })

  const out = join(root, 'service')
  const options = { ...grant, approveVisible: approval, allowTool, confirmTrials: true, out }
  for (const incomplete of [{ confirmTrials: false }, { allowTool: [] }]) {
    await assert.rejects(
      createLive('desktop', app, { ...options, ...incomplete }),
      /DESKTOP_TRIAL_SCOPE/,
    )
  }
  const tampered = (approval[0] === '0' ? '1' : '0') + approval.slice(1)
  await assert.rejects(
    createLive('desktop', app, { ...options, approveVisible: tampered }),
    /DESKTOP_APPROVAL/,
  )
  const report = await createLive('desktop', app, options)
  assert.equal(report.identity.approval, approval)
  const { trials } = report.identity
  assert.deepEqual(
    trials.map((trial) => trial.name),
    allowTool,
  )
  let previous = preview.identity.initial
  for (const trial of trials) {
    assert.equal(trial.before, previous, trial.name)
    assert.equal(trial.changed, true, trial.name)
    assert.notEqual(trial.before, trial.after, trial.name)
    previous = trial.after
  }
  assert.deepEqual(report.actions, ['desktop_read', ...allowTool])
  if (linuxImage) {
    await assert.rejects(
      withLive(out, report.pin, { ...grant, linuxImage: undefined }, assert.fail),
      /DESKTOP_IMAGE_GRANT/,
    )
  }
  await assert.rejects(withLive(out, report.pin, previewGrant, assert.fail), /LIVE_CONFIRM_EDIT/)
  const connect = (run) =>
    withLive(out, report.pin, grant, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((tool) => tool.name).sort(), report.actions.slice().sort())
      await run(client)
    })
  return { connect, allowTool, candidates, out, pin: report.pin }
}

for (const app of ['/usr/bin/mousepad', '/usr/bin/pluma']) {
  test('AT-SPI2 edits a fresh multiline document through MCP in ' + app, linux, async (t) => {
    const { connect, allowTool } = await generate(t, app, (candidates) => [
      candidate(candidates, 'multiline', 'Document'),
    ])
    const [name] = allowTool
    function content(state) {
      const editable = state.controls.filter((c) => c.tool)
      assert.equal(editable.length, 1)
      assert.equal(editable[0].tool, name)
      return editable[0].value
    }
    await connect(async (client) => {
      const initial = await read(client)
      assert.equal(content(initial), '')
      for (const args of [
        { value: 'one', path: [0] },
        { value: false },
        { value: 'a\u0000b' },
        { value: 'a'.repeat(513) },
      ]) {
        assert.equal((await client.callTool({ name, arguments: args })).isError, true)
      }
      assert.deepEqual(await read(client), initial)
      for (const value of ['预算\nCafé\t12 €', '第二版 ✨\nRésumé 🐧']) {
        const result = await call(client, name, { value })
        assert.equal(result.applied, true)
        assert.equal(content(result), value)
        assert.equal(content(await read(client)), value)
        assert.equal((await call(client, name, { value })).applied, false)
      }
    })
    await connect(async (client) => assert.equal(content(await read(client)), ''))
  })
}

test('AT-SPI2 calculator actions evaluate unseen inputs through MCP', linux, async (t) => {
  const keys = ['7', 'add', '8', 'result']
  const { connect, allowTool, candidates } = await generate(t, '/usr/bin/mate-calc', (controls) =>
    keys.map((key) => candidate(controls, 'press', key)),
  )
  const names = new Map(Array.from('7+8=', (key, index) => [key, allowTool[index]]))
  const unapproved = candidate(candidates, 'press', '4')
  for (const [sequence, expected] of [
    ['87+78=', '165'],
    ['77+8=', '85'],
  ]) {
    await connect(async (client) => {
      const initial = await read(client)
      assert.equal(initial.text, '')
      await assert.rejects(call(client, unapproved, {}), /not found/)
      assert.deepEqual(await read(client), initial)
      for (const [index, key] of Array.from(sequence).entries()) {
        const after = await call(client, names.get(key), {})
        assert.equal(after.applied, true, key)
        assert.equal(after.text, key === '=' ? expected : sequence.slice(0, index + 1))
      }
      assert.equal((await read(client)).text, expected)
    })
  }
})

test('Linux desktop inspection rejects shell syntax, unpinned images and unscoped edits before launching', async () => {
  const { inspectLinux, linuxDriver } = await import('../dist/live/linux.js')
  const { getDesktopSource } = await import('../dist/live/desktop-host.js')
  const image = 'sha256:' + 'f'.repeat(64)
  for (const target of [
    'true',
    '/usr/bin/true x',
    '/bin/ls',
    '/usr/bin/sub/x',
    '/usr/bin/../bin/sh',
    '/usr/bin/echo;true',
    '/usr/bin/$(whoami)',
  ])
    await assert.rejects(inspectLinux(target, image), /DESKTOP_EXECUTABLE/)
  for (const id of ['', 'app:latest', image.slice(0, -1), '--privileged', image.toUpperCase()])
    await assert.rejects(inspectLinux('/usr/bin/editor', id), /DESKTOP_IMAGE/)
  for (const scope of [
    { menus: true, menu: ['Edit'] },
    { menu: ['Test', 'Test'] },
    { menu: ['Edit'], confirmEdit: true, approveVisible: 'a'.repeat(64), confirmTrials: true },
    { confirmEdit: true, allowControl: ['Document'] },
    { confirmEdit: true, approveVisible: 'a'.repeat(64) },
    { confirmEdit: true, approveVisible: 'a'.repeat(64), allowTool: ['desktop_set_document'] },
  ]) {
    await assert.rejects(
      getDesktopSource('/usr/bin/editor', { linuxImage: image, ...scope }),
      /DESKTOP_(SCOPE|TRIAL_SCOPE)/,
    )
  }
  const launch = linuxDriver('test', '/usr/bin/editor', '/unused', image)
  assert.equal(launch.command, 'docker')
  for (const flag of [
    '--pull=never',
    '--network=none',
    '--user=1000:1000',
    '--cap-drop=ALL',
    '--read-only',
    '--security-opt=no-new-privileges',
  ])
    assert.ok(launch.args.includes(flag), flag)
  assert.ok(
    !launch.args.some((x) => /^(--mount|--volume|-v$|--device|--privileged|--env-file)/.test(x)),
  )
  const select = (id, menus) => linuxDriver('test', '/usr/bin/editor', '/unused', id, menus, true)
  assert.throws(() => select(undefined), /SELECTION_SCOPE/)
  assert.throws(() => select(image, ['Edit']), /SELECTION_SCOPE/)
  assert.equal(select(image).args.at(-1), '--selection-text')
  assert.deepEqual(select(image).args.slice(0, -1), launch.args)
  const blank = (id, mode, menus, selectionText) =>
    linuxDriver('test', '/usr/bin/editor', '/unused', id, menus, selectionText, mode)
  for (const mode of ['file', 'new']) {
    assert.deepEqual(blank(image, mode).args, [...launch.args, '--blank-document=' + mode])
    assert.throws(() => blank(undefined, mode), /BLANK_SCOPE/)
    assert.throws(() => blank(image, mode, ['Edit']), /BLANK_SCOPE/)
    assert.throws(() => blank(image, mode, undefined, true), /BLANK_SCOPE/)
  }
  for (const mode of ['other', 'block-file', 'python-file'])
    assert.throws(() => blank(image, mode), /BLANK_SCOPE/)
  const registered = (launch, id = image, mode = 'file') =>
    linuxDriver('test', '/usr/bin/editor', '/unused', id, undefined, false, mode, undefined, launch)
  const python = { python: '/usr/bin/python3.13', digest: 'a'.repeat(64) }
  assert.equal(registered('-b').args.at(-1), '--blank-document=block-file')
  assert.equal(registered(python).args.at(-1), '--blank-document=python-file')
  for (const invalid of [
    '-x',
    '-b %U',
    { ...python, python: '/usr/local/bin/python3' },
    { ...python, digest: '' },
  ])
    assert.throws(() => registered(invalid), /BLANK_SCOPE/)
  assert.throws(() => registered(python, image, 'new'), /BLANK_SCOPE/)
  assert.throws(() => registered('-b', ''), /BLANK_SCOPE/)
  const dialog = (id, pair, menus, selection, mode) =>
    linuxDriver('test', '/usr/bin/editor', '/unused', id, menus, selection, mode, pair)
  const pair = ['Tools', 'Parse...']
  assert.deepEqual(dialog(image, pair).args, [
    ...launch.args,
    '--open-dialog=' + JSON.stringify(pair),
  ])
  assert.throws(() => dialog(undefined, pair), /DIALOG_SCOPE/)
  assert.throws(() => dialog(image, pair, ['Tools']), /DIALOG_SCOPE/)
  assert.throws(() => dialog(image, pair, undefined, true), /DIALOG_SCOPE/)
  assert.throws(() => dialog(image, pair, undefined, undefined, 'file'), /DIALOG_SCOPE/)
  assert.throws(() => dialog(image, ['Tools', 'Parse']), /DIALOG_SCOPE/)
  const local = linuxDriver('test', '/usr/bin/editor', '/unused')
  assert.equal(local.command, '/usr/bin/xvfb-run')
  assert.equal(local.args.at(-1), '/unused')
  assert.equal(linuxDriver('test', '/usr/bin/editor', '/unused', undefined, []).args.at(-1), '[]')
  assert.equal(
    linuxDriver('test', '/usr/bin/editor', '/unused', image, ['Édit', 'Tools']).args.at(-1),
    '["Édit","Tools"]',
  )
  for (const variable of [
    'DISPLAY',
    'DBUS_SESSION_BUS_ADDRESS',
    'XAUTHORITY',
    'AT_SPI_BUS_ADDRESS',
  ])
    assert.equal(local.env[variable], undefined)
})

test('AT-SPI2 never offers a key whose effect is invisible in both trials', linux, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-delayed-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const app = '/usr/bin/galculator'
  const { identity } = await createLive('desktop', app, { ...previewGrant, out: join(dir, 'view') })
  const allowTool = ['7', '+', '8', '='].map((label) =>
    candidate(identity.candidates, 'press', label),
  )
  const report = await createLive('desktop', app, {
    ...grant,
    approveVisible: identity.approval,
    allowTool,
    confirmTrials: true,
    out: join(dir, 'service'),
  })
  const plus = report.identity.trials.find((t) => t.name === allowTool[1])
  assert.equal(plus.changed, false)
  assert.equal(plus.before, plus.after)
  assert.ok(!report.actions.includes(plus.name))
})

// Optional acceptance run. The prompt contains no tool names, key sequence or answer.
// Run only with the explicitly selected, trusted local model and disposable apps.
const modelPort = process.env.ANY2MCP_ATSPI_MODEL_PORT
test(
  'a local model transfers checked calculator results into fresh editor windows',
  { skip: linux.skip || !modelPort, timeout: 480000 },
  async (t) => {
    assert.match(modelPort, /^[1-9]\d{0,4}$/)
    const keys = ['2', '3', 'add', '7', '8', 'result', 'clear', '5', 'multiply', '4']
    const calculator = await generate(t, '/usr/bin/mate-calc', (controls) =>
      keys.map((k) => candidate(controls, 'press', k)),
    )
    const editor = (app) =>
      generate(t, app, (controls) => [candidate(controls, 'multiline', 'Document')])
    const mousepad = await editor('/usr/bin/mousepad'),
      pluma = await editor('/usr/bin/pluma')
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-handoff-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    for (const [target, goal, expected] of [
      [
        mousepad,
        '请用第一个窗口的计算器算出 28 加 47，按下等号。把计算器实际显示的结果原样输入第二个窗口的空白文档，文档里仅放这个数字。',
        '75',
      ],
      [
        pluma,
        '在第一个桌面应用里计算 53 × 24，使用计算器的结果按钮。只把屏幕显示的最终数字写到第二个应用的文档，不要加其他文字。',
        '1272',
      ],
      [
        mousepad,
        '请用第一个窗口的计算器算出 37 + 58，按下等号。把计算器实际显示的结果原样输入第二个窗口的空白文档，文档里仅放这个数字。',
        '95',
      ],
    ]) {
      const out = join(root, expected)
      await promisify(execFile)(
        process.execPath,
        [
          'dist/cli.js',
          'live-agent',
          calculator.out,
          '--pin',
          calculator.pin,
          '--with',
          target.out,
          '--with-pin',
          target.pin,
          '--confirm-open',
          '--confirm-edit',
          '--confirm-share',
          ...(linuxImage ? ['--linux-image', linuxImage] : []),
          '--endpoint',
          'http://127.0.0.1:' + modelPort,
          '--model',
          'local-operator',
          '--goal',
          goal,
          '--out',
          out,
        ],
        { timeout: 120000 },
      )
      const json = async (name) => JSON.parse(await readFile(join(out, name + '.json'), 'utf8'))
      const { steps, checkedDisplay } = await json('session')
      assert.deepEqual(checkedDisplay, { reader: 'first_desktop_read', text: expected })
      assert.equal((await json('desktop')).text, expected)
      const document = (await json('other-desktop')).controls.find((c) => c.label === 'Document')
      assert.equal(document.value, expected)
      const result = steps.findIndex(
        (s) => s.tool === 'first_desktop_press_result' && s.output.text === expected,
      )
      const write = steps.findIndex((s) => s.tool === 'second_desktop_set_document')
      assert.ok(result >= 0 && write > result)
    }
  },
)
