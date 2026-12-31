import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { analyzeApplication } from '../dist/live/application.js'
import { createLive, withLive, loadLive } from '../dist/live/index.js'
import { readBack } from '../dist/live/cli.js'
import { simulate } from './live-model-peer.mjs'

const grant = { confirmOpen: true, confirmTrials: true }
const code = '/Applications/Visual Studio Code.app'
const writer = process.env.ANY2MCP_NATIVE_OFFICE_APP
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'a2m-app-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
test('declarations never publish an untested app, even when an unrelated bundle claims a known name', async (t) => {
  const dir = await folder(t),
    target = join(dir, 'Example.app'),
    out = join(dir, 'server')
  await mkdir(join(target, 'Contents'), { recursive: true })
  await writeFile(
    join(target, 'Contents/Info.plist'),
    `<plist version="1.0"><dict>
 <key>CFBundleIdentifier</key><string>com.microsoft.VSCode</string>
 <key>CFBundleVersion</key><string>1.151.0</string>
 <key>CFBundleExecutable</key><string>Code</string>
 </dict></plist>`,
  )
  const info = await analyzeApplication(target)
  assert.deepEqual(info.verified, [])
  assert.equal(info.provider, null)
  assert.equal(info.next, 'live-desktop')
  await assert.rejects(createLive('native', target, { out }), /LIVE_CONFIRM_OPEN/)
  await assert.rejects(
    createLive('native', target, { out, confirmOpen: true }),
    /LIVE_CONFIRM_TRIALS/,
  )
  await assert.rejects(
    createLive('native', target, { out, ...grant, confirmEdit: true }),
    /LIVE_NATIVE_UNAVAILABLE/,
  )
  assert.deepEqual(await readdir(dir), ['Example.app'])
})

test('a model cannot change a complete user-supplied JSON object on the way to its editor', async (t) => {
  const text = '{"ship":{"boxes":17}}'
  const name = 'first_lsp_json_format'
  const inputSchema = {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  }
  const step = (text) => ({ tool: name, input: { text } })
  const f = await simulate(
    t,
    [{ text: JSON.stringify(JSON.parse(text), null, 2) }],
    [step(text.replace('17', '1')), step(text), { answer: 'done' }],
    [{ name, inputSchema }],
  )
  await f.run('Format this JSON ' + text)
  assert.deepEqual(f.calls, [step(text)])
  assert.deepEqual(inputSchema.properties.text, { type: 'string' })
})
test(
  'only selected VS Code operations are trialled and exposed over stdio',
  { skip: process.env.ANY2MCP_NATIVE_CODE_TEST !== '1' },
  async (t) => {
    const dir = await folder(t),
      out = join(dir, 'server')
    const report = await createLive('native', code, { ...grant, out, only: ['lsp_json_format'] })
    assert.equal(report.edit, false)
    assert.deepEqual(report.actions, ['native_read', 'lsp_json_format'])
    assert.deepEqual(report.identity.verified, ['lsp_json_format'])
    await withLive(out, report.pin, grant, async (client) => {
      for (const text of ['{"route":"上海"}', '{"team":{"size":7}}']) {
        const r = await client.callTool({ name: 'lsp_json_format', arguments: { text } })
        assert.equal(r.structuredContent.text, JSON.stringify(JSON.parse(text), null, 2))
        assert.deepEqual(
          (await client.callTool({ name: 'native_read', arguments: {} })).structuredContent.last,
          r.structuredContent,
        )
      }
    })
  },
)
test(
  'Writer exports stay on one connection and readback verifies bytes and scope',
  { skip: !writer },
  async (t) => {
    const dir = await folder(t),
      out = join(dir, 'server')
    await assert.rejects(createLive('native', writer, { out, ...grant }), /LIVE_CONFIRM_EDIT/)
    const options = { out, ...grant, confirmEdit: true, only: ['export_odt'] }
    await assert.rejects(
      createLive('native', writer, { ...options, only: ['export_png'] }),
      /LIVE_SCOPE/,
    )
    const report = await createLive('native', writer, options)
    assert.deepEqual(report.actions, ['native_read', 'export_odt'])
    await assert.rejects(loadLive(out, report.pin, grant), /LIVE_CONFIRM_EDIT/)
    const uri = 'live://session/export/odt'
    await withLive(out, report.pin, options, async (client) => {
      assert.deepEqual(
        (await client.listResources()).resources.map((r) => r.uri),
        [uri],
      )
      await assert.rejects(client.readResource({ uri }))
      const call = (arguments_) => client.callTool({ name: 'export_odt', arguments: arguments_ })
      assert.ok((await call({ text: 'Title', path: 'personal.txt' })).isError)
      const first = await call({ text: '第一份' })
      const second = await call({ text: 'North pier\n第二份' })
      assert.notEqual(first.structuredContent.sha256, second.structuredContent.sha256)
      assert.equal(second.structuredContent.verified, 'text')
      assert.ok((await call({ text: 'https://example.invalid' })).isError)
      const view = await readBack(dir, { client, kind: 'native' })
      assert.equal(view.artifacts.length, 1)
      const bytes = await readFile(join(dir, 'result.odt'))
      assert.equal(
        createHash('sha256').update(bytes).digest('hex'),
        second.structuredContent.sha256,
      )
    })
    await withLive(out, report.pin, options, async (client) => {
      const view = await client.callTool({ name: 'native_read', arguments: {} })
      assert.deepEqual(view.structuredContent.artifacts, [])
      assert.equal(view.structuredContent.last, null)
      await assert.rejects(client.readResource({ uri }))
    })
  },
)
