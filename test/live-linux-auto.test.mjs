import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { operate } from '../dist/live/cli.js'
import { documentProof } from '../dist/live/desktop-document.js'
import { composeDesktop, createLive, withLive } from '../dist/live/index.js'
import { hash } from '../dist/live/local.js'

// Require an explicit disposable image even when the test runner itself is Linux.
const panelsImage = process.env.ANY2MCP_ATSPI_PANELS_IMAGE
const editImage = process.env.ANY2MCP_ATSPI_EDIT_IMAGE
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
  const explicit = mode === 'stepper'
  const options = explicit ? { discoverStepper: true } : { auto: true }
  const view = await createLive('desktop', target, { ...open, ...options, out })
  assert.deepEqual(view.discovery, explicit ? undefined : { mode, menus })
  assert.deepEqual(view.actions, ['desktop_read'])
  assert.equal(view.edit, false)
  assert.equal(view.identity.image, linuxImage)
  assert.deepEqual(view.identity.trials, [])
  assert.equal(view.fieldEvidence, undefined)
  if (mode !== 'document') assert.equal(view.documentProposal, undefined)
  if (mode !== 'fields') assert.equal(view.fieldProposal, undefined)
  if (mode !== 'operations') assert.equal(view.operationProposal, undefined)
  if (mode !== 'stepper') assert.equal(view.stepperProposal, undefined)
  if (mode !== 'choice') assert.equal(view.choiceProposal, undefined)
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
      view.choiceProposal ??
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

function checkBpmProposal(view, proposal) {
  assert.equal(view.identity.stepperEvidence, undefined)
  assert.equal(view.settingsProposal, undefined)
  const { approval } = proposal
  assert.match(approval, /^[a-f0-9]{64}$/)
  assert.notEqual(approval, view.identity.approval)
  assert.deepEqual(proposal, {
    approval,
    title: 'BPM',
    tool: 'desktop_set_bpm',
    initial: 100,
    increase: { name: 'desktop_press_increase_bpm', title: 'Increase BPM' },
    decrease: { name: 'desktop_press_decrease_bpm', title: 'Decrease BPM' },
  })
}

function checkBpmEvidence(identity, proposal) {
  assert.deepEqual(identity.stepperProposal, proposal)
  const { states, ...evidence } = identity.stepperEvidence
  assert.deepEqual(evidence, { repeats: 2, step: 1, min: 88, max: 112 })
  assert.equal(states.length, 9)
  assert.ok(states.every((s) => /^[a-f0-9]{64}$/.test(s)))
  assert.equal(states[0], identity.initial)
  // Two increments and back, then two decrements and back.
  assert.equal(new Set(states).size, 5)
  for (const cycle of [states.slice(0, 5), states.slice(4)])
    assert.deepEqual(cycle, [...cycle].reverse())
}

