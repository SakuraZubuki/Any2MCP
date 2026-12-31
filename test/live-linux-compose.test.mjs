import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { operate } from '../dist/live/cli.js'
import { composeDesktop, createLive, withLive } from '../dist/live/index.js'
import { hash } from '../dist/live/local.js'
import { simulate } from './live-model-peer.mjs'

const formsImage = process.env.ANY2MCP_ATSPI_FORMS_IMAGE
const calculatorImage = process.env.ANY2MCP_ATSPI_IMAGE
const skip = process.env.ANY2MCP_ATSPI_TEST !== '1' || !formsImage
const confirmations = { confirmOpen: true, confirmEdit: true, confirmShare: true }
const uri = 'live://session/export/txt'
const rgb = (red, green, blue) => ({ red, green, blue })

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-compose-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function service(root, linuxImage, app, kind, titles) {
  assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
  const target = '/usr/bin/' + app
  const options = {
    linuxImage,
    confirmOpen: true,
    discoverOperations: true,
    menu: kind === 'editor' ? ['Edit'] : undefined,
  }
  const preview = await createLive('desktop', target, {
    ...options,
    out: join(root, app + '-preview'),
  })
  assert.deepEqual(preview.actions, ['desktop_read'])
  assert.equal(preview.edit, false)
  assert.equal(preview.identity.backend, 'atspi')
  assert.equal(preview.identity.image, linuxImage)
  const { operationProposal: proposal } = preview
  assert.equal(proposal.kind, kind)
  assert.match(proposal.approval, /^[a-f0-9]{64}$/)
  assert.deepEqual(proposal.controls.map((c) => c.title).sort(), titles.sort())
  for (const { name, title } of proposal.controls)
    assert.equal(preview.identity.candidates.find((c) => c.name === name)?.title, title)
  const dir = join(root, app)
  const report = await createLive('desktop', target, {
    ...options,
    confirmEdit: true,
    confirmTrials: true,
    approveOperations: proposal.approval,
    out: dir,
  })
  assert.equal(report.identity.approval, preview.identity.approval)
  assert.deepEqual(report.identity.operationProposal, proposal)
  return { dir, pin: report.pin }
}

const colorService = (root) =>
  service(root, formsImage, 'gcolor3', 'rgb', ['Red:', 'Green:', 'Blue:'])

async function checkOutput(client, name, input, handoff, text) {
  const result = await call(client, name, input)
  assert.equal(result.applied, true)
  for (const view of [result, await call(client, 'desktop_read', {})]) {
    assert.equal(view.handoffSha256, hash(handoff))
    assert.equal(view.verification, 'chain')
    assert.match(view.traceSha256, /^[0-9a-f]{64}$/)
    assert.equal(view.text, text)
    assert.deepEqual(view.document, { uri, sha256: hash(text), bytes: Buffer.byteLength(text) })
  }
  const { contents } = await client.readResource({ uri })
  assert.equal(contents.length, 1)
  assert.equal(contents[0].uri, uri)
  assert.equal(contents[0].mimeType, 'text/plain')
  assert.equal(contents[0].blob, Buffer.from(text).toString('base64'))
}

async function changed(file, change, check) {
  const before = await readFile(file, 'utf8')
  const data = JSON.parse(before)
  change(data)
  try {
    await writeFile(file, JSON.stringify(data))
    await check()
  } finally {
    await writeFile(file, before)
  }
}

