import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { operate } from '../dist/live/cli.js'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'

const linuxImage = process.env.ANY2MCP_ATSPI_IMAGE
const linux = {
  skip:
    process.env.ANY2MCP_ATSPI_TEST !== '1' ||
    (process.platform !== 'linux' && linuxImage === undefined),
  timeout: 240000,
}

for (const [app, excluded] of [
  ['mousepad', 'Edit › Delete Line'],
  ['pluma', 'Edit › Delete'],
]) {
  test('AT-SPI2 scopes and verifies Edit menu commands in ' + app, linux, async (t) => {
    if (linuxImage !== undefined) assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-menu-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const open = { confirmOpen: true, linuxImage }
    const generate = (name, options) =>
      createLive('desktop', '/usr/bin/' + app, { ...open, ...options, out: join(root, name) })
    const headings = await generate('headings', { menus: true })
    assert.deepEqual(headings.actions, ['desktop_read'])
    assert.ok(headings.identity.menus.includes('Edit'))
    assert.ok(!headings.identity.candidates.some((c) => c.control.kind === 'menu'))

    const menu = ['Edit']
    const preview = await generate('preview', { menu })
    assert.deepEqual(preview.actions, ['desktop_read'])
    const { candidates, approval } = preview.identity
    assert.notEqual(approval, headings.identity.approval)
    for (const { control } of candidates.filter((c) => c.control.kind === 'menu')) {
      assert.equal(control.role, 'MENU_ITEM')
      assert.equal(control.groups[0], 'Edit')
    }
    function find(title) {
      const matches = candidates.filter((c) => c.title === title)
      assert.equal(matches.length, 1, title)
      return matches[0].name
    }
    const actions = ['Document', 'Edit › Undo', 'Edit › Redo'].map(find)
    const [write, undo, redo] = actions
    const unapproved = find(excluded)
    // The trial text has no trailing spaces. Dispatch alone must not grant this action.
    const noEffect = app === 'mousepad' ? find('Edit › Convert › Strip Trailing Spaces') : undefined
    const allowTool = noEffect ? [...actions, noEffect] : actions
    const grant = { ...open, confirmEdit: true }
    const options = {
      ...grant,
      menu,
      approveVisible: approval,
      allowTool,
      confirmTrials: true,
    }
    await assert.rejects(
      generate('untried', { ...options, confirmTrials: false }),
      /DESKTOP_TRIAL_SCOPE/,
    )
    await assert.rejects(
      generate('stale', { ...options, approveVisible: headings.identity.approval }),
      /DESKTOP_APPROVAL/,
    )
    await assert.rejects(generate('wrong', { ...options, menu: ['View'] }), /DESKTOP_APPROVAL/)
    await assert.rejects(
      generate('disabled', { ...options, allowTool: [undo] }),
      /DESKTOP_TRIAL_CHANGED/,
    )

    const report = await generate('service', options)
    const { trials } = report.identity
    assert.deepEqual(
      trials.map((trial) => trial.name),
      allowTool,
    )
    assert.ok(trials.slice(0, 3).every((trial) => trial.changed && trial.before !== trial.after))
    if (noEffect) assert.equal(trials[3].changed, false)
    assert.ok(trials[0].revealed.includes('Edit › Undo'))
    assert.ok(trials[1].revealed.includes('Edit › Redo'))
    assert.deepEqual(report.actions, ['desktop_read', ...actions])

    for (const value of ['复核清单\nCafé 15', '第二版 🐧\nRésumé 32']) {
      await withLive(join(root, 'service'), report.pin, grant, async (client) => {
        const { tools } = await client.listTools()
        assert.deepEqual(tools.map((tool) => tool.name).sort(), report.actions.slice().sort())
        const read = () => call(client, 'desktop_read', {})
        const text = (view) => view.controls.find((c) => c.tool === write).value
        assert.equal(text(await read()), '')
        assert.equal((await call(client, undo, {})).applied, false)
        assert.equal((await call(client, write, { value })).applied, true)
        await assert.rejects(call(client, unapproved, {}), /not found/)
        if (noEffect) await assert.rejects(call(client, noEffect, {}), /not found/)
        const invalid = await client.callTool({ name: undo, arguments: { path: [0] } })
        assert.equal(invalid.isError, true)
        assert.equal(text(await read()), value)
        for (const [name, expected] of [
          [undo, ''],
          [redo, value],
        ]) {
          const result = await call(client, name, {})
          assert.equal(result.applied, true)
          assert.equal(text(result), expected)
          assert.equal(text(await read()), expected)
        }
      })
    }
  })
}

