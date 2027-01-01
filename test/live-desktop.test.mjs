import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  writeFile,
  rm,
  symlink,
  readFile,
  readdir,
} from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLive, liveRuntime, withLive, loadLive } from '../dist/live/index.js'
import { control, getDesktopSource, startApp, script } from '../dist/live/desktop-host.js'
import { call } from '../dist/client.js'
import { automaticPreview, documentPreview, inspect } from '../dist/live/desktop.js'
import { desktopSource, hash } from '../dist/live/local.js'

test('automatic previews reject all grants and competing discovery modes before opening a window', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-auto-scope-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const out = join(root, 'view')
  const options = { out, confirmOpen: true }
  const approval = 'e'.repeat(64)
  const app = '/does-not-exist'
  const modes = [{ auto: true }, { autoDocument: true }]
  for (const mode of modes) {
    await assert.rejects(createLive('desktop', app, { ...mode, out }), /LIVE_CONFIRM_OPEN/)
    for (const family of ['native', 'web', 'code', 'explore'])
      await assert.rejects(createLive(family, app, { ...options, ...mode }), /DESKTOP_AUTO_SCOPE/)
  }
  for (const flags of [
    { confirmEdit: true },
    { confirmTrials: true },
    { confirmTrials: true, confirmEdit: true },
    { approveVisible: approval },
    { allowTool: ['desktop_set_document'] },
    { allowControl: ['Document'] },
    { menu: ['Edit'] },
    { menus: true },
    { auto: true, autoDocument: true },
    { only: ['desktop_read'] },
    { discoverChoice: true },
    { discoverStepper: true },
    { discoverSettings: true },
    { discoverOperations: true },
    { approveOperations: approval },
    { discoverFields: true },
    { approveFields: approval },
    { discoverEffects: true },
    { discoverForm: 'x' },
    { learnText: true },
    { discoverText: true },
    { learnTask: 'x' },
    { discoverTask: 'x' },
    { approveTask: approval },
    { applySuggestions: 'x' },
    { approveSuggestions: approval },
    { suggest: ['convert'] },
    { suggestForm: 'calculate' },
    { suggestEffects: 'grow' },
    { model: 'local' },
    { endpoint: 'http://127.0.0.1:1' },
  ])
    for (const mode of modes)
      await assert.rejects(
        createLive('desktop', app, { ...options, ...mode, ...flags }),
        /DESKTOP_AUTO_SCOPE/,
        JSON.stringify({ ...mode, ...flags }),
      )
  assert.deepEqual(await readdir(root), [])
})

test('automatic discovery distinguishes reviewed form probes from raw buttons and conflicting operations', () => {
  const target = { file: '/usr/bin/arbitrary', digest: 'f'.repeat(64) }
  const approval = '7'.repeat(64)
  const field = (label, i) => ({
    kind: 'range',
    role: 'SPIN_BUTTON',
    label,
    path: [i],
    identifier: '',
    disabled: false,
    value: '0',
    min: 0,
    max: 255,
  })
  const channels = ['Blue', 'Green', 'Red'].map(field)
  const route = (controls, window = approval) =>
    automaticPreview({ title: 'New application', controls, lines: [] }, window, target)
  const { discovery, fieldProposal, operationProposal } = route(channels)
  assert.deepEqual(discovery, { mode: 'fields', menus: [] })
  assert.deepEqual(
    fieldProposal.inputs.map((i) => i.title),
    ['Blue', 'Green', 'Red'],
  )
  assert.equal(operationProposal, undefined)
  assert.notEqual(route(channels, 'a'.repeat(64)).fieldProposal.approval, fieldProposal.approval)
  const generic = ['Amount', 'Ratio', 'Result'].map(field)
  assert.equal(route(generic).discovery.mode, 'fields')
  const button = (label, i) => ({
    kind: 'press',
    role: 'BUTTON',
    label,
    path: [10 + i],
    identifier: '',
    disabled: false,
  })
  const keys = [...'0123456789+='].map(button)
  assert.equal(route(keys).operationProposal.kind, 'keypad')
  const read = { discovery: { mode: 'read', menus: [] } }
  for (const c of [
    [],
    [button('Publish', 0)],
    [field('Password', 0), field('Total', 1)],
    [...keys, ...channels],
    [...keys, button('One', 13)],
  ])
    assert.deepEqual(route(c), read)
})