test(
  'AT-SPI2 composes a verified Gcolor3 to Pluma handoff into a standalone MCP operation',
  { skip, timeout: 600000 },
  async (t) => {
    const root = await temporary(t)
    const first = 'first_desktop_rgb_to_hex'
    const second = 'second_desktop_uppercase'
    const grant = { ...confirmations, linuxImage: formsImage }
    const color = await colorService(root)
    const editor = await service(root, formsImage, 'pluma', 'editor', [
      'Document',
      'Edit › Select All',
      'Edit › Change Case › All Upper Case',
      'Edit › Change Case › All Lower Case',
      'Edit › Change Case › Invert Case',
    ])
    const sources = {
      pin: color.pin,
      with: editor.dir,
      withPin: editor.pin,
      linuxImage: formsImage,
    }
    const demo = join(root, 'demo'),
      check = join(root, 'check')
    const samples = [
      [demo, rgb('9', '125', '202'), '#097dca'],
      [check, rgb('41', '168', '123'), '#29a87b'],
    ]
    // Use only the loopback planner from simulate. Both peers, their UI
    // actions and independent file exports are real. End the planner with
    // this subtest so neither composition nor the new service can use it.
    await t.test('record two independent, checked sessions', async (recording) => {
      const decisions = samples.map(([, input]) => ({ first, second, input }))
      const { port, requests } = await simulate(recording, [], decisions, [])
      for (const [out, input, hex] of samples) {
        const session = await operate(color.dir, {
          ...sources,
          ...grant,
          endpoint: 'http://127.0.0.1:' + port,
          model: 'test',
          goal:
            'Convert RGB ' +
            Object.values(input).join(', ') +
            ' to hex, then uppercase it in the editor.',
          maxSteps: '2',
          pipeResult: true,
          out,
        })
        assert.deepEqual(
          session.steps.map((s) => [s.tool, s.input]),
          [
            [first, input],
            [second, { value: hex }],
          ],
        )
        assert.equal(session.binding.handoffSha256, hash(hex))
        assert.equal(session.answer, hex.toUpperCase())
        assert.equal(await readFile(join(out, 'desktop.txt'), 'utf8'), hex)
        assert.equal(await readFile(join(out, 'other-desktop.txt'), 'utf8'), hex.toUpperCase())
      }
      assert.equal(requests.length, 2)
      assert.doesNotMatch(JSON.stringify(requests), /#097dca|#29a87b/i)
    })

    const options = { ...sources, demo, check }
    const preview = await composeDesktop(color.dir, options)
    assert.match(preview.approval, /^[a-f0-9]{64}$/)
    const { name } = preview.plan
    assert.equal(preview.plan.first, 'desktop_rgb_to_hex')
    assert.equal(preview.plan.second, 'desktop_uppercase')
    assert.notEqual(name, preview.plan.first)
    assert.notEqual(name, preview.plan.second)
    const out = join(root, 'combined')
    const approved = {
      ...options,
      ...grant,
      approvePlan: preview.approval,
      confirmTrials: true,
      out,
    }
    for (const invalid of [
      { approvePlan: color.pin },
      { confirmTrials: false },
      { confirmShare: false },
      { confirmEdit: false },
      { confirmOpen: false },
    ]) {
      await assert.rejects(composeDesktop(color.dir, { ...approved, ...invalid }))
      await assert.rejects(readdir(out), { code: 'ENOENT' })
    }
    await assert.rejects(composeDesktop(color.dir, { ...options, check: demo }))
    for (const change of [
      (s) => (s.binding.handoffSha256 = hash('changed')),
      (s) => (s.steps[1].input.value = '#ffffff'),
      // Inverting case happens to give the same answer on a lowercase
      // hex string, but the two sessions must agree on the actual command.
      (s) => (s.steps[1].tool = 'second_desktop_invert_case'),
    ])
      await changed(join(check, 'session.json'), change, () =>
        assert.rejects(composeDesktop(color.dir, options)),
      )
    // The files and both outputs still agree, but this sequence of intermediate
    // views never happened. Neither an old approval nor a fresh one may publish it.
    await changed(
      join(check, 'session.json'),
      (s) => (s.steps[0].output.states[1] = hash('other window')),
      async () => {
        const proposal = await composeDesktop(color.dir, options)
        assert.notEqual(preview.approval, proposal.approval)
        await assert.rejects(composeDesktop(color.dir, approved), /DESKTOP_COMPOSE_APPROVAL/)
        await assert.rejects(
          composeDesktop(color.dir, { ...approved, approvePlan: proposal.approval }),
          /DESKTOP_COMPOSE_REPLAY/,
        )
        await assert.rejects(readdir(out), { code: 'ENOENT' })
      },
    )
    const report = await composeDesktop(color.dir, approved)
    for (const file of ['live.json', 'report.json', 'mcp.json']) {
      const content = await readFile(join(out, file), 'utf8')
      assert.doesNotMatch(content, /#097dca|#29a87b|Convert RGB|session\.json/i)
    }
    const expected = ['desktop_read', name].sort()
    assert.deepEqual(report.actions.slice().sort(), expected)
    await Promise.all([demo, check].map((dir) => rm(dir, { recursive: true })))
    for (const missing of [
      { confirmShare: false },
      { confirmOpen: false },
      { confirmEdit: false },
      { linuxImage: undefined },
    ])
      await assert.rejects(withLive(out, report.pin, { ...grant, ...missing }, async () => {}))
    const run = (cb) => withLive(out, report.pin, grant, cb)
    await changed(
      join(editor.dir, 'live.json'),
      (data) => (data.identity.approval = hash('changed')),
      () => assert.rejects(run((client) => call(client, 'desktop_read', {}))),
    )
    await run(async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((tool) => tool.name).sort(), expected)
      const schema = tools.find((t) => t.name === name).inputSchema
      assert.deepEqual(schema.required.slice().sort(), ['blue', 'green', 'red'])
      const read = () => call(client, 'desktop_read', {})
      const empty = await read()
      assert.equal(empty.text, '')
      assert.deepEqual(empty.controls.map((c) => c.tool).filter(Boolean), [name])
      await assert.rejects(call(client, name, { ...rgb('1', '2', '3'), value: 'override' }))
      assert.deepEqual(await read(), empty)
      await assert.rejects(client.readResource({ uri }))
      for (const tool of [
        first,
        second,
        preview.plan.first,
        preview.plan.second,
        'desktop_invert_case',
      ])
        await assert.rejects(call(client, tool, {}), /not found/)
      for (const [input, hex] of [
        [rgb('16', '144', '230'), '#1090e6'],
        [rgb('221', '112', '68'), '#dd7044'],
      ])
        await checkOutput(client, name, input, hex, hex.toUpperCase())
    })
  },
)

