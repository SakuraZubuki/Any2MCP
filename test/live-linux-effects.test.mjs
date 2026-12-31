import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'
import { hash } from '../dist/live/local.js'

const enabled = process.env.ANY2MCP_ATSPI_TEST === '1'
const uri = 'live://session/export/txt'
const larger = 'View › Zoom In'
const smaller = 'View › Zoom Out'
const normal = 'View › Normal Size'
const select = 'Edit › Select All'
const titleCase = 'Edit › Change Case › Title Case'
const joinLines = 'Edit › Format › Join Lines'

for (const { app, linuxImage, menu, field, kind, approved, paths, rounds, invalid } of [
  {
    app: 'gucharmap',
    linuxImage: process.env.ANY2MCP_ATSPI_FORMS_IMAGE,
    menu: ['View'],
    field: 'Font Size',
    kind: 'range',
    approved: [smaller, normal, 'Font Size', larger],
    // Normal Size always resets the field to the same value.
    paths: [[larger], [smaller]],
    rounds: [
      [
        [larger, '32', '38.0'],
        [smaller, '17', '14.0'],
      ],
      [
        [smaller, '29', '24.0'],
        [larger, '45', '53.0'],
      ],
    ],
    invalid: ['4', '401', '12.5'],
  },
  {
    app: 'geany',
    linuxImage: process.env.ANY2MCP_ATSPI_FORMS_IMAGE,
    menu: ['Edit'],
    field: 'Document',
    kind: 'multiline',
    approved: [select, joinLines, 'Document'],
    paths: [[select, joinLines]],
    rounds: [
      [[joinLines, 'north\nlake\nstation', 'north lake station']],
      [[joinLines, '甲\n乙\n丙', '甲 乙 丙']],
    ],
    invalid: ['a'.repeat(513)],
  },
  {
    app: 'pluma',
    linuxImage: process.env.ANY2MCP_ATSPI_IMAGE,
    menu: ['Edit'],
    field: 'Document',
    kind: 'multiline',
    approved: [titleCase, 'Document', select],
    // A full selection is a prerequisite, never an exported transformation.
    paths: [[select, titleCase]],
    rounds: [
      [[titleCase, 'new day', 'New Day']],
      [[titleCase, 'south river park', 'South River Park']],
    ],
    invalid: ['a'.repeat(513)],
  },
]) {
  test(
    'AT-SPI2 discovers repeatable field effects in ' + app + ' without examples',
    { skip: !enabled || !linuxImage, timeout: 480000 },
    async (t) => {
      assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
      const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-effects-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const target = '/usr/bin/' + app
      const open = { confirmOpen: true, linuxImage }
      const preview = await createLive('desktop', target, {
        ...open,
        menu,
        out: join(root, 'preview'),
      })
      assert.deepEqual(preview.actions, ['desktop_read'])
      assert.equal(preview.edit, false)
      assert.equal(preview.identity.backend, 'atspi')
      assert.equal(preview.identity.image, linuxImage)
      const names = new Map(
        approved.map((title) => {
          const matches = preview.identity.candidates.filter((c) => c.title === title)
          assert.equal(matches.length, 1, title)
          const [{ name, control }] = matches
          assert.equal(control.kind, title === field ? kind : 'menu')
          return [title, name]
        }),
      )
      const allowTool = [...names.values()]
      assert.equal(new Set(allowTool).size, approved.length)
      const grant = { ...open, confirmEdit: true }
      const out = join(root, 'service')
      const options = {
        ...grant,
        out,
        menu,
        allowTool,
        approveVisible: preview.identity.approval,
        discoverEffects: true,
        confirmTrials: true,
      }
      await assert.rejects(
        createLive('desktop', target, { ...options, confirmTrials: false }),
        /DESKTOP_EFFECT_SCOPE/,
      )
      await assert.rejects(readdir(out), { code: 'ENOENT' })
      const report = await createLive('desktop', target, options)
      assert.equal(report.identity.approval, preview.identity.approval)
      const { operations } = report.identity.effects
      assert.equal(operations.length, paths.length)
      const learned = new Map()
      for (const path of paths) {
        const command = path.at(-1)
        const op = operations.find((o) => o.plan.steps.at(-1).tool === names.get(command))
        assert.ok(op, command)
        assert.match(op.name, /^desktop_effect_[a-z0-9_]+$/)
        assert.equal(op.channel, names.get(field))
        assert.deepEqual(
          op.plan.steps.map((s) => s.tool),
          [field, ...path].map((title) => names.get(title)),
        )
        learned.set(command, op)
      }
      const published = ['desktop_read', ...operations.map((op) => op.name)].sort()
      assert.deepEqual(report.actions.slice().sort(), published)
      await assert.rejects(
        withLive(out, report.pin, open, async () => {}),
        /LIVE_CONFIRM_EDIT/,
      )

      for (const round of rounds) {
        await withLive(out, report.pin, grant, async (client) => {
          const { tools } = await client.listTools()
          assert.deepEqual(tools.map((tool) => tool.name).sort(), published)
          for (const op of operations) {
            const tool = tools.find((tool) => tool.name === op.name)
            const direction =
              kind === 'range' ? (op === learned.get(larger) ? 'increase' : 'decrease') : undefined
            assert.equal(op.direction, direction)
            assert.equal(tool._meta?.['any2mcp/observed-direction'], direction)
            const schema = tool.inputSchema
            assert.deepEqual(schema.required, ['value'])
            assert.deepEqual(Object.keys(schema.properties), ['value'])
            assert.equal(schema.properties.value.type, 'string')
            assert.equal(schema.additionalProperties, false)
          }
          for (const name of allowTool) await assert.rejects(call(client, name, {}), /not found/)
          const read = () => call(client, 'desktop_read', {})
          const initial = await read()
          assert.equal(initial.text, '')
          assert.equal(initial.document, undefined)
          await assert.rejects(client.readResource({ uri }))
          for (const [command, value, expected] of round) {
            const { name, plan } = learned.get(command)
            const result = await call(client, name, { value })
            assert.equal(result.applied, true)
            assert.equal(result.verification, 'repeat')
            assert.equal(result.states.length, plan.steps.length + 1)
            for (const digest of result.states) assert.match(digest, /^[0-9a-f]{64}$/)
            assert.equal(result.text, expected)
            const current = await read()
            assert.equal(current.text, expected)
            assert.equal(current.controls[0].value, expected)
            assert.deepEqual(
              current.controls
                .map((c) => c.tool)
                .filter(Boolean)
                .sort(),
              published.filter((s) => s !== 'desktop_read'),
            )
            assert.deepEqual(current.document, {
              uri,
              bytes: Buffer.byteLength(expected),
              sha256: hash(expected),
            })
            for (const args of [
              { value: '' },
              { value: 8 },
              { value, command },
              ...invalid.map((v) => ({ value: v })),
            ])
              await assert.rejects(call(client, name, args))
            assert.deepEqual(await read(), current)
            const { contents } = await client.readResource({ uri })
            assert.equal(contents.length, 1)
            assert.equal(contents[0].uri, uri)
            assert.equal(contents[0].mimeType, 'text/plain')
            assert.equal(contents[0].blob, Buffer.from(expected).toString('base64'))
          }
        })
      }
    },
  )
}
