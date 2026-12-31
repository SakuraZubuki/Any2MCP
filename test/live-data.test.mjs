import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, liveRuntime, withLive } from '../dist/live/index.js'
import { todoFiles } from '../examples/live/todo.mjs'

const edit = { confirmOpen: true, confirmEdit: true }
const store = { ...edit, confirmStore: true }
const read = (client) => call(client, 'web_read', {})
const receive = (client, value) => call(client, 'web_set_receipt', { value })

// The app itself saves every edit and renders the stored business record.
// Both learning probes and real calls exercise the same visible controls.
const receipts = `<!doctype html><meta charset="utf-8"><title>Receiving</title>
  <label>Receipt<input type="text"></label><button type="button">Stamp</button>
  <p></p><script>
    const field = document.querySelector('input')
    function render() {
      const item = JSON.parse(localStorage.getItem('delivery') || 'null')
      field.value = item ? item.receipt : ''
      document.querySelector('p').textContent = item ? 'Received ' + item.receipt : 'No deliveries'
    }
    function save(receipt) {
      localStorage.setItem('delivery', JSON.stringify({ receipt }))
      render()
    }
    field.oninput = () => save(field.value)
    document.querySelector('button').onclick = () => save('Stamped')
    render()
  </script>`

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-live-data-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function publish(t, html, grant, options = {}) {
  const dir = await folder(t)
  const entry = join(dir, 'app.html'),
    out = join(dir, 'service')
  await writeFile(entry, html)
  const report = await createLive('explore', entry, { out, ...grant, ...options })
  const config = JSON.parse(await readFile(join(out, 'mcp.json'), 'utf8'))
  const [server] = Object.values(config.mcpServers)
  assert.equal(server.args.includes('--confirm-store'), !!grant.confirmStore)
  assert.equal(!!report.store, !!grant.confirmStore)
  return { entry, out, report, connect: (run) => withLive(out, report.pin, grant, run) }
}

function receipt(state, expected) {
  const input = state.controls.find((c) => c.label === 'Receipt')
  assert.equal(input.value, expected)
  assert.ok(state.text.includes(expected ? 'Received ' + expected : 'No deliveries'))
}

test('only explicitly approved local HTML applications with edits can request persistent data', async (t) => {
  const dir = await folder(t)
  const entry = join(dir, 'app.html')
  await writeFile(entry, receipts)
  for (const [family, target, grant] of [
    ['code', entry, store],
    ['desktop', entry, store],
    ['web', 'http://127.0.0.1:1/app.html', store],
    ['explore', 'http://127.0.0.1:1/app.html', store],
    ['explore', entry, { ...store, confirmEdit: false }],
  ]) {
    await assert.rejects(
      createLive(family, target, { out: join(dir, 'unused'), ...grant }),
      /LIVE_STORE_TARGET/,
    )
  }
})

test(
  'stored edits survive independent stdio clients, with per-connection grants and no stale replacement',
  { timeout: 120000 },
  async (t) => {
    const app = await publish(t, receipts, store, { only: ['web_set_receipt'] })
    assert.equal(app.report.store, true)
    assert.deepEqual(app.report.actions, ['web_read', 'web_set_receipt'])
    for (const [grant, error] of [
      [edit, /LIVE_CONFIRM_STORE/],
      [{ ...store, confirmEdit: false }, /LIVE_CONFIRM_EDIT/],
    ]) {
      await assert.rejects(
        withLive(app.out, app.report.pin, grant, () => assert.fail()),
        error,
      )
    }

    const first = 'Parcel-' + randomUUID(),
      next = '新批次-' + randomUUID()
    await app.connect(async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((tool) => tool.name).sort(), ['web_read', 'web_set_receipt'])
      const initial = await read(client)
      receipt(initial, '')
      assert.deepEqual(initial.appData, { revision: 0 })
      assert.equal(initial.controls.find((c) => c.label === 'Stamp').tool, undefined)
      assert.equal(
        (await client.callTool({ name: 'web_press_stamp', arguments: {} })).isError,
        true,
      )
      const preview = await client.readResource({ uri: 'live://session/view' })
      assert.equal(preview.contents[0].mimeType, 'image/png')
      assert.deepEqual(await read(client), initial)
      const saved = await receive(client, first)
      assert.equal(saved.applied, true)
      receipt(saved, first)
      assert.deepEqual(saved.appData, { revision: 1, changed: true })
      // Re-entering the existing value must not produce another data revision.
      assert.equal((await receive(client, first)).applied, false)
      assert.deepEqual((await read(client)).appData, { revision: 1 })
    })

    const reader = JSON.parse(await readFile(join(app.out, 'read-only.mcp.json'), 'utf8'))
    const [config] = Object.values(reader.mcpServers)
    assert.ok(config.args.includes('--read-only'))
    assert.ok(!config.args.includes('--confirm-edit'))
    await withLive(
      app.out,
      app.report.pin,
      { confirmOpen: true, confirmStore: true, readOnly: true },
      async (client) => {
        assert.deepEqual(
          (await client.listTools()).tools.map((t) => t.name),
          ['web_read'],
        )
        const page = await read(client)
        receipt(page, first)
        assert.equal(
          page.controls.some((c) => c.tool),
          false,
        )
        assert.equal(
          (await client.callTool({ name: 'web_set_receipt', arguments: { value: 'No' } })).isError,
          true,
        )
        assert.equal((await read(client)).appData.revision, 1)
      },
    )
    // The two actual MCP server processes start from the same persisted copy.
    // Establish both reads before the winning edit, with no timing assumptions.
    await app.connect(async (writer) => {
      const baseline = await read(writer)
      receipt(baseline, first)
      assert.deepEqual(baseline.appData, { revision: 1 })
      await app.connect(async (stale) => {
        assert.deepEqual(await read(stale), baseline)
        const saved = await receive(writer, next)
        receipt(saved, next)
        assert.deepEqual(saved.appData, { revision: 2, changed: true })
        await assert.rejects(receive(stale, 'Outdated-' + randomUUID()), /LIVE_WEB_DATA_CONFLICT/)
      })
    })

    await writeFile(app.entry, receipts + '<!-- changed source -->')
    await assert.rejects(liveRuntime(app.out, app.report.pin, store), /LIVE_CHANGED/)
    await writeFile(app.entry, receipts)
    await app.connect(async (client) => {
      const current = await read(client)
      receipt(current, next)
      assert.deepEqual(current.appData, { revision: 2 })
    })
    const file = join(app.out, 'data.json')
    const content = await readFile(file, 'utf8')
    assert.ok(content.includes(next))
    await writeFile(file, content.replaceAll(next, 'wrong revision'))
    await assert.rejects(liveRuntime(app.out, app.report.pin, store), /LIVE_WEB_DATA_INVALID/)
    await rm(file)
    await assert.rejects(liveRuntime(app.out, app.report.pin, store), /LIVE_WEB_DATA_INVALID/)
  },
)