test('simple document discovery requires a unique blank editor and never offers its menu commands', () => {
  const target = { file: '/usr/bin/blank', digest: 'a'.repeat(64), menus: ['编辑(&E)'] }
  const doc = {
    kind: 'multiline',
    role: 'TEXT',
    label: '文档',
    value: '',
    path: [0],
    identifier: '',
    disabled: false,
  }
  const remove = {
    kind: 'menu',
    role: 'MENU_ITEM',
    label: '删除',
    groups: target.menus,
    path: [1, 0],
    identifier: '',
    disabled: false,
  }
  const preview = (controls, menus = target.menus) =>
    automaticPreview({ title: '', lines: [], controls, menus }, '3'.repeat(64), target)
  const p = preview([doc, remove])
  assert.deepEqual(p.discovery, { mode: 'document', menus: target.menus })
  assert.deepEqual(p.documentProposal, {
    name: inspect({ controls: [doc] })[0].name,
    title: '文档',
    sample: 'A2m Sample',
  })
  const read = { discovery: { mode: 'read', menus: target.menus } }
  const plain = { title: 'New document', lines: [], controls: [doc] }
  const readOnly = { discovery: { mode: 'read', menus: [] } }
  assert.deepEqual(documentPreview(plain), {
    discovery: { mode: 'document', menus: [] },
    documentProposal: p.documentProposal,
  })
  for (const extra of [
    { lines: ['Existing text'] },
    { menus: target.menus },
    { controls: [] },
    { controls: [doc, remove] },
    { controls: [doc, { ...doc, path: [2] }] },
    { controls: [doc, { ...doc, kind: 'text', label: 'Find', path: [2] }] },
  ])
    assert.deepEqual(documentPreview({ ...plain, ...extra }), readOnly)
  for (const change of [
    { value: 'existing' },
    { value: ' ' },
    { disabled: true },
    { role: 'BUTTON' },
    { label: 'Shell' },
    { selected: 'x' },
  ]) {
    assert.deepEqual(preview([{ ...doc, ...change }, remove]), read)
    assert.deepEqual(documentPreview({ ...plain, controls: [{ ...doc, ...change }] }), readOnly)
  }
  assert.deepEqual(preview([doc, { ...doc, path: [2] }, remove]), read)
  assert.deepEqual(
    preview([doc, { ...doc, kind: 'text', label: 'Other', path: [2] }, remove]),
    read,
  )
  assert.deepEqual(preview([doc, remove], ['Edit', ...target.menus]), read)
  assert.deepEqual(preview([doc, remove], ['Edit']), read)
})

test('automatic Linux fallback proposes only an unambiguous blank editor without a menu grant', () => {
  const source = desktopSource.parse({
    type: 'desktop',
    file: '/usr/bin/notebook',
    digest: hash('notebook'),
    linux: {
      name: 'Notebook',
      launcher: '/usr/share/applications/notebook.desktop',
      launcherDigest: hash('launcher'),
      executableDigest: hash('executable'),
    },
    image: 'sha256:' + hash('fixture'),
    controls: [],
    trials: false,
  })
  const body = control.parse({
    kind: 'multiline',
    role: 'TEXT',
    label: 'Document',
    path: [0],
    identifier: '',
    disabled: false,
    value: '',
  })
  const view = { title: 'Draft', lines: [], controls: [body] }
  const preview = (change = {}, target = source) =>
    automaticPreview({ ...view, ...change }, hash('approval'), target)
  const read = { discovery: { mode: 'read', menus: [] } }
  assert.deepEqual(preview(), documentPreview(view))
  assert.deepEqual(preview().documentProposal, {
    name: 'desktop_set_document',
    title: 'Document',
    sample: 'A2m Sample',
  })
  assert.deepEqual(preview({}, { ...source, menus: [] }), read)
  assert.deepEqual(preview({}, { ...source, image: undefined, linux: undefined }), read)
  for (const change of [{ value: 'occupied' }, { disabled: true }, { label: 'Terminal' }])
    assert.deepEqual(preview({ controls: [{ ...body, ...change }] }), read)
  for (const extra of [
    { menus: [] },
    { menus: ['Edit'] },
    { controls: [body, { ...body, path: [1] }] },
    {
      controls: [
        body,
        {
          ...body,
          path: [1],
          kind: 'menu',
          role: 'MENU_ITEM',
          groups: ['Edit'],
          label: 'Print',
          value: undefined,
        },
      ],
    },
  ])
    assert.deepEqual(preview(extra), read)
  const other = { ...body, path: [1], label: 'Count', kind: 'text' }
  assert.equal(preview({ controls: [body, other] }).discovery.mode, 'fields')
})

