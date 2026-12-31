import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getSource, readCode, mounted } from '../dist/live/local.js'
import { loadLive, createLive, liveRuntime } from '../dist/live/index.js'
import { connected } from '../dist/live/combine.js'
import { todoFiles, pinned } from '../examples/live/todo.mjs'
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-service-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return (file) => join(dir, file)
}
const grant = { confirmOpen: true, confirmEdit: true }
test('local page reopens exactly the declared files and rejects edits before rendering', async (t) => {
  const p = await folder(t)
  await writeFile(p('index.html'), '<html></html>')
  await writeFile(p('app.js'), '0')
  await writeFile(p('other.js'), '1')
  await symlink(p('other.js'), p('link.js'))
  for (const assets of [['../other.js'], ['app.js', 'app.js'], ['link.js']])
    await assert.rejects(getSource('web', p('index.html'), assets), /LIVE_ASSETS/)
  const page = await getSource('web', p('index.html'), ['app.js'])
  await mounted(page, async (url) => {
    assert.equal(await (await fetch(url + 'app.js')).text(), '0')
    assert.equal((await fetch(url + 'other.js')).status, 404)
    assert.equal((await fetch(url + 'app.js', { method: 'POST' })).status, 404)
  })
  await writeFile(p('app.js'), '2')
  await assert.rejects(
    mounted(page, async () => assert.fail()),
    /LIVE_CHANGED/,
  )
})
test('missing sharing consent is rejected before opening either app', async () => {
  for (const opts of [
    { with: 'dir', withPin: 'pin' },
    { with: 'dir', confirmShare: true },
    { confirmShare: true },
  ]) {
    await assert.rejects(
      connected('missing', { ...grant, ...opts, pin: 'abc' }, () => assert.fail()),
      /LIVE_CONFIRM_SHARE/,
    )
  }
})
test('scratch documents are bounded and do not overwrite prior publications', async (t) => {
  const p = await folder(t)
  const path = p('source.txt')
  for (const text of ['a\rb', '\0', 'z'.repeat(4097)]) {
    await writeFile(path, text)
    await assert.rejects(readCode(path), /LIVE_TEXT/)
  }
  await assert.rejects(createLive('code', path, { ...grant, out: path }), /LIVE_DESTINATION_EXISTS/)
})
test(
  'the model can independently discover only the scoped actions across two generated servers',
  {
    skip: process.env.ANY2MCP_TODOMVC_TEST !== '1' || process.env.ANY2MCP_EDITOR_TEST !== '1',
    timeout: 150000,
  },
  async (t) => {
    const p = await folder(t)
    const file = p('start.txt')
    await writeFile(file, 'Follow up\nCheck edits')
    const code = p('code')
    const a = await createLive('code', file, { confirmOpen: true, out: code })
    assert.deepEqual(a.actions, ['code_read'])
    const root = '.any2mcp/todomvc'
    await todoFiles(root)
    const web = p('board')
    const b = await createLive('web', root + '/index.html', {
      ...grant,
      out: web,
      asset: Object.keys(pinned).filter((f) => f !== 'index.html'),
      only: ['web_add'],
    })
    const o = { ...grant, pin: b.pin, with: code, withPin: a.pin, confirmShare: true }
    await assert.rejects(
      connected(web, { ...o, withPin: '0'.repeat(64) }, () => assert.fail()),
      /LIVE_PIN/,
    )
    await assert.rejects(
      connected(web, { ...o, with: web, withPin: b.pin }, () => assert.fail()),
      /LIVE_DUPLICATE_APPLICATION/,
    )
    await connected(web, o, async (peer) => {
      assert.deepEqual((await peer.listTools()).tools.map((t) => t.name).sort(), [
        'code_read',
        'web_add',
        'web_read',
      ])
      const { lines } = (await peer.callTool({ name: 'code_read', arguments: {} }))
        .structuredContent
      const result = await peer.callTool({ name: 'web_add', arguments: { text: lines[1] } })
      assert.deepEqual(result.structuredContent.items, [{ text: 'Check edits', completed: false }])
      await assert.rejects(peer.callTool({ name: 'code_uppercase', arguments: {} }), /LIVE_SCOPE/)
    })
    await writeFile(file, 'File changed')
    await assert.rejects(liveRuntime(code, a.pin, grant), /LIVE_CHANGED/)
    const spec = JSON.parse(await readFile(join(web, 'live.json'), 'utf8'))
    spec.edit = false
    await writeFile(join(web, 'live.json'), JSON.stringify(spec))
    await assert.rejects(loadLive(web, b.pin, grant), /LIVE_PIN/)
  },
)