test(
  'ordinary sessions discard the same application’s localStorage by default',
  { timeout: 60000 },
  async (t) => {
    const app = await publish(t, receipts, edit)
    assert.ok(app.report.actions.includes('web_press_stamp'))
    await app.connect(async (client) => {
      receipt(await read(client), '')
      const value = 'Temporary-' + randomUUID()
      receipt(await receive(client, value), value)
      receipt(await read(client), value)
    })
    await app.connect(async (client) => receipt(await read(client), ''))
  },
)

// Create the only button once the initial read has finished. The visible
// result changes only when the browser reports the write transaction complete.
const bins = `<!doctype html><meta charset="utf-8"><title>Stock desk</title>
  <p></p><script>
    const request = indexedDB.open('stock', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('bins', { keyPath: 'name' })
    request.onsuccess = () => {
      const db = request.result
      const lookup = db.transaction('bins').objectStore('bins').get('North')
      lookup.onsuccess = () => {
        let units = lookup.result ? lookup.result.units : 0
        const show = () => { document.querySelector('p').textContent = 'North units ' + units }
        const button = document.createElement('button')
        button.textContent = 'Receive'
        button.type = 'button'
        button.onclick = () => {
          const tx = db.transaction('bins','readwrite')
          tx.objectStore('bins').put({ name: 'North', units: units + 2 })
          tx.oncomplete = () => { units += 2; show() }
        }
        document.body.append(button)
        show()
      }
    }
  </script>`

test(
  'IndexedDB records load in a new application session without persisting generated samples',
  { timeout: 60000 },
  async (t) => {
    const app = await publish(t, bins, store)
    await app.connect(async (client) => {
      const initial = await read(client)
      assert.match(initial.text, /North units 0/)
      assert.equal(initial.appData.revision, 0)
      const result = await call(client, 'web_press_receive', {})
      assert.match(result.text, /North units 2/)
      assert.deepEqual(result.appData, { revision: 1, changed: true })
    })
    await app.connect(async (client) => {
      const current = await read(client)
      assert.match(current.text, /North units 2/)
      assert.deepEqual(current.appData, { revision: 1 })
    })
  },
)

test(
  'pinned TodoMVC retains the exact task and completion state in a second stdio session',
  { timeout: 120000, skip: process.env.ANY2MCP_TODOMVC_TEST !== '1' },
  async (t) => {
    const dir = await folder(t)
    // Read only the existing hash-checked cache. No download or profile access.
    const files = await todoFiles('.any2mcp/todomvc', false)
    const asset = []
    for (const [path, data] of files) {
      const name = path.slice(1)
      const file = join(dir, name)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, data)
      if (name !== 'index.html') asset.push(name)
    }
    const out = join(dir, 'service')
    const report = await createLive('web', join(dir, 'index.html'), {
      ...store,
      out,
      asset,
      only: ['web_add', 'web_complete'],
    })
    const text = 'Check print ' + randomUUID()
    await withLive(out, report.pin, store, async (client) => {
      assert.deepEqual((await read(client)).items, [])
      await call(client, 'web_add', { text })
      await call(client, 'web_complete', { text })
    })
    await withLive(out, report.pin, store, async (client) => {
      const list = await read(client)
      assert.deepEqual(list.items, [{ text, completed: true }])
      assert.equal(list.appData.revision, 2)
    })
  },
)