const qtImage = process.env.ANY2MCP_ATSPI_QT_IMAGE
test(
  'AT-SPI2 learns FeatherPad case operations through a Qt popup and reads back UTF-16 selections',
  { skip: process.env.ANY2MCP_ATSPI_TEST !== '1' || !qtImage, timeout: 360000 },
  async (t) => {
    assert.match(qtImage, /^sha256:[a-f0-9]{64}$/)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-featherpad-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const open = { confirmOpen: true, linuxImage: qtImage }
    const create = (name, opts) =>
      createLive('desktop', '/usr/bin/featherpad', {
        ...open,
        ...opts,
        out: join(root, name),
      })
    const headings = await create('headings', { menus: true })
    assert.ok(headings.identity.menus.includes('Edit'))
    assert.ok(!headings.identity.candidates.some((c) => c.control.kind === 'menu'))
    const scope = { menu: ['Edit'], discoverOperations: true }
    const preview = await create('view', scope)
    assert.deepEqual(preview.actions, ['desktop_read'])
    assert.equal(preview.edit, false)
    const { kind, controls, approval } = preview.operationProposal
    assert.equal(kind, 'editor')
    assert.deepEqual(
      controls.map((c) => c.title),
      ['Document', 'Edit › Select All', 'Edit › To Upper Case', 'Edit › To Lower Case'],
    )
    for (const c of preview.identity.candidates.filter((c) => c.control.kind === 'menu')) {
      assert.deepEqual(c.control.groups, ['Edit'])
      assert.doesNotMatch(c.title, /cut|copy|paste/i)
    }
    const grant = { ...open, confirmEdit: true }
    const reviewed = await create('service', {
      ...scope,
      ...grant,
      confirmTrials: true,
      approveOperations: approval,
    })
    const actions = ['desktop_lowercase', 'desktop_read', 'desktop_uppercase']
    assert.deepEqual(reviewed.actions.slice().sort(), actions)
    await withLive(join(root, 'service'), reviewed.pin, grant, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((t) => t.name).sort(), actions)
      const read = () => call(client, 'desktop_read', {})
      assert.equal((await read()).text, '')
      for (const [name, value, expected] of [
        ['desktop_uppercase', 'Blue 🦆\nCafé 雨', 'BLUE 🦆\nCAFÉ 雨'],
        ['desktop_lowercase', 'River 8\nSKY 🦆', 'river 8\nsky 🦆'],
      ]) {
        assert.equal((await call(client, name, { value })).text, expected)
        const current = await read()
        assert.equal(current.text, expected)
        const uri = 'live://session/export/txt'
        assert.deepEqual(current.document, {
          uri,
          bytes: Buffer.byteLength(expected),
          sha256: createHash('sha256').update(expected).digest('hex'),
        })
        const { contents } = await client.readResource({ uri })
        assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), Buffer.from(expected))
      }
    })
  },
)

async function textService(root, app, commands, { learnText = true } = {}) {
  const target = '/usr/bin/' + app
  const open = { confirmOpen: true, linuxImage, menu: ['Edit'] }
  const preview = await createLive('desktop', target, { ...open, out: join(root, 'preview') })
  const allowTool = ['Document', ...commands].map(
    (title) => preview.identity.candidates.find((c) => c.title === title).name,
  )
  const grant = { ...open, confirmEdit: true }
  const out = join(root, 'service')
  const report = await createLive('desktop', target, {
    ...grant,
    out,
    learnText,
    approveVisible: preview.identity.approval,
    allowTool,
    confirmTrials: true,
  })
  return { out, report, allowTool, grant }
}

test(
  'AT-SPI2 reads back the full L3afpad selection in an isolated Linux image',
  { ...linux, skip: linux.skip || linuxImage === undefined },
  async (t) => {
    assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-l3afpad-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const { out, report, allowTool, grant } = await textService(
      root,
      'l3afpad',
      ['Edit › Select All'],
      { learnText: false },
    )
    const [write, select] = allowTool
    assert.deepEqual(report.actions, ['desktop_read', write, select])
    assert.deepEqual(
      report.identity.trials.filter((trial) => trial.changed).map((trial) => trial.name),
      allowTool,
    )
    for (const value of ['三月 7 🌱\nCafé 12', 'Pier 3\n登船时间 08:15']) {
      await withLive(out, report.pin, grant, async (client) => {
        const { tools } = await client.listTools()
        assert.deepEqual(tools.map((tool) => tool.name).sort(), report.actions.slice().sort())
        const read = async () => {
          const view = await call(client, 'desktop_read', {})
          const document = view.controls.find((control) => control.tool === write)
          assert.equal(document.kind, 'multiline')
          return { value: document.value, selected: document.selected }
        }
        assert.deepEqual(await read(), { value: '', selected: undefined })
        assert.equal((await call(client, write, { value })).applied, true)
        assert.deepEqual(await read(), { value, selected: undefined })
        assert.equal((await call(client, select, {})).applied, true)
        assert.deepEqual(await read(), { value, selected: value })
      })
    }
  },
)

