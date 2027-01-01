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
const forms = process.env.ANY2MCP_ATSPI_FORMS_IMAGE
const stepper = process.env.ANY2MCP_ATSPI_STEPPER_IMAGE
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
  if (mode !== 'stepper') assert.equal(view.stepperProposal, undefined)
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
      view.documentProposal ??
      view.operationProposal?.controls[0] ??
      view.settingsProposal?.controls[0] ??
      view.stepperProposal ??
      view.fieldProposal.inputs[0]
    await assert.rejects(call(client, first.tool ?? first.name, {}), /not found/)
    assert.deepEqual(await call(client, 'desktop_read', {}), initial)
  })
  return { view, open, target, out: join(root, 'service') }
}

test(
  'AT-SPI2 auto verifies independent Gucharmap settings and resets them on reconnect',
  isolated(forms),
  async (t) => {
    const { view, open, target, out } = await preview(t, forms, 'gucharmap', 'settings')
    assert.equal(view.identity.settingsEvidence, undefined)
    const { approval, controls } = view.settingsProposal
    assert.match(approval, /^[a-f0-9]{64}$/)
    assert.notEqual(approval, view.identity.approval)
    const bold = 'desktop_set_bold',
      italic = 'desktop_set_italic',
      size = 'desktop_set_font_size'
    const labels = { [bold]: 'Bold', [italic]: 'Italic', [size]: 'Font Size' }
    const names = Object.keys(labels).sort()
    assert.deepEqual(controls.map((c) => c.tool).sort(), names)
    for (const c of controls) {
      assert.equal(c.title, labels[c.tool])
      assert.equal(view.identity.candidates.find(({ name }) => name === c.name)?.title, c.title)
      assert.equal(c.kind, c.tool === size ? 'integer' : 'boolean')
      if (c.tool === size) assert.deepEqual([c.min, c.max], [5, 400])
      assert.ok(c.samples.length > 0)
    }
    const initial = Object.fromEntries(controls.map((c) => [c.tool, c.initial]))
    assert.ok(Number.isInteger(initial[size]) && initial[size] >= 5 && initial[size] <= 400)
    for (const tool of [bold, italic]) assert.equal(typeof initial[tool], 'boolean')

    const grant = { ...open, confirmEdit: true }
    const trial = {
      ...grant,
      out,
      confirmTrials: true,
      discoverSettings: true,
      approveSettings: approval,
    }
    for (const change of [
      { approveSettings: undefined },
      { confirmTrials: false },
      { confirmEdit: false },
      { approveSettings: view.identity.approval },
      {
        discoverSettings: false,
        approveSettings: undefined,
        discoverOperations: true,
        approveOperations: approval,
      },
    ]) {
      await assert.rejects(
        createLive('desktop', target, { ...trial, ...change }),
        /DESKTOP_(?:SETTINGS|OPERATIONS)_(?:SCOPE|APPROVAL)/,
      )
      await assert.rejects(readdir(out), { code: 'ENOENT' })
    }
    const service = await createLive('desktop', target, trial)
    const published = ['desktop_read', ...names]
    assert.deepEqual(service.actions.slice().sort(), published)
    assert.deepEqual(service.identity.settingsProposal, view.settingsProposal)
    const { repeats, trials } = service.identity.settingsEvidence
    assert.equal(repeats, 2)
    assert.deepEqual(trials.map((c) => c.tool).sort(), names)
    for (const { tool, states, samples, initial: value } of trials) {
      assert.equal(value, initial[tool])
      assert.deepEqual(samples, controls.find((c) => c.tool === tool).samples)
      assert.equal(states.length, samples.length + 2)
      assert.equal(states[0], service.identity.initial)
      assert.equal(states.at(-1), service.identity.initial)
      assert.ok(states.every((s) => /^[a-f0-9]{64}$/.test(s)))
      assert.ok(new Set(states).size > 1)
    }

    function values({ controls: current }) {
      assert.deepEqual(current.map((c) => c.tool).sort(), names)
      return Object.fromEntries(
        current.map((c) => {
          assert.equal(c.label, labels[c.tool])
          assert.equal(c.kind, c.tool === size ? 'range' : 'check')
          assert.equal(typeof c.value, c.tool === size ? 'string' : 'boolean')
          return [c.tool, c.tool === size ? Number(c.value) : c.value]
        }),
      )
    }
    await assert.rejects(withLive(out, service.pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)
    await withLive(out, service.pin, grant, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((c) => c.name).sort(), published)
      const read = async () => values(await call(client, 'desktop_read', {}))
      const expected = { ...initial }
      assert.deepEqual(await read(), initial)
      for (const [tool, value] of [
        [size, 34],
        [bold, !initial[bold]],
        [italic, !initial[italic]],
        [bold, initial[bold]],
        [size, 27],
      ]) {
        const result = await call(client, tool, { value })
        assert.equal(result.applied, expected[tool] !== value)
        expected[tool] = value
        assert.deepEqual(values(result), expected)
        const same = await call(client, tool, { value })
        assert.equal(same.applied, false)
        assert.notEqual(same.dispatched, true)
        assert.deepEqual(values(same), expected)
        assert.deepEqual(await read(), expected)
      }
      for (const value of [4, 401, 16.5, '34']) await assert.rejects(call(client, size, { value }))
      await assert.rejects(call(client, italic, { value: 'true' }))
      assert.deepEqual(await read(), expected)
      assert.notDeepEqual(expected, initial)
    })
    await withLive(out, service.pin, grant, async (client) => {
      assert.deepEqual(values(await call(client, 'desktop_read', {})), initial)
    })
  },
)

