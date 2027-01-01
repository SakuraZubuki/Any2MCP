import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { composeDesktop, createLive, withLive } from '../dist/live/index.js'
import { hash } from '../dist/live/local.js'

const linuxImage = process.env.ANY2MCP_ATSPI_FORMS_IMAGE
const stepperImage = process.env.ANY2MCP_ATSPI_STEPPER_IMAGE
const qtImage = process.env.ANY2MCP_ATSPI_QT_IMAGE
const read = 'desktop_read'
const writer = 'desktop_set_document'
const uri = 'live://session/export/txt'

async function service(root, app, image, mode, approve) {
  const target = '/usr/bin/' + app
  const dir = join(root, app)
  const open = { linuxImage: image, confirmOpen: true }
  const view = await createLive('desktop', target, { ...open, ...mode, out: dir + '-preview' })
  assert.deepEqual(view.actions, [read])
  assert.equal(view.identity.image, image)
  const result = await createLive('desktop', target, {
    ...open,
    ...approve(view),
    confirmEdit: true,
    confirmTrials: true,
    out: dir,
  })
  return { ...result, dir }
}

function checkSchema({ properties, required, additionalProperties }) {
  const keys = ['bold', 'font_size', 'italic']
  assert.deepEqual(Object.keys(properties).sort(), keys)
  assert.deepEqual(required.slice().sort(), keys)
  assert.equal(additionalProperties, false)
  assert.equal(properties.bold.type, 'boolean')
  assert.equal(properties.italic.type, 'boolean')
  const size = properties.font_size
  assert.deepEqual([size.type, size.minimum, size.maximum], ['integer', 5, 400])
}