const grant = { confirmOpen: true, confirmEdit: true }
test('desktop bridge accepts only the declared role, value type and scope for each action', () => {
  const menu = {
    label: 'Swap',
    identifier: '',
    path: [1, 0, 0],
    role: 'AXMenuItem',
    kind: 'menu',
    groups: ['Review'],
    disabled: false,
  }
  const slider = { ...menu, role: 'AXSlider', kind: 'range', min: -1, max: 9, value: '2.5' }
  for (const target of [menu, slider, { ...menu, role: 'AXButton', kind: 'press' }])
    assert.ok(control.safeParse(target).success)
  for (const change of [
    { groups: undefined },
    { groups: [] },
    { value: false },
    { role: 'AXButton' },
    { kind: 'press' },
  ])
    assert.ok(!control.safeParse({ ...menu, ...change }).success)
  for (const change of [
    { min: undefined },
    { max: 0 },
    { value: '' },
    { value: '19' },
    { value: 'NaN' },
  ])
    assert.ok(!control.safeParse({ ...slider, ...change }).success)
})
test('desktop grants require exact controls or a complete preview; checks precede opening or reading an app', async () => {
  for (const opts of [
    { allowControl: ['Amount'] },
    { menu: [' Review'] },
    { menu: ['Review', 'Review'] },
    { menu: ['Café', 'Cafe\u0301'] },
    { menu: ['Review\u202e'] },
    { confirmEdit: true, allowTool: ['desktop_press_apply'] },
    { confirmEdit: true, approveVisible: 'a'.repeat(64), menu: ['Review'] },
    { confirmEdit: true, approveVisible: 'a'.repeat(64), allowTool: ['desktop_read'] },
    { confirmEdit: true, approveVisible: 'a'.repeat(64), allowTool: ['desktop_x', 'desktop_x'] },
    { confirmEdit: true },
    { confirmEdit: true, allowControl: ['X', 'X'] },
    { confirmEdit: true, allowControl: [' X'] },
    { confirmEdit: true, allowControl: ['X'], approveVisible: 'a'.repeat(64) },
    { confirmTrials: true },
    { confirmEdit: true, approveVisible: 'short' },
    { confirmEdit: true, allowControl: ['A'], only: ['desktop_read'], confirmTrials: true },
    { visible: true },
    { asset: ['script.js'] },
  ])
    await assert.rejects(
      getDesktopSource('never-open.app', opts),
      /^Error: DESKTOP_(SCOPE|TRIAL_SCOPE|APPROVAL)$/,
    )
  await assert.rejects(
    createLive('desktop', 'never-open.app', { out: 'never-publish' }),
    /LIVE_CONFIRM_OPEN/,
  )
})
test(
  'macOS desktop discovery, repeated isolated trials, scoped actions and independent MCP readback',
  {
    skip: process.platform !== 'darwin' || process.env.ANY2MCP_AX_TEST !== '1',
    timeout: 240000,
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-desktop-test-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['examples/desktop-live/build.mjs', '--out', join(root, 'apps')],
      { timeout: 150000 },
    )
    const { TripLedger, TitleLab } = JSON.parse(stdout)
    const preview = await createLive('desktop', TripLedger, {
      confirmOpen: true,
      out: join(root, 'preview'),
    })
    assert.deepEqual(preview.actions, ['desktop_read'])
    assert.deepEqual(
      preview.identity.candidates.map((c) => c.control.label),
      ['Amount', 'Nights', 'Include tax', 'Calculate'],
    )
    const out = join(root, 'service')
    await assert.rejects(
      createLive('desktop', TripLedger, { ...grant, approveVisible: '0'.repeat(64), out }),
      /DESKTOP_APPROVAL/,
    )
    await assert.rejects(
      createLive('desktop', TripLedger, { ...grant, allowControl: ['Not a button'], out }),
      /DESKTOP_SCOPE/,
    )
    const report = await createLive('desktop', TripLedger, {
      ...grant,
      approveVisible: preview.identity.approval,
      confirmTrials: true,
      out,
    })
    assert.equal(report.identity.trials.length, 4)
    assert.ok(report.identity.trials.every((t) => t.changed && t.before !== t.after))
    assert.deepEqual(report.actions, [
      'desktop_read',
      ...preview.identity.candidates.map((c) => c.name),
    ])
    assert.equal((await loadLive(out, report.pin, grant)).source.type, 'desktop')
    await assert.rejects(loadLive(out, report.pin, { confirmOpen: true }), /LIVE_CONFIRM_EDIT/)
    await withLive(out, report.pin, grant, async (client) => {
      const invoke = (name, value) => call(client, name, value === undefined ? {} : { value })
      const initial = await invoke('desktop_read')
      assert.equal(initial.controls[0].value, '')
      const props = (await client.listTools()).tools
      assert.ok(props[0]._meta['any2mcp/visible-controls'])
      assert.ok(props[1].annotations.destructiveHint && props[1].annotations.openWorldHint)
      for (const args of [
        { value: '8', pid: 999 },
        { value: '\n' },
        { value: 8 },
        { value: '9'.repeat(513) },
      ])
        assert.equal(
          (await client.callTool({ name: 'desktop_set_nights', arguments: args })).isError,
          true,
        )
      await invoke('desktop_set_amount', '125.00')
      await invoke('desktop_set_nights', '2')
      assert.match((await invoke('desktop_press_calculate')).text, /Total = USD 250.00/)
      await invoke('desktop_set_include_tax', true)
      assert.equal((await invoke('desktop_set_include_tax', true)).applied, false)
      await invoke('desktop_press_calculate')
      assert.match((await invoke('desktop_read')).text, /Total = USD 280.00/)
      await invoke('desktop_set_amount', '17.09')
      await invoke('desktop_set_nights', '3')
      assert.match((await invoke('desktop_press_calculate')).text, /Total = USD 57.42/)
    })
    const approved = await getDesktopSource(TripLedger, {})
    const app = await startApp(approved, await script())
    try {
      await assert.rejects(startApp(approved, await script()), /DESKTOP_RUNNING/)
      assert.equal((await app.read()).controls[0].value, '')
    } finally {
      await app.close()
    }
    const small = join(root, 'small')
    const scoped = await createLive('desktop', TitleLab, {
      ...grant,
      allowControl: ['标题', '显示字号'],
      out: small,
    })
    await withLive(small, scoped.pin, grant, async (client) => {
      const first = await call(client, 'desktop_read', {})
      const granted = first.controls.filter((c) => c.tool)
      assert.deepEqual(
        granted.map((c) => c.label),
        ['标题', '显示字号'],
      )
      await call(client, granted[0].tool, { value: 'Test' })
      const after = await call(client, granted[1].tool, {})
      assert.ok(after.controls.some((c) => c.label === '换算字号' && !c.tool))
      assert.equal(after.controls.filter((c) => c.tool).length, 1)
      assert.equal((await call(client, granted[1].tool, {})).applied, false)
    })
    const marker = join(TripLedger, 'Contents', 'new-resource')
    await writeFile(marker, 'changed')
    await assert.rejects(liveRuntime(out, report.pin, grant), /DESKTOP_CHANGED/)
    await rm(marker)
    await symlink(join(out, 'live.json'), marker)
    await assert.rejects(getDesktopSource(TripLedger, {}), /DESKTOP_LINK/)
    const m = JSON.parse(await readFile(join(out, 'live.json')))
    m.source.approval = 'f'.repeat(64)
    await writeFile(join(out, 'live.json'), JSON.stringify(m))
    await assert.rejects(loadLive(out, report.pin, grant), /LIVE_PIN/)
  },
)