test(
  'AT-SPI2 binds Galculator to only the red input of Gcolor3 in a second approved image',
  { skip: skip || !calculatorImage || calculatorImage === formsImage, timeout: 720000 },
  async (t) => {
    const root = await temporary(t)
    const images = { linuxImage: calculatorImage, withLinuxImage: formsImage }
    const grant = { ...images, ...confirmations }
    const calculator = await service(root, calculatorImage, 'galculator', 'keypad', [
      ...'0123456789+-*/=',
    ])
    const color = await colorService(root)
    const sources = { ...images, pin: calculator.pin, with: color.dir, withPin: color.pin }
    const demo = join(root, 'demo'),
      check = join(root, 'check')
    const first = 'first_desktop_add',
      second = 'second_desktop_rgb_to_hex'
    const samples = [
      [demo, { left: '28', right: '47' }, '75', '92', '203', '#4b5ccb'],
      [check, { left: '44', right: '93' }, '137', '237', '51', '#89ed33'],
    ]
    await t.test('vary both operands and both independent color channels', async (recording) => {
      const decisions = samples.map(([, input, , green, blue]) => ({
        first,
        second,
        input,
        secondInput: rgb('$result', green, blue),
      }))
      const { port, requests } = await simulate(recording, [], decisions, [])
      for (const [out, input, red, green, blue, hex] of samples) {
        const session = await operate(calculator.dir, {
          ...sources,
          ...confirmations,
          out,
          pipeResult: true,
          maxSteps: '2',
          model: 'test',
          endpoint: 'http://127.0.0.1:' + port,
          goal: `Add ${input.left} and ${input.right}. Use the result as red with green ${green} and blue ${blue} to get hex.`,
        })
        assert.equal(session.binding.target.field, 'red')
        assert.equal(session.binding.handoffSha256, hash(red))
        assert.deepEqual(
          session.steps.map((s) => [s.tool, s.input]),
          [
            [first, input],
            [second, rgb(red, green, blue)],
          ],
        )
        assert.equal(session.answer, hex)
        assert.equal(await readFile(join(out, 'desktop.txt'), 'utf8'), red)
        assert.equal(await readFile(join(out, 'other-desktop.txt'), 'utf8'), hex)
      }
      assert.equal(requests.length, 2)
    })

    const options = { ...sources, demo, check }
    const preview = await composeDesktop(calculator.dir, options)
    const { name } = preview.plan
    assert.equal(preview.plan.first, 'desktop_add')
    assert.equal(preview.plan.second, 'desktop_rgb_to_hex')
    await assert.rejects(composeDesktop(calculator.dir, { ...options, withLinuxImage: undefined }))
    await changed(
      join(check, 'session.json'),
      (s) => (s.binding.target.field = 'green'),
      () => assert.rejects(composeDesktop(calculator.dir, options)),
    )
    const out = join(root, 'combined')
    const report = await composeDesktop(calculator.dir, {
      ...options,
      ...confirmations,
      approvePlan: preview.approval,
      confirmTrials: true,
      out,
    })
    for (const missing of [
      { linuxImage: undefined },
      { withLinuxImage: undefined },
      { confirmShare: false },
      { linuxImage: formsImage, withLinuxImage: calculatorImage },
    ])
      await assert.rejects(withLive(out, report.pin, { ...grant, ...missing }, async () => {}))

    await withLive(out, report.pin, grant, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((tool) => tool.name).sort(), ['desktop_read', name].sort())
      const schema = tools.find((tool) => tool.name === name).inputSchema
      const keys = ['left', 'right', 'then_blue', 'then_green']
      assert.deepEqual(Object.keys(schema.properties).sort(), keys)
      assert.deepEqual(schema.required.slice().sort(), keys)
      assert.equal(schema.additionalProperties, false)
      for (const key of keys) assert.equal(schema.properties[key].type, 'string')
      const next = { left: '32', right: '77', then_green: '18', then_blue: '147' }
      for (const override of [
        { red: '10' },
        { then_red: '10' },
        { then_blue: 147 },
        { then_blue: '256' },
        { then_green: undefined },
      ])
        await assert.rejects(call(client, name, { ...next, ...override }))
      assert.equal((await call(client, 'desktop_read', {})).text, '')
      await checkOutput(client, name, next, '109', '#6d1293')
      await checkOutput(
        client,
        name,
        {
          left: '121',
          right: '102',
          then_green: '164',
          then_blue: '9',
        },
        '223',
        '#dfa409',
      )
    })
  },
)
