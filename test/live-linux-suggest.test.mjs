import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'

const linuxImage = process.env.ANY2MCP_ATSPI_FORMS_IMAGE
const port = process.env.ANY2MCP_ATSPI_MODEL_PORT
const app = '/usr/bin/gucharmap'
const suggestEffects = '将当前字号放大一级'
const model = 'local-operator'
const open = { confirmOpen: true, linuxImage }

test('effect suggestions require a local model and cannot grant trials or preselect a menu', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-effect-scope-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = {
    out: join(root, 'preview'),
    endpoint: 'http://127.0.0.1:1',
    model,
    suggestEffects,
    confirmOpen: true,
  }
  for (const extra of [
    { suggestEffects: undefined },
    { menus: true },
    { menu: ['View'] },
    { allowTool: ['desktop_set_font_size'] },
    { allowControl: ['Label'] },
    { only: ['desktop_read'] },
    { approveVisible: '0'.repeat(64) },
    { confirmEdit: true },
    { confirmTrials: true },
    { learnText: true },
    { discoverText: true },
    { discoverEffects: true },
    { discoverOperations: true },
    { approveOperations: '0'.repeat(64) },
    { approveTask: '0'.repeat(64) },
    { learnTask: 'unopened.json' },
    { discoverTask: 'unopened.json' },
  ])
    await assert.rejects(
      createLive('desktop', app, { ...options, ...extra }),
      /DESKTOP_EFFECT_SCOPE/,
    )
  await assert.rejects(createLive('web', app, options), /DESKTOP_EFFECT_SCOPE/)
  await assert.rejects(
    createLive('desktop', app, { ...options, confirmOpen: false }),
    /LIVE_CONFIRM_OPEN/,
  )
  await assert.rejects(
    createLive('desktop', app, { ...options, endpoint: 'http://localhost:80' }),
    /LIVE_AGENT_ENDPOINT/,
  )
  await assert.rejects(
    createLive('desktop', app, { ...options, model: undefined }),
    /LIVE_AGENT_OPTIONS/,
  )
  assert.deepEqual(await readdir(root), [])
})

async function mockPlanner(t) {
  const requests = []
  const server = createServer(async (req, res) => {
    const body = await json(req)
    const info = JSON.parse(body.messages.at(-1).content)
    requests.push(info)
    const id = (items, label) => items.find((item) => item.label === label)?.id
    const result = info.menus
      ? { menu: id(info.menus, 'View') }
      : {
          field: id(info.fields, 'Font Size'),
          helper: 'none',
          command: id(info.commands, 'View › Zoom In'),
        }
    const content = JSON.stringify(result)
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
  })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { endpoint: 'http://127.0.0.1:' + server.address().port, requests }
}

for (const actual of [false, true]) {
  test(
    'AT-SPI2 suggests a single menu for a goal and exports only the tested transformation (' +
      (actual ? 'local model' : 'simulated planner') +
      ')',
    {
      skip: process.env.ANY2MCP_ATSPI_TEST !== '1' || !linuxImage || (actual && !port),
      timeout: 240000,
    },
    async (t) => {
      assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
      const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-suggest-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const preview = join(root, 'preview')
      const out = join(root, 'service')
      const mock = actual ? undefined : await mockPlanner(t)
      const endpoint = mock?.endpoint ?? 'http://127.0.0.1:' + port
      const report = await createLive('desktop', app, {
        ...open,
        out: preview,
        endpoint,
        model,
        suggestEffects,
      })
      assert.equal(report.edit, false)
      assert.deepEqual(report.actions, ['desktop_read'])
      assert.deepEqual(report.identity.trials, [])
      const { menu, controls } = report.effectProposal
      // Never try a different action even when a real model is used.
      assert.equal(menu, 'View')
      assert.deepEqual(
        controls.map((c) => c.title),
        ['Font Size', 'View › Zoom In'],
      )
      for (const { name, title } of controls)
        assert.equal(report.identity.candidates.find((c) => c.name === name)?.title, title)
      if (mock) {
        assert.equal(mock.requests.length, 2)
        const [first, second] = mock.requests
        assert.ok(first.menus.some((m) => m.label === menu))
        assert.ok(first.commands.every((c) => c.kind === 'press'))
        assert.equal(second.menus, undefined)
        assert.ok(second.commands.every((c) => c.label.startsWith('View › ')))
        assert.doesNotMatch(JSON.stringify(mock.requests), /"value"|desktop_|\/usr\/bin|sha256:/)
      }
      for (const file of ['report.json', 'live.json', 'mcp.json']) {
        const data = await readFile(join(preview, file), 'utf8')
        for (const text of [suggestEffects, model, endpoint]) assert.ok(!data.includes(text))
        if (file !== 'report.json') assert.ok(!data.includes('effectProposal'))
      }

      const grant = { ...open, confirmEdit: true }
      const options = {
        ...grant,
        out,
        discoverEffects: true,
        confirmTrials: true,
        menu: [menu],
        allowTool: controls.map((c) => c.name),
        approveVisible: report.identity.approval,
      }
      await assert.rejects(createLive('desktop', app, { ...options, menu: [] }), /DESKTOP_APPROVAL/)
      const service = await createLive('desktop', app, options)
      const tool = 'desktop_effect_menu_view_zoom_in'
      assert.deepEqual(service.actions.slice().sort(), [tool, 'desktop_read'])
      await withLive(out, service.pin, grant, async (client) => {
        for (const [value, expected] of [
          ['32', '38.0'],
          ['45', '53.0'],
        ]) {
          const result = await call(client, tool, { value })
          assert.equal(result.verification, 'repeat')
          assert.equal(result.text, expected)
          assert.equal((await call(client, 'desktop_read', {})).text, expected)
        }
      })
      if (mock) assert.equal(mock.requests.length, 2)
    },
  )
}