// The production CLI never selects a test driver. Give this test its own
// package so the stdio server and generator see the same offscreen AppKit tree.
async function offscreenPackage(root) {
  const runtime = join(root, 'runtime/macos')
  const fixture = await readFile('examples/desktop-live/fixtures/ReviewDesk.swift', 'utf8')
  const [factory, main] = fixture.split('#if !OFFSCREEN')
  assert.match(main, /@main/)
  assert.doesNotMatch(factory, /NSWindow|\.run\(\)/)
  await mkdir(runtime, { recursive: true })
  await writeFile(
    join(runtime, 'Session.swift'),
    factory + '\n' + (await readFile('test/desktop-appkit.swift', 'utf8')),
  )
  await cp('dist', join(root, 'dist'), { recursive: true })
  await copyFile('package.json', join(root, 'package.json'))
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
  return import(pathToFileURL(join(root, 'dist/live/index.js')).href)
}

for (const [mode, flag] of [
  ['in-process AppKit', 'ANY2MCP_APPKIT_TEST'],
  ['cross-process AX', 'ANY2MCP_AX_TEST'],
]) {
  test(
    mode + ' distinguishes grouped fields and limits menu trials and stdio calls to named items',
    {
      skip: process.platform !== 'darwin' || process.env[flag] !== '1',
      timeout: 240000,
    },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'any2mcp-review-test-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['examples/desktop-live/build.mjs', '--review', '--out', join(root, 'apps')],
        { timeout: 150000 },
      )
      const { ReviewDesk } = JSON.parse(stdout)
      const api =
        flag === 'ANY2MCP_AX_TEST' ? { createLive, withLive } : await offscreenPackage(root)
      const generate = (name, opts) =>
        api.createLive('desktop', ReviewDesk, {
          out: join(root, name),
          confirmOpen: true,
          ...opts,
        })
      // Both groups contain existing drafts. A pair of labelled edit
      // fields must not be taken as a blank form or expose either Apply.
      const automatic = await generate('auto', { auto: true })
      assert.deepEqual(automatic.discovery, { mode: 'read', menus: [] })
      assert.deepEqual(automatic.actions, ['desktop_read'])
      assert.equal(automatic.edit, false)
      assert.equal(automatic.identity.menus, undefined)
      assert.deepEqual(automatic.identity.trials, [])
      await api.withLive(
        join(root, 'auto'),
        automatic.pin,
        { confirmOpen: true },
        async (client) => {
          const { controls } = await call(client, 'desktop_read', {})
          assert.deepEqual(
            controls.filter((c) => c.kind === 'text').map((c) => c.value),
            ['Aurora', 'Lagoon'],
          )
          assert.ok(controls.every((c) => !c.tool))
        },
      )
      const headings = await generate('headings', { menus: true })
      assert.ok(headings.identity.menus.includes('Review'))
      assert.ok(!headings.identity.candidates.some((c) => c.control.kind === 'menu'))
      const menu = ['Review']
      const preview = await generate('preview', { menu })
      assert.deepEqual(preview.actions, ['desktop_read'])
      assert.notEqual(preview.identity.approval, headings.identity.approval)
      const { candidates, approval } = preview.identity
      const find = (title) => {
        const matches = candidates.filter((c) => c.title === title)
        assert.equal(matches.length, 1, title)
        return matches[0].name
      }
      const selected = [
        'North › Title',
        'North › Apply',
        'South › Title',
        'South › Apply',
        'Review › Swap results',
        'Review › South › Reset',
      ].map(find)
      const unapproved = find('Review › North › Reset')
      const opts = { ...grant, menu, approveVisible: approval, allowTool: selected }
      await assert.rejects(
        generate('ambiguous', { ...grant, allowControl: ['Apply'] }),
        /DESKTOP_SCOPE/,
      )
      await assert.rejects(generate('untried', opts), /DESKTOP_TRIAL_SCOPE/)
      await assert.rejects(
        generate('changed', {
          ...opts,
          confirmTrials: true,
          approveVisible: headings.identity.approval,
        }),
        /DESKTOP_APPROVAL/,
      )
      const report = await generate('service', { ...opts, confirmTrials: true })
      assert.deepEqual(
        report.identity.trials.map((t) => t.name),
        selected,
      )
      assert.ok(report.identity.trials.every((t) => t.changed && t.before !== t.after))
      assert.deepEqual(report.actions, ['desktop_read', ...selected])
      const connect = (run) => api.withLive(join(root, 'service'), report.pin, grant, run)
      await connect(async (client) => {
        const invoke = (name, value) => call(client, name, value === undefined ? {} : { value })
        const tools = (await client.listTools()).tools
        assert.ok(!tools.some((t) => t.name === unapproved))
        assert.deepEqual(tools.find((t) => t.name === selected[4]).inputSchema.properties, {})
        const read = () => invoke('desktop_read')
        const init = await read()
        assert.match(init.text, /North result = Pine/)
        assert.match(init.text, /South result = Reef/)
        for (const args of [{ value: 'North' }, { path: [0] }]) {
          assert.equal(
            (await client.callTool({ name: selected[4], arguments: args })).isError,
            true,
          )
        }
        assert.deepEqual(await read(), init)
        let previous = 'Lagoon'
        for (const [a, b] of [
          ['杉林', 'Field 42'],
          ['云海', 'Peak 09'],
        ]) {
          await invoke(selected[0], a)
          const north = await invoke(selected[1])
          assert.ok(north.text.includes('North result = ' + a))
          assert.equal(north.controls.find((c) => c.label === 'South › Title').value, previous)
          await invoke(selected[2], b)
          previous = b
          await invoke(selected[3])
          const swapped = await invoke(selected[4])
          assert.equal(swapped.applied, true)
          const state = await read()
          assert.ok(state.text.includes('North result = ' + b))
          assert.ok(state.text.includes('South result = ' + a))
        }
        assert.equal((await invoke(selected[5])).applied, true)
        const after = await read()
        assert.match(after.text, /North result = Peak 09/)
        assert.doesNotMatch(after.text, /云海/)
        assert.equal(after.controls.find((c) => c.label === 'South › Title').value, '')
        assert.equal(after.controls.find((c) => c.label === 'North › Title').value, '云海')
      })
      await connect(async (client) =>
        assert.match((await call(client, 'desktop_read', {})).text, /North result = Pine/),
      )
    },
  )
}