test(
  'AT-SPI2 auto learns a bounded GNOME Metronome BPM setter without exposing playback',
  isolated(stepper),
  async (t) => {
    const { view, open, target, out } = await preview(t, stepper, 'gnome-metronome', 'stepper')
    assert.equal(view.identity.stepperEvidence, undefined)
    assert.equal(view.settingsProposal, undefined)
    const { approval, tool } = view.stepperProposal
    assert.match(approval, /^[a-f0-9]{64}$/)
    assert.notEqual(approval, view.identity.approval)
    assert.deepEqual(view.stepperProposal, {
      approval,
      title: 'BPM',
      tool: 'desktop_set_bpm',
      initial: 100,
      increase: { name: 'desktop_press_increase_bpm', title: 'Increase BPM' },
      decrease: { name: 'desktop_press_decrease_bpm', title: 'Decrease BPM' },
    })

    const grant = { ...open, confirmEdit: true }
    const trial = {
      ...grant,
      out,
      confirmTrials: true,
      discoverStepper: true,
      approveStepper: approval,
    }
    for (const change of [
      { discoverStepper: false },
      { approveStepper: undefined },
      { approveStepper: view.identity.approval },
      { confirmTrials: false },
      { confirmEdit: false },
    ]) {
      await assert.rejects(
        createLive('desktop', target, { ...trial, ...change }),
        /DESKTOP_STEPPER_(?:SCOPE|APPROVAL)/,
      )
      await assert.rejects(readdir(out), { code: 'ENOENT' })
    }
    const service = await createLive('desktop', target, trial)
    const published = ['desktop_read', tool]
    assert.deepEqual(service.actions, published)
    assert.deepEqual(service.identity.stepperProposal, view.stepperProposal)
    const { states, ...evidence } = service.identity.stepperEvidence
    assert.deepEqual(evidence, { repeats: 2, step: 1, min: 88, max: 112 })
    assert.equal(states.length, 9)
    assert.ok(states.every((s) => /^[a-f0-9]{64}$/.test(s)))
    assert.equal(states[0], service.identity.initial)
    // Two increments and back, then two decrements and back.
    assert.equal(new Set(states).size, 5)
    for (const cycle of [states.slice(0, 5), states.slice(4)])
      assert.deepEqual(cycle, [...cycle].reverse())

    function check(state, expected, applied) {
      assert.equal(state.applied, applied)
      assert.equal(typeof state.title, 'string')
      assert.equal(state.text, String(expected))
      assert.deepEqual(state.controls, [
        { label: 'BPM', tool, kind: 'range', value: String(expected) },
      ])
    }
    await assert.rejects(withLive(out, service.pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)
    await withLive(out, service.pin, grant, async (client) => {
      // Verify the complete surface without attempting playback or any raw button.
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((c) => c.name).sort(), published)
      const read = () => call(client, 'desktop_read', {})
      check(await read(), 100)
      for (const value of [103, 99]) {
        check(await call(client, tool, { value }), value, true)
        check(await read(), value)
        check(await call(client, tool, { value }), value, false)
      }
      for (const value of [87, 113, 98.5, '100'])
        await assert.rejects(call(client, tool, { value }))
      check(await read(), 99)
    })
    await withLive(out, service.pin, grant, async (client) => {
      check(await call(client, 'desktop_read', {}), 100)
    })
  },
)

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
