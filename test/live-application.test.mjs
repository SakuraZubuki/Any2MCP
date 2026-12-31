import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, cp, mkdtemp, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { analyzeApplication } from '../dist/live/application.js'
import { createLive, withLive, loadLive, reviewNative, liveRuntime } from '../dist/live/index.js'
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

test(
  'a scoped renewal retests the remaining editor service without widening the approved operations',
  { skip: process.env.ANY2MCP_NATIVE_CODE_TEST !== '1' },
  async (t) => {
    const dir = await folder(t)
    const out = join(dir, 'old')
    const app = join(dir, 'Copy.app')
    const base = 'Contents/Resources/app'
    const root = join(app, base)
    await mkdir(join(root, 'extensions'), { recursive: true })
    for (const name of ['Contents/Info.plist', base + '/package.json', base + '/product.json'])
      await copyFile(join(code, name), join(app, name))
    for (const lang of ['css', 'json']) {
      const name = lang + '-language-features'
      const from = join(code, base, 'extensions', name)
      const to = join(root, 'extensions', name)
      await mkdir(to)
      await copyFile(join(from, 'package.json'), join(to, 'package.json'))
      await cp(join(from, 'server'), join(to, 'server'), { recursive: true })
    }
    const profile = await analyzeApplication(app)
    assert.equal(profile.provider, 'lsp')
    assert.equal(profile.candidates.length, 6)
    const old = await createLive('native', app, {
      ...grant,
      out,
      expect: profile.sourceDigest,
      only: ['lsp_json_format', 'lsp_css_symbols'],
    })
    const options = { ...grant, pin: old.pin }
    const original = await readFile(join(out, 'live.json'), 'utf8')
    await assert.rejects(reviewNative(out, app, { ...options, pin: '0'.repeat(64) }), /LIVE_PIN/)
    await assert.rejects(
      reviewNative(out, app, { ...options, confirmTrials: false }),
      /LIVE_CONFIRM_TRIALS/,
    )
    await assert.rejects(
      reviewNative(out, '/System/Applications/TextEdit.app', options),
      /LIVE_NATIVE_BUNDLE/,
    )
    await assert.rejects(reviewNative(out, app, { ...options, out }), /LIVE_DESTINATION_EXISTS/)
    const first = await reviewNative(out, app, options)
    assert.deepEqual(first.unchanged, ['lsp_css_symbols', 'lsp_json_format'])
    assert.equal(first.reviewRequired, false)
    assert.equal(first.service, null)
    assert.equal(first.untried.length, 4)
    // Simulate removal of an extension in a private copy, never modify the real app.
    await rm(join(root, 'extensions/css-language-features'), { recursive: true })
    const fresh = join(dir, 'new')
    await assert.rejects(liveRuntime(out, old.pin, grant), /LIVE_CHANGED/)
    await assert.rejects(
      createLive('native', app, { ...grant, out: fresh, expect: profile.sourceDigest }),
      /LIVE_CHANGED/,
    )
    await assert.rejects(reviewNative(out, app, { ...options, out: fresh }), /LIVE_NATIVE_EXPECT/)
    const second = await reviewNative(out, app, options)
    assert.equal(second.sourceChanged, true)
    assert.equal(second.reviewRequired, true)
    assert.deepEqual(second.removed, ['lsp_css_symbols'])
    assert.deepEqual(second.unchanged, ['lsp_json_format'])
    assert.deepEqual(second.failed, [])
    assert.ok(!second.untried.includes('lsp_json_format'))
    const result = await reviewNative(out, app, {
      ...options,
      out: fresh,
      expect: second.sourceDigest,
    })
    assert.deepEqual(result.service.actions, ['native_read', 'lsp_json_format'])
    assert.notEqual(result.service.pin, old.pin)
    assert.equal(await readFile(join(out, 'live.json'), 'utf8'), original)
    await withLive(fresh, result.service.pin, grant, async (client) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        result.service.actions,
      )
      const response = await client.callTool({
        name: 'lsp_json_format',
        arguments: { text: '{"x":123}' },
      })
      assert.equal(response.structuredContent.text, JSON.stringify({ x: 123 }, null, 2))
    })
    // The old engine stored no per-action witnesses. It can be reviewed but never executed or auto-promoted.
    const prior = JSON.parse(original)
    prior.engine = '0.35.0'
    delete prior.identity.witnesses
    delete prior.identity.sourceDigest
    const pin = createHash('sha256').update(JSON.stringify(prior)).digest('hex')
    await writeFile(join(out, 'live.json'), JSON.stringify(prior))
    await assert.rejects(loadLive(out, pin, grant), /LIVE_PIN/)
    const legacy = await reviewNative(out, app, {
      ...options,
      pin,
      expect: second.sourceDigest,
      out: join(dir, 'legacy'),
    })
    assert.equal(legacy.service, null)
    assert.ok(legacy.changed[0].reasons.includes('witnessMissing'))
    assert.ok(!(await readdir(dir)).includes('legacy'))
  },
)

test(
  'Calc over stdio rejects nonliteral cells and persists only checked artifacts',
  { skip: !writer },
  async (t) => {
    const dir = await folder(t)
    const out = join(dir, 'service')
    const options = { ...grant, confirmEdit: true, out, only: ['export_xlsx', 'export_ods'] }
    const report = await createLive('native', writer, options)
    assert.deepEqual(report.actions, ['native_read', 'export_ods', 'export_xlsx'])
    await assert.rejects(
      reviewNative(out, writer, { ...grant, pin: report.pin }),
      /LIVE_CONFIRM_EDIT/,
    )
    await withLive(out, report.pin, options, async (client) => {
      const rows = [
        ['代码', '站点', '备注'],
        ['0003', '西门', '初检'],
        ['0023', '东门', ''],
      ]
      for (const name of options.only) {
        const run = (rows) => client.callTool({ name, arguments: { rows } })
        for (const bad of [['=1+1', 'A'], ['x', 'https://example.org'], ['A']])
          assert.ok((await run([bad])).isError)
        const r = await run(rows)
        assert.equal(r.structuredContent.verified, 'cells')
        assert.equal(r.structuredContent.columnCount, 3)
        assert.equal(r.structuredContent.rowCount, 3)
      }
      const final = await readBack(dir, { client, kind: 'native' })
      assert.equal(final.artifacts.length, 2)
      for (const item of final.artifacts) {
        const bytes = await readFile(join(dir, 'result.' + item.extension))
        assert.equal(item.sha256, createHash('sha256').update(bytes).digest('hex'))
      }
    })
  },
)
