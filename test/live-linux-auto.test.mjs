import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'

// Require an explicit disposable image even when the test runner itself is Linux.
const qt = process.env.ANY2MCP_ATSPI_QT_IMAGE
const gtk = process.env.ANY2MCP_ATSPI_IMAGE
const isolated = (image) => ({
  skip: process.env.ANY2MCP_ATSPI_TEST !== '1' || !image,
  timeout: 360000,
})

async function preview(t, linuxImage, app, mode, menus = []) {
  assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-auto-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const open = { confirmOpen: true, linuxImage }
  const target = '/usr/bin/' + app
  const out = join(root, 'view')
  const view = await createLive('desktop', target, { ...open, auto: true, out })
  assert.deepEqual(view.discovery, { mode, menus })
  assert.deepEqual(view.actions, ['desktop_read'])
  assert.equal(view.edit, false)
  assert.equal(view.identity.image, linuxImage)
  assert.deepEqual(view.identity.trials, [])
  assert.equal(view.fieldEvidence, undefined)
  if (mode !== 'document') assert.equal(view.documentProposal, undefined)
  if (mode !== 'fields') assert.equal(view.fieldProposal, undefined)
  if (mode !== 'operations') assert.equal(view.operationProposal, undefined)
  for (const { control } of view.identity.candidates)
    if (control.kind === 'menu') assert.deepEqual(control.groups, menus)
  await withLive(out, view.pin, open, async (client) => {
    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['desktop_read'],
    )
    const initial = await call(client, 'desktop_read', {})
    assert.ok(initial.controls.every((c) => !c.tool))
    const first =
      view.documentProposal ?? view.operationProposal?.controls[0] ?? view.fieldProposal.inputs[0]
    await assert.rejects(call(client, first.name, {}), /not found/)
    assert.deepEqual(await call(client, 'desktop_read', {}), initial)
  })
  return { view, open, target, out: join(root, 'service') }
}

test(
  'AT-SPI2 auto identifies KCalc arithmetic without authorizing a key',
  isolated(qt),
  async (t) => {
    const { view } = await preview(t, qt, 'kcalc', 'operations')
    const { kind, controls, finish } = view.operationProposal
    assert.equal(kind, 'keypad')
    assert.equal(controls.length, 15)
    assert.equal(controls.find((c) => c.name === finish).title, 'Equals')
  },
)

test(
  'AT-SPI2 auto offers Color Picker fields across both color models before any probe',
  isolated(qt),
  async (t) => {
    const { view, target, open, out } = await preview(t, qt, 'color-picker', 'fields')
    const { inputs, outputs, approval } = view.fieldProposal
    const fields = ['Hue:', 'Sat:', 'Val:', 'Red:', 'Green:', 'Blue:', 'Alpha channel:']
    assert.deepEqual(inputs.map((c) => c.title).sort(), [...fields].sort())
    assert.deepEqual(outputs.map((c) => c.title).sort(), [...fields, 'HTML:'].sort())
    assert.ok(inputs.every((c) => new Set(c.samples).size === 3))
    const trial = { ...open, out, confirmEdit: true, confirmTrials: true }
    // This same window also has an RGB operation. A probe grant cannot publish it.
    await assert.rejects(
      createLive('desktop', target, {
        ...trial,
        discoverOperations: true,
        approveOperations: approval,
      }),
      /DESKTOP_OPERATIONS_APPROVAL/,
    )
    await assert.rejects(readdir(out), { code: 'ENOENT' })
  },
)

test(
  'AT-SPI2 auto proposes only document replacement in L3afpad without a verified transformation',
  isolated(gtk),
  async (t) => {
    const { view, open, target, out } = await preview(t, gtk, 'l3afpad', 'document', ['Edit'])
    const select = view.identity.candidates.find((c) => c.title === 'Edit › Select All')
    assert.ok(select)
    assert.deepEqual(view.documentProposal, {
      name: 'desktop_set_document',
      title: 'Document',
      sample: 'A2m Sample',
    })
    const { name, sample } = view.documentProposal
    const grant = { ...open, confirmEdit: true }
    const service = await createLive('desktop', target, {
      ...grant,
      out,
      menu: view.discovery.menus,
      approveVisible: view.identity.approval,
      allowTool: [name],
      confirmTrials: true,
    })
    assert.deepEqual(service.actions, ['desktop_read', name])
    assert.deepEqual(
      service.identity.trials.map(({ name, sample, changed }) => ({ name, sample, changed })),
      [{ name, sample, changed: true }],
    )
    await withLive(out, service.pin, grant, async (client) => {
      const read = async () => {
        const { controls } = await call(client, 'desktop_read', {})
        const writable = controls.filter((c) => c.tool)
        assert.deepEqual(
          writable.map((c) => c.tool),
          [name],
        )
        return writable[0].value
      }
      assert.equal(await read(), '')
      await assert.rejects(call(client, select.name, {}), /not found/)
      for (const value of ['清晨 🦆\nCafé 8', '明信片 27\nÉté']) {
        assert.equal((await call(client, name, { value })).applied, true)
        assert.equal(await read(), value)
      }
    })
  },
)

test(
  'AT-SPI2 auto binds FeatherPad approval to the observed editor and menu before publishing',
  isolated(qt),
  async (t) => {
    const { view, open, target, out } = await preview(t, qt, 'featherpad', 'operations', ['Edit'])
    const { kind, controls, approval } = view.operationProposal
    assert.equal(kind, 'editor')
    assert.deepEqual(
      controls.map((c) => c.title),
      ['Document', 'Edit › Select All', 'Edit › To Upper Case', 'Edit › To Lower Case'],
    )
    const grant = { ...open, confirmEdit: true }
    const trial = {
      ...grant,
      out,
      confirmTrials: true,
      discoverOperations: true,
      menu: view.discovery.menus,
      approveOperations: approval,
    }
    assert.ok(view.identity.menus.includes('Options'))
    for (const [app, change] of [
      ['/usr/bin/kcalc', {}],
      [target, { menu: ['Options'] }],
      [target, { menu: undefined }],
      [target, { approveOperations: view.identity.approval }],
    ]) {
      await assert.rejects(
        createLive('desktop', app, { ...trial, ...change }),
        /DESKTOP_OPERATIONS_APPROVAL/,
      )
      await assert.rejects(readdir(out), { code: 'ENOENT' })
    }
    const service = await createLive('desktop', target, trial)
    assert.deepEqual(service.identity.operationProposal, view.operationProposal)
    assert.deepEqual(service.actions.slice().sort(), [
      'desktop_lowercase',
      'desktop_read',
      'desktop_uppercase',
    ])
    await assert.rejects(withLive(out, service.pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)
    await withLive(out, service.pin, grant, async (client) => {
      for (const [name, value, expected] of [
        ['desktop_uppercase', 'Café 🦆\nPier 19', 'CAFÉ 🦆\nPIER 19'],
        ['desktop_lowercase', 'North Bay 4\n晴', 'north bay 4\n晴'],
      ]) {
        assert.equal((await call(client, name, { value })).text, expected)
        assert.equal((await call(client, 'desktop_read', {})).text, expected)
      }
    })
  },
)