for (const [app, name, commands, cases] of [
  [
    'pluma',
    'desktop_uppercase',
    ['Edit › Select All', 'Edit › Change Case › All Upper Case'],
    [
      ['Café 18\n青岛', 'CAFÉ 18\n青岛'],
      ['第二版 🐧\nRoom B', '第二版 🐧\nROOM B'],
    ],
  ],
  [
    'mousepad',
    'desktop_strip_trailing_spaces',
    ['Edit › Convert › Strip Trailing Spaces'],
    [
      ['  稿件 15  \nCafé   ', '  稿件 15\nCafé'],
      ['  North 🐧\t \n  数据  ', '  North 🐧\n  数据'],
    ],
  ],
]) {
  test('AT-SPI2 learns ' + name + ' and exports only verified editor text', linux, async (t) => {
    if (linuxImage !== undefined) assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-text-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const { out, report, allowTool, grant } = await textService(root, app, commands)
    const uri = 'live://session/export/txt'
    const { textOperation, trials } = report.identity
    assert.equal(trials.length, name === 'desktop_uppercase' ? 4 : 2)
    assert.equal(textOperation.name, name)
    assert.equal(textOperation.resource, uri)
    assert.deepEqual(
      textOperation.plan.map((step) => step.tool),
      allowTool,
    )
    const connect = (run) => withLive(out, report.pin, grant, run)
    const read = (client) => call(client, 'desktop_read', {})
    await connect(async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((tool) => tool.name).sort(), ['desktop_read', name])
      for (const [i, tool] of allowTool.entries())
        await assert.rejects(call(client, tool, i ? {} : { value: 'denied' }), /not found/)
      for (const args of [{ value: '' }, { value: 'x'.repeat(513) }, { value: 'x', path: [0] }])
        assert.equal((await client.callTool({ name, arguments: args })).isError, true)
      assert.equal((await read(client)).text, '')
      for (const [value, expected] of cases) {
        const result = await call(client, name, { value })
        assert.equal(result.text, expected)
        const current = await read(client)
        assert.equal(current.text, expected)
        assert.deepEqual(current.document, {
          uri,
          bytes: Buffer.byteLength(expected),
          sha256: createHash('sha256').update(expected).digest('hex'),
        })
        const { contents } = await client.readResource({ uri })
        assert.equal(contents[0].mimeType, 'text/plain')
        assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), Buffer.from(expected, 'utf8'))
      }
    })
    await connect(async (client) => {
      const state = await read(client)
      assert.equal(state.text, '')
      assert.equal(state.document, undefined)
      await assert.rejects(client.readResource({ uri }), /DESKTOP_TEXT_MISSING/)
    })
  })
}

test(
  'a visible text change with no matching postcondition never publishes a service',
  linux,
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-unlearned-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    await assert.rejects(
      textService(root, 'pluma', ['Edit › Select All', 'Edit › Change Case › Title Case']),
      /DESKTOP_TEXT_UNVERIFIED/,
    )
    await assert.rejects(readFile(join(root, 'service', 'mcp.json')), { code: 'ENOENT' })
  },
)

const port = process.env.ANY2MCP_ATSPI_MODEL_PORT
test(
  'a local model passes actual text between independently learned editor operations',
  { skip: linux.skip || !port, timeout: 360000 },
  async (t) => {
    assert.match(port, /^[1-9]\d{0,4}$/)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-editors-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const source = await textService(join(root, 'copy'), 'mousepad', [
      'Edit › Duplicate Line / Selection',
    ])
    for (const [kind, label, word, original, expected] of [
      [
        'uppercase',
        'All Upper Case',
        '大',
        'visit Dock 3\nBlue lantern',
        'VISIT DOCK 3\nBLUE LANTERN\nBLUE LANTERN',
      ],
      ['lowercase', 'All Lower Case', '小', 'Note 81\nLake ROAD', 'note 81\nlake road\nlake road'],
    ]) {
      const target = await textService(join(root, kind), 'pluma', [
        'Edit › Select All',
        'Edit › Change Case › ' + label,
      ])
      const out = join(root, 'run-' + kind)
      const goal =
        '先在第一个编辑器中复制以下两行原文的最后一行。再把第一个编辑器实际显示的完整结果原样交给第二个编辑器，由它把字母全部转为' +
        word +
        '写。保留原始换行，只做这两步。原文如下\n' +
        original
      const session = await operate(source.out, {
        ...source.grant,
        pin: source.report.pin,
        with: target.out,
        withPin: target.report.pin,
        confirmShare: true,
        model: 'local-operator',
        endpoint: 'http://127.0.0.1:' + port,
        maxSteps: '12',
        goal,
        out,
      })
      const edits = session.steps.filter((s) => !s.tool.endsWith('_read'))
      assert.deepEqual(
        edits.map((s) => s.tool),
        ['first_desktop_duplicate_last_line', 'second_desktop_' + kind],
      )
      assert.equal(edits[0].input.value, original)
      const mid = original + '\n' + original.split('\n').at(-1)
      assert.equal(edits[0].output.text, mid)
      assert.equal(edits[1].input.value, mid)
      assert.equal(await readFile(join(out, 'desktop.txt'), 'utf8'), mid)
      assert.equal(await readFile(join(out, 'other-desktop.txt'), 'utf8'), expected)
    }
  },
)
