import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { call } from '../dist/client.js'
import { composeDesktop, createLive, withLive } from '../dist/live/index.js'
import { prepareComposition } from '../dist/live/desktop-compose.js'
import { hash } from '../dist/live/local.js'

const gtk = process.env.ANY2MCP_ATSPI_IMAGE
const qt = process.env.ANY2MCP_ATSPI_QT_IMAGE
const forms = process.env.ANY2MCP_ATSPI_FORMS_IMAGE
const step = process.env.ANY2MCP_ATSPI_STEPPER_IMAGE
const trial = { confirmOpen: true, confirmEdit: true, confirmTrials: true }
const read = 'desktop_read'
const uri = 'live://session/export/txt'

async function generate(root, app, linuxImage, document = false) {
  const target = '/usr/bin/' + app
  const view = await createLive('desktop', target, {
    out: join(root, app + '-preview'),
    linuxImage,
    confirmOpen: true,
    ...(document ? { autoDocument: true } : { auto: true }),
  })
  assert.deepEqual(view.actions, [read])
  const opts = { ...trial, linuxImage }
  const dir = join(root, app)
  async function approve() {
    if (document)
      return view.documentProposal.guard
        ? { autoDocument: true, approveDocument: view.identity.approval }
        : { approveVisible: view.identity.approval, allowTool: [view.documentProposal.name] }
    if (view.discovery.mode === 'operations')
      return {
        discoverOperations: true,
        menu: view.discovery.menus,
        approveOperations: view.operationProposal.approval,
      }
    assert.equal(view.discovery.mode, 'fields')
    const probe = join(root, 'probes')
    const report = await createLive('desktop', target, {
      ...opts,
      discoverFields: true,
      approveFields: view.fieldProposal.approval,
      out: probe,
    })
    return {
      applySuggestions: join(probe, 'report.json'),
      approveSuggestions: report.suggestions.approval,
    }
  }
  const result = await createLive('desktop', target, { ...opts, ...(await approve()), out: dir })
  return { ...result, dir }
}