for (const [editor, withLinuxImage, statusLines] of [
  ['Mousepad', stepperImage, 0],
  ['FeatherPad', qtImage, 1],
  ['Geany', stepperImage, 2],
]) {
  const skip = process.env.ANY2MCP_ATSPI_TEST !== '1' || !linuxImage || !withLinuxImage
  test(
    `AT-SPI2 discovers a Gucharmap to ${editor} settings report without a model or recordings`,
    { skip, timeout: 360000 },
    async (t) => {
      for (const id of [linuxImage, withLinuxImage]) assert.match(id, /^sha256:[a-f0-9]{64}$/)
      const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-state-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const first = await service(root, 'gucharmap', linuxImage, { auto: true }, (view) => {
        assert.deepEqual(view.discovery, { mode: 'settings', menus: [] })
        assert.deepEqual(view.settingsProposal.controls.map((c) => c.title).sort(), [
          'Bold',
          'Font Size',
          'Italic',
        ])
        return { discoverSettings: true, approveSettings: view.settingsProposal.approval }
      })
      const second = await service(
        root,
        editor.toLowerCase(),
        withLinuxImage,
        { autoDocument: true },
        (view) => {
          assert.deepEqual(view.discovery, { mode: 'document', menus: [] })
          assert.equal(view.documentProposal.name, writer)
          if (statusLines) {
            assert.deepEqual(view.documentProposal.guard, {
              fields: [{ name: 'desktop_set_text', title: 'Text' }],
              statusLines,
              sample: 'A2m Sample\nLine 2',
            })
            return { autoDocument: true, approveDocument: view.identity.approval }
          }
          assert.equal(view.documentProposal.guard, undefined)
          return { approveVisible: view.identity.approval, allowTool: [writer] }
        },
      )
      assert.deepEqual(second.actions, [read, writer])
      if (statusLines) {
        const edit = { linuxImage: withLinuxImage, confirmOpen: true, confirmEdit: true }
        await withLive(second.dir, second.pin, edit, async (client) => {
          const { tools } = await client.listTools()
          assert.deepEqual(tools.map((c) => c.name).sort(), [read, writer])
          const blank = await call(client, read, {})
          assert.equal(blank.text, '')
          assert.deepEqual(blank.controls, [
            { kind: 'multiline', label: 'Document', tool: writer, value: '' },
          ])
        })
      }
      const settings = first.identity.settingsProposal.controls
      const sources = {
        pin: first.pin,
        with: second.dir,
        withPin: second.pin,
        linuxImage,
        withLinuxImage,
        discoverState: true,
      }
      const preview = await composeDesktop(first.dir, sources)
      const { name, mode } = preview.plan
      assert.equal(mode, 'state')
      assert.equal(preview.plan.first, settings[0].tool)
      assert.equal(preview.plan.second, writer)
      assert.ok(!first.actions.includes(name) && !second.actions.includes(name))
      assert.match(preview.approval, /^[a-f0-9]{64}$/)
      checkSchema(preview.inputSchema)
      const samples = preview.samples.map((s) => s.input)
      assert.equal(samples.length, 2)
      assert.notDeepEqual(samples[0], samples[1])
      for (const { bold, italic, font_size } of samples) {
        assert.equal(typeof bold, 'boolean')
        assert.equal(typeof italic, 'boolean')
        assert.ok(Number.isInteger(font_size) && font_size >= 5 && font_size <= 400)
      }
      await assert.rejects(
        composeDesktop(first.dir, { ...sources, demo: first.dir, check: second.dir }),
        /DESKTOP_COMPOSE_SCOPE/,
      )
      const out = join(root, 'report')
      const grant = {
        linuxImage,
        withLinuxImage,
        confirmOpen: true,
        confirmEdit: true,
        confirmShare: true,
      }
      const options = {
        ...sources,
        ...grant,
        confirmTrials: true,
        approvePlan: preview.approval,
        out,
      }
      for (const change of [
        { approvePlan: first.pin },
        { confirmTrials: false },
        { confirmShare: false },
        { confirmEdit: false },
        { confirmOpen: false },
        { withLinuxImage: undefined },
      ]) {
        await assert.rejects(composeDesktop(first.dir, { ...options, ...change }))
        await assert.rejects(readdir(out), { code: 'ENOENT' })
      }

      const { actions, pin } = await composeDesktop(first.dir, options)
      const exposed = [read, name].sort()
      assert.deepEqual(actions.slice().sort(), exposed)
      for (const key of ['confirmShare', 'linuxImage', 'withLinuxImage'])
        await assert.rejects(
          withLive(out, pin, { ...grant, [key]: undefined }, assert.fail),
          key === 'confirmShare' ? /LIVE_CONFIRM_SHARE/ : /DESKTOP_IMAGE_GRANT/,
        )
      await withLive(out, pin, grant, async (client) => {
        const { tools } = await client.listTools()
        assert.deepEqual(tools.map((tool) => tool.name).sort(), exposed)
        checkSchema(tools.find((tool) => tool.name === name).inputSchema)
        const current = () => call(client, read, {})
        const initial = await current()
        assert.equal(initial.text, '')
        assert.deepEqual(initial.controls.map((c) => c.tool).filter(Boolean), [name])
        const next = { bold: true, italic: false, font_size: 34 }
        for (const invalid of [
          { bold: 'true' },
          { italic: undefined },
          { font_size: 4 },
          { font_size: 401 },
          { font_size: 34.5 },
          { value: 'override' },
        ])
          await assert.rejects(call(client, name, { ...next, ...invalid }))
        assert.deepEqual(await current(), initial)
        await assert.rejects(client.readResource({ uri }))
        for (const input of [next, { bold: false, italic: true, font_size: 27 }]) {
          for (const sample of samples) assert.notDeepEqual(input, sample)
          // Use the original window order, including the bridge's decimal rendering.
          const expected = {
            Bold: 'Bold=' + input.bold,
            Italic: 'Italic=' + input.italic,
            'Font Size': 'Font Size=' + input.font_size + '.0',
          }
          const text = settings.map((c) => expected[c.title]).join('\n')
          const { applied, ...result } = await call(client, name, input)
          assert.equal(applied, true)
          assert.deepEqual(await current(), result)
          assert.equal(result.text, text)
          assert.deepEqual(
            result.controls.map((c) => c.kind),
            ['result', 'operation'],
          )
          assert.equal(result.controls[0].value, text)
          assert.equal(result.controls[1].tool, name)
          assert.equal(result.verification, 'chain')
          assert.equal(result.handoffSha256, hash(text))
          assert.deepEqual(result.document, {
            uri,
            bytes: Buffer.byteLength(text),
            sha256: hash(text),
          })
          const { contents } = await client.readResource({ uri })
          assert.equal(contents.length, 1)
          assert.equal(contents[0].uri, uri)
          assert.equal(contents[0].mimeType, 'text/plain')
          assert.equal(contents[0].blob, Buffer.from(text).toString('base64'))
        }
      })
      await withLive(out, pin, grant, async (client) => {
        assert.equal((await call(client, read, {})).text, '')
        await assert.rejects(client.readResource({ uri }))
      })
    },
  )
}