test(
  'AT-SPI2 explicit stepper learns only the GNOME Metronome BPM setter',
  isolated(stepper),
  async (t) => {
    const { view, open, target, out } = await preview(t, stepper, 'gnome-metronome', 'stepper')
    checkBpmProposal(view, view.stepperProposal)
    const { approval, tool } = view.stepperProposal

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
    checkBpmEvidence(service.identity, view.stepperProposal)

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

async function composeMetronome(first, sources, grant) {
  // Only the two recordings and pinned sources cross this boundary. Neither
  // composition nor the published tool gets the planner's model or endpoint.
  const preview = await composeDesktop(first, sources)
  const { name, mode } = preview.plan
  assert.equal(mode, 'state')
  assert.ok(!['desktop_select_time', 'desktop_set_bpm', 'desktop_set_document'].includes(name))
  assert.match(preview.approval, /^[a-f0-9]{64}$/)
  const checkSchema = (schema) => {
    assert.deepEqual(Object.keys(schema.properties).sort(), ['bpm', 'time'])
    assert.deepEqual(schema.required.slice().sort(), ['bpm', 'time'])
    assert.equal(schema.additionalProperties, false)
    const { time, bpm } = schema.properties
    assert.equal(time.type, 'string')
    assert.deepEqual(time.enum, ['2/4 Time', '3/4 Time', '4/4 Time', '6/8 Time'])
    assert.equal(bpm.type, 'integer')
    assert.deepEqual([bpm.minimum, bpm.maximum], [88, 112])
  }
  checkSchema(preview.inputSchema)
  const out = first + '-composed'
  const shared = { ...grant, confirmShare: true }
  const options = { ...sources, ...shared, confirmTrials: true, out }
  await assert.rejects(
    composeDesktop(first, { ...options, approvePlan: sources.pin }),
    /DESKTOP_COMPOSE_APPROVAL/,
  )
  await assert.rejects(readdir(out), { code: 'ENOENT' })
  const report = await composeDesktop(first, { ...options, approvePlan: preview.approval })
  const expected = ['desktop_read', name].sort()
  assert.deepEqual(report.actions.slice().sort(), expected)
  await assert.rejects(withLive(out, report.pin, grant, assert.fail), /LIVE_CONFIRM_SHARE/)
  const uri = 'live://session/export/txt'
  await withLive(out, report.pin, shared, async (client) => {
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map((tool) => tool.name).sort(), expected)
    checkSchema(tools.find((tool) => tool.name === name).inputSchema)
    const read = () => call(client, 'desktop_read', {})
    const empty = await read()
    assert.equal(empty.text, '')
    assert.deepEqual(empty.controls.map((c) => c.tool).filter(Boolean), [name])
    for (const invalid of [
      { bpm: 102 },
      { time: '3/4 Time' },
      { time: '5/4 Time', bpm: 102 },
      { time: '3/4 Time', bpm: '102' },
      { time: '3/4 Time', bpm: 113 },
      { time: '3/4 Time', bpm: 102, value: 'override' },
    ])
      await assert.rejects(call(client, name, invalid))
    assert.deepEqual(await read(), empty)
    await assert.rejects(client.readResource({ uri }))
    for (const input of [
      { time: '3/4 Time', bpm: 102 },
      { time: '2/4 Time', bpm: 99 },
    ]) {
      const text = input.time + '\n' + input.bpm
      const { applied, ...result } = await call(client, name, input)
      assert.equal(applied, true)
      assert.deepEqual(await read(), result)
      assert.equal(result.text, text)
      assert.equal(result.verification, 'chain')
      assert.equal(result.handoffSha256, hash(text))
      assert.match(result.traceSha256, /^[a-f0-9]{64}$/)
      assert.deepEqual(result.document, { uri, bytes: Buffer.byteLength(text), sha256: hash(text) })
      const { contents } = await client.readResource({ uri })
      assert.equal(contents.length, 1)
      assert.equal(contents[0].uri, uri)
      assert.equal(contents[0].mimeType, 'text/plain')
      assert.equal(contents[0].blob, Buffer.from(text).toString('base64'))
    }
  })
  await withLive(out, report.pin, shared, async (client) => {
    assert.equal((await call(client, 'desktop_read', {})).text, '')
    await assert.rejects(client.readResource({ uri }))
  })
}

test(
  'AT-SPI2 auto verifies independent GNOME Metronome time signatures and BPM without playback',
  { ...isolated(stepper), timeout: 540000 },
  async (t) => {
    const { view, open, target, out } = await preview(t, stepper, 'gnome-metronome', 'choice')
    assert.equal(view.identity.choiceEvidence, undefined)
    const { approval, tool: time, stepper: bpm } = view.choiceProposal
    checkBpmProposal(view, bpm)
    assert.match(approval, /^[a-f0-9]{64}$/)
    assert.notEqual(approval, view.identity.approval)
    assert.notEqual(approval, bpm.approval)
    assert.deepEqual(view.choiceProposal, {
      approval,
      title: 'Time',
      tool: 'desktop_select_time',
      initial: '4/4 Time',
      options: [
        { name: 'desktop_press_2_4_time', title: '2/4 Time' },
        { name: 'desktop_press_3_4_time', title: '3/4 Time' },
        { name: 'desktop_press_4_4_time', title: '4/4 Time' },
        { name: 'desktop_press_6_8_time', title: '6/8 Time' },
      ],
      stepper: bpm,
    })
    const grant = { ...open, confirmEdit: true }
    const trial = {
      ...grant,
      out,
      confirmTrials: true,
      discoverChoice: true,
      approveChoice: approval,
    }
    for (const change of [
      { discoverChoice: false },
      { approveChoice: undefined },
      { approveChoice: view.identity.approval },
      { approveChoice: bpm.approval },
      { confirmTrials: false },
      { confirmEdit: false },
    ]) {
      await assert.rejects(
        createLive('desktop', target, { ...trial, ...change }),
        /DESKTOP_CHOICE_(?:SCOPE|APPROVAL)/,
      )
      await assert.rejects(readdir(out), { code: 'ENOENT' })
    }
    const { identity, actions, pin } = await createLive('desktop', target, trial)
    assert.deepEqual(actions, ['desktop_read', time, bpm.tool])
    assert.deepEqual(identity.choiceProposal, view.choiceProposal)
    checkBpmEvidence(identity, bpm)
    const { repeats, states, combined } = identity.choiceEvidence
    assert.equal(repeats, 2)
    assert.equal(states.length, 5)
    assert.equal(new Set(states).size, 4)
    assert.ok(states.every((hash) => /^[a-f0-9]{64}$/.test(hash)))
    assert.equal(states[0], identity.initial)
    assert.equal(states.at(-1), identity.initial)
    // Change the signature, increment BPM, then restore each independently.
    const tempo = identity.stepperEvidence.states
    assert.match(combined[2], /^[a-f0-9]{64}$/)
    assert.ok(!states.includes(combined[2]) && !tempo.includes(combined[2]))
    assert.deepEqual(combined, [
      identity.initial,
      states[1],
      combined[2],
      tempo[1],
      identity.initial,
    ])

    function check(state, signature, rate, applied) {
      assert.equal(state.applied, applied)
      assert.equal(typeof state.title, 'string')
      assert.equal(state.text, signature + '\n' + rate)
      assert.deepEqual(state.controls, [
        { kind: 'choice', label: 'Time', tool: time, value: signature },
        { kind: 'range', label: 'BPM', tool: bpm.tool, value: String(rate) },
      ])
    }
    await assert.rejects(withLive(out, pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)
    await withLive(out, pin, grant, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((c) => c.name).sort(), actions)
      const read = () => call(client, 'desktop_read', {})
      check(await read(), '4/4 Time', 100)
      for (const [tool, value, signature, rate] of [
        [time, '3/4 Time', '3/4 Time', 100],
        [bpm.tool, 104, '3/4 Time', 104],
        [time, '6/8 Time', '6/8 Time', 104],
        [bpm.tool, 97, '6/8 Time', 97],
      ]) {
        check(await call(client, tool, { value }), signature, rate, true)
        check(await call(client, tool, { value }), signature, rate, false)
        check(await read(), signature, rate)
      }
      for (const value of ['5/4 Time', '3/4', 3])
        await assert.rejects(call(client, time, { value }))
      for (const value of [87, 113, 99.5]) await assert.rejects(call(client, bpm.tool, { value }))
      check(await read(), '6/8 Time', 97)
    })
    await withLive(out, pin, grant, async (client) => {
      check(await call(client, 'desktop_read', {}), '4/4 Time', 100)
    })

    const port = process.env.ANY2MCP_ATSPI_MODEL_PORT
    await t.test(
      'two local model sessions teach a reusable Metronome to Mousepad tool',
      { skip: !port },
      async () => {
        const editor = '/usr/bin/mousepad'
        const preview = await createLive('desktop', editor, { ...open, out: out + '-pad-view' })
        assert.deepEqual(preview.actions, ['desktop_read'])
        const document = 'desktop_set_document'
        assert.deepEqual(
          preview.identity.candidates.map((c) => [c.name, c.title, c.control.kind]),
          [[document, 'Document', 'multiline']],
        )
        const pad = out + '-pad'
        const other = await createLive('desktop', editor, {
          ...grant,
          out: pad,
          confirmTrials: true,
          approveVisible: preview.identity.approval,
          allowTool: [document],
        })
        assert.deepEqual(other.actions, ['desktop_read', document])
        const sources = { pin, with: pad, withPin: other.pin, linuxImage: open.linuxImage }
        const recordings = []
        for (const [goal, signature, rate] of [
          [
            '先在第一个软件把拍号换成 6/8，把速度调到 103 BPM。然后把第一个窗口返回的最新 text 两行原样写入第二个软件的空白文档。请保留换行，不要加其他文字。不要播放。',
            '6/8 Time',
            103,
          ],
          [
            '把第一个软件的速度调到 98 BPM，保持原来的拍号。再把第一个窗口返回的最新 text 两行原样写到第二个软件的空白文档，保留换行，不要添加其他文字。不要播放。',
            '4/4 Time',
            98,
          ],
        ]) {
          const recording = out + '-run-' + rate
          const session = await operate(out, {
            ...grant,
            ...sources,
            confirmShare: true,
            out: recording,
            endpoint: 'http://127.0.0.1:' + port,
            model: 'local-operator',
            maxSteps: '8',
            goal,
          })
          check(session.final, signature, rate)
          const edits = session.steps.filter((s) => s.output.applied)
          assert.deepEqual(
            edits.map((s) => s.tool),
            [
              ...(signature === '4/4 Time' ? [] : ['first_' + time]),
              'first_' + bpm.tool,
              'second_' + document,
            ],
          )
          assert.equal(edits.at(-2).output.text, session.final.text)
          assert.deepEqual(edits.at(-1).input, { value: session.final.text })
          assert.deepEqual(session.other.controls, [
            { kind: 'multiline', label: 'Document', value: session.final.text, tool: document },
          ])
          recordings.push(recording)
        }
        const [demo, heldOut] = recordings
        await composeMetronome(out, { ...sources, demo, check: heldOut }, grant)
      },
    )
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
  'AT-SPI2 auto isolates gedit header buttons and grants only the reviewed document',
  isolated(editImage),
  async (t) => {
    const previewed = await preview(t, editImage, 'gedit', 'document')
    const { name, title, sample, guard } = previewed.view.documentProposal
    assert.deepEqual([name, title, sample], ['desktop_set_document', 'Document', 'A2m Sample'])
    const { header } = guard
    assert.deepEqual(guard, { fields: [], statusLines: 1, sample: 'A2m Sample\nLine 2', header })
    assert.equal(header.title, 'Untitled Document 1 - gedit')
    assert.equal(header.caption, 'Untitled Document 1')
    // Both Menu buttons must be accounted for even though neither is a unique action.
    assert.deepEqual(
      header.buttons.map((c) => c.label),
      ['Minimize', 'Maximize', 'Close', 'Save', 'Menu', 'Open', 'Menu'],
    )
    assert.equal(new Set(header.buttons.map((c) => JSON.stringify(c.path))).size, 7)

    await verifyGuardedDocument(previewed, {
      title: (value, title) => (value ? '*' : '') + title,
      samples: ['Grove 15\n测试\nCafé', '第二版 🦆\nRésumé 9'],
    })
  },
)

test(
  'AT-SPI2 auto allows only the GNOME Text Editor draft and verifies its changing title',
  isolated(panelsImage),
  async (t) => {
    const previewed = await preview(t, panelsImage, 'gnome-text-editor', 'document')
    const { name, title, sample, guard } = previewed.view.documentProposal
    assert.deepEqual(
      [name, title, sample],
      ['desktop_set_new_document_document', 'New Document › Document', 'A2m Sample'],
    )
    const { header } = guard
    assert.deepEqual(guard, { fields: [], statusLines: 1, sample: 'A2m Sample\nLine 2', header })
    assert.equal(header.title, 'New Document (Draft) - Text Editor')
    assert.equal(header.caption, 'New Document')
    assert.deepEqual(
      header.buttons.map((c) => c.label),
      ['New Tab', 'Document Properties', 'Minimize', 'Maximize', 'Close'],
    )
    assert.ok(header.buttons.every((c) => c.disabled))
    await verifyGuardedDocument(previewed, {
      title: (value, title) =>
        value ? value.replace(/^#/, '').replaceAll('\n', ' ') + ' (Draft) - Text Editor' : title,
      invalid: ['', ' Blank', 'A'.repeat(101), 'A\n\nB', '#f1'],
      samples: ['清晨 Café 8\nRiver 5\n三四', '391', '0', '#097dca'],
    })
  },
)

async function verifyGuardedDocument(previewed, options) {
  const { view, open, target, out } = previewed
  const { name, sample, title, guard } = view.documentProposal
  const { header } = guard
  const grant = { ...open, confirmEdit: true }
  const trial = {
    ...grant,
    out,
    autoDocument: true,
    approveDocument: view.identity.approval,
    confirmTrials: true,
  }
  for (const change of [
    { confirmTrials: false },
    { allowTool: [name, 'desktop_press_close'] },
    { approveDocument: hash('changed header') },
  ]) {
    await assert.rejects(
      createLive('desktop', target, { ...trial, ...change }),
      /DESKTOP_(?:AUTO_SCOPE|DOCUMENT_APPROVAL)/,
    )
    await assert.rejects(readdir(out), { code: 'ENOENT' })
  }
  const service = await createLive('desktop', target, trial)
  assert.deepEqual(service.actions, ['desktop_read', name])
  const { trials, documentEvidence: evidence } = documentProof(service.identity, name)
  assert.deepEqual(
    trials.map((c) => [c.name, c.sample]),
    [[name, sample]],
  )
  assert.deepEqual(evidence.guard, guard)
  assert.equal(evidence.repeats, 2)
  assert.deepEqual(evidence.status, { header: true })
  const altered = structuredClone(service.identity)
  altered.documentEvidence.guard.header.buttons[3].label = 'Another action'
  assert.throws(() => documentProof(altered, name), /DESKTOP_DOCUMENT_PROOF/)
  await assert.rejects(withLive(out, service.pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)

  const body = (value) => ({
    title: options.title(value, header.title),
    text: '',
    controls: [{ kind: 'multiline', label: title, tool: name, value }],
  })
  const read = (client) => call(client, 'desktop_read', {})
  await withLive(out, service.pin, grant, async (client, manifest) => {
    assert.deepEqual(manifest.source.selected, [name])
    assert.equal(manifest.source.guardDocument, true)
    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map((c) => c.name),
      ['desktop_read', name],
    )
    assert.deepEqual(await read(client), body(''))
    for (const value of options.invalid ?? []) {
      await assert.rejects(call(client, name, { value }))
      assert.deepEqual(await read(client), body(''))
    }
    for (const value of options.samples) {
      assert.deepEqual(await call(client, name, { value }), { applied: true, ...body(value) })
      assert.deepEqual(await read(client), body(value))
    }
  })
  await withLive(out, service.pin, grant, async (client) => {
    assert.deepEqual(await read(client), body(''))
  })
}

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