test('automatic result discovery rejects incompatible flags before reading either service', async () => {
  for (const flags of [
    { discoverState: true },
    { demo: 'x' },
    { check: 'x' },
    { discoverResult: false },
  ]) {
    await assert.rejects(
      composeDesktop('/missing', { discoverResult: true, ...flags }),
      /DESKTOP_COMPOSE_SCOPE/,
    )
  }
})
const colors = [
  [{ red: '9', green: '125', blue: '202' }, '#097dca'],
  [{ red: '41', green: '168', blue: '123' }, '#29a87b'],
]
const rgb = 'desktop_form_color_name_from_blue_green_red'
for (const [left, right, linuxImage, withLinuxImage, tool, cases, transform] of [
  [
    'pluma',
    'featherpad',
    gtk,
    qt,
    'desktop_uppercase',
    [
      [{ value: 'Desk 71\nCafé 树' }, 'DESK 71\nCAFÉ 树'],
      [{ value: 'South\nGate 8\n北' }, 'SOUTH\nGATE 8\n北'],
    ],
  ],
  [
    'galculator',
    'geany',
    gtk,
    step,
    'desktop_multiply',
    [
      [{ left: '17', right: '23' }, '391'],
      [{ left: '26', right: '13' }, '338'],
    ],
  ],
  ['gcolor3', 'mousepad', forms, step, rgb, colors],
  ['gcolor3', 'pluma', forms, gtk, rgb, colors, 'desktop_uppercase'],
]) {
  const skip = process.env.ANY2MCP_ATSPI_TEST !== '1' || !linuxImage || !withLinuxImage
  const writer = transform ?? 'desktop_set_document'
  test(
    'AT-SPI2 discovers a result transfer from ' +
      left +
      ' to ' +
      right +
      (transform ? ' uppercase' : '') +
      ' without recordings',
    { skip, timeout: 480000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'any2mcp-transfer-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const first = await generate(root, left, linuxImage)
      const second = await generate(root, right, withLinuxImage, !transform)
      const options = {
        pin: first.pin,
        with: second.dir,
        withPin: second.pin,
        linuxImage,
        withLinuxImage,
        discoverResult: true,
      }
      const { choices } = await composeDesktop(first.dir, options)
      const targets = second.actions.slice(1)
      if (transform)
        assert.deepEqual([...targets].sort(), [
          'desktop_invert_case',
          'desktop_lowercase',
          'desktop_uppercase',
        ])
      assert.deepEqual(
        choices.map(({ plan }) => [plan.first, plan.second]),
        first.actions.slice(1).flatMap((source) => targets.map((target) => [source, target])),
      )
      assert.ok(choices.length > 1)
      assert.equal(new Set(choices.map((c) => c.approval)).size, choices.length)
      for (const c of choices) {
        assert.equal(c.binding.to, 'second.' + c.plan.second + '.value')
        if (transform) assert.ok(c.transform.description.length > 0)
      }
      const choice = choices.find((c) => c.plan.first === tool && c.plan.second === writer)
      const {
        plan: { name },
        samples,
        approval,
        inputSchema,
      } = choice
      assert.equal(samples.length, 2)
      assert.notDeepEqual(samples[0].input, samples[1].input)
      assert.notEqual(samples[0].outputSha256, samples[1].outputSha256)
      assert.deepEqual(Object.keys(inputSchema.properties).sort(), Object.keys(cases[0][0]).sort())
      // Reading a preview must never capture permission to calibrate on later mutation.
      const prepared = await prepareComposition(first.dir, options)
      const grant = {
        confirmOpen: true,
        confirmEdit: true,
        confirmShare: true,
        linuxImage,
        withLinuxImage,
      }
      const out = join(root, 'published')
      const publish = { ...options, ...grant, confirmTrials: true, out, approvePlan: approval }
      Object.assign(options, publish)
      await assert.rejects(prepared.learn(), /COMPOSE_SCOPE/)
      for (const change of [
        { approvePlan: first.pin },
        { approvePlan: hash(approval) },
        { confirmOpen: false },
        { confirmEdit: false },
        { confirmTrials: false },
        { confirmShare: false },
        { withLinuxImage: undefined },
      ]) {
        await assert.rejects(composeDesktop(first.dir, { ...publish, ...change }))
        await assert.rejects(readdir(out), { code: 'ENOENT' })
      }
      const service = await composeDesktop(first.dir, publish)
      assert.deepEqual(service.actions, [read, name])
      assert.equal(service.identity.approval, approval)
      assert.deepEqual(service.identity.binding, choice.binding)
      if (transform) assert.equal(service.identity.plan.transform.approval, approval)
      for (const [key, i] of [
        ['demo', 0],
        ['check', 1],
      ]) {
        assert.equal(service.identity[key].handoffSha256, samples[i].outputSha256)
        if (transform) {
          const color = ['#bf8040', '#8040bf'][i]
          assert.equal(samples[i].outputSha256, hash(color))
          assert.equal(service.identity[key].outputSha256, hash(color.toUpperCase()))
        } else assert.equal(service.identity[key].outputSha256, samples[i].outputSha256)
      }
      await assert.rejects(
        withLive(out, service.pin, { ...grant, confirmShare: false }, assert.fail),
        /LIVE_CONFIRM_SHARE/,
      )
      await withLive(out, service.pin, grant, async (client) => {
        const { tools } = await client.listTools()
        assert.deepEqual(tools.map((t) => t.name).sort(), [read, name].sort())
        const initial = await call(client, read, {})
        assert.equal(initial.text, '')
        const unused = choices.find((c) =>
          transform ? c.plan.first === tool && c.plan.second !== writer : c.plan.first !== tool,
        )
        await assert.rejects(call(client, unused.plan.name, unused.samples[0].input), /not found/)
        await assert.rejects(call(client, name, { ...cases[0][0], then_value: 'override' }))
        if (transform)
          await assert.rejects(call(client, name, { ...cases[0][0], value: 'override' }))
        assert.deepEqual(await call(client, read, {}), initial)
        for (const [input, handoff] of cases) {
          const text = transform ? handoff.toUpperCase() : handoff
          for (const sample of samples) assert.notDeepEqual(sample.input, input)
          const { applied, ...view } = await call(client, name, input)
          assert.equal(applied, true)
          assert.deepEqual(await call(client, read, {}), view)
          assert.equal(view.text, text)
          assert.equal(view.handoffSha256, hash(handoff))
          assert.equal(view.document.sha256, hash(text))
          const { contents } = await client.readResource({ uri })
          assert.equal(contents[0].blob, Buffer.from(text).toString('base64'))
        }
      })
      await withLive(out, service.pin, grant, async (client) => {
        assert.equal((await call(client, read, {})).text, '')
        await assert.rejects(client.readResource({ uri }))
      })
    },
  )
}
