import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLive, withLive } from '../dist/live/index.js'
import { createHash } from 'node:crypto'
import { openWeb } from '../dist/live/web.js'

// An independent, button-only board. New entries appear first. Its filter
// order, checked-state representation, structure and labels differ from TodoMVC.
const layout = `<!doctype html><meta charset="utf-8">
  <header><label>清单内容 <input type="search"></label><button>放入篮子</button></header>
  <main role="list"></main>
  <nav><button>已装箱</button><button>整张清单</button><button>待装箱</button></nav>`
const script = `
  const field=document.querySelector('input'), list=document.querySelector('main')
  let mode=1
  const items=[]
  function draw(){
    list.replaceChildren()
    for(const i of items){
      if(mode===0&&!i.done||mode===2&&i.done) continue
      const entry=document.createElement('div'), toggle=document.createElement('button'), name=document.createElement('strong')
      entry.setAttribute('role','listitem')
      toggle.setAttribute('role','checkbox')
      toggle.setAttribute('aria-checked',String(i.done))
      toggle.setAttribute('aria-label','装箱状态')
      toggle.onclick=()=>{i.done=!i.done;draw()}
      name.textContent=i.text
      entry.append(name,toggle)
      list.append(entry)
    }
  }
  document.querySelector('header button').onclick=()=>{
    if(!field.value)return
    items.unshift({text:field.value,done:false})
    field.value=''
    draw()
  }
  document.querySelectorAll('nav button').forEach((b,i)=>b.onclick=()=>{mode=i;draw()})
`
const resources = () => ({
  '/kit/index.html':
    layout + '<link rel="stylesheet" href="./skin.css"><script src="assets/list.js"></script>',
  '/kit/skin.css': '[role="checkbox"]{width:30px;height:30px}',
  '/kit/assets/list.js': script,
})

async function serve(t, files, path = '/kit/index.html') {
  const requests = []
  const server = createServer((req, res) => {
    requests.push({
      path: req.url,
      method: req.method,
      cookie: req.headers.cookie,
      auth: req.headers.authorization,
    })
    const data = files[req.url]
    if (!data) return res.writeHead(404).end()
    res.setHeader(
      'content-type',
      req.url.endsWith('.css')
        ? 'text/css'
        : req.url.endsWith('.js')
          ? 'text/javascript; charset=utf-8'
          : 'text/html',
    )
    res.end(data)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port + path
  const close = () => {
    if (server.listening) {
      server.close()
      server.closeAllConnections()
    }
  }
  t.after(close)
  return { url, requests, close }
}
function caller(t, app) {
  t.after(app.close)
  return (name, input = {}) => app.tools.find((tool) => tool.name === name).run(input)
}
const empty = { view: 'all', count: 0, activeCount: 0, completedCount: 0, items: [] }

test(
  'live web learns button-only, reversed, non-English controls and works after the static server stops',
  { timeout: 45000 },
  async (t) => {
    const site = await serve(t, resources())
    const app = await openWeb(site.url, false)
    const call = caller(t, app)
    assert.deepEqual(app.identity.actions, [
      'web_read',
      'web_add',
      'web_complete',
      'web_reopen',
      'web_filter',
    ])
    assert.doesNotMatch(
      JSON.stringify(app.identity),
      /清单|Check |localhost|127\.0\.0\.1|kit\/|assets|list\.js/,
    )
    for (const key of ['domDigest', 'resourceDigest', 'actionDigest'])
      assert.match(app.identity[key], /^[0-9a-f]{64}$/)
    assert.deepEqual(
      app.tools.filter((t) => !t.mutates).map((t) => t.name),
      ['web_read'],
    )
    assert.deepEqual(
      site.requests,
      Object.keys(resources()).map((path) => ({
        path,
        method: 'GET',
        cookie: undefined,
        auth: undefined,
      })),
    )
    site.close()
    assert.deepEqual(await call('web_read'), empty)
    await assert.rejects(call('web_filter', { view: 'completed' }), /LIVE_WEB_EMPTY/)
    const a = { text: '纸张 <A4> & 配件' },
      b = { text: '茶具 🫖' }
    const one = { ...a, completed: false },
      two = { ...b, completed: false }
    const [, last] = await Promise.all([call('web_add', a), call('web_add', b)])
    assert.deepEqual(last, {
      view: 'all',
      count: 2,
      activeCount: 2,
      completedCount: 0,
      items: [two, one],
    })
    await assert.rejects(call('web_add', a), /LIVE_WEB_DUPLICATE/)
    await assert.rejects(call('web_complete', { text: '纸张' }), /LIVE_WEB_MISSING/)
    for (const args of [
      { ...a, selector: 'button' },
      { text: 'extra\nline' },
      { text: ' x' },
      { text: 'x'.repeat(161) },
      { text: 1 },
    ])
      await assert.rejects(call('web_add', args), /LIVE_WEB_INPUT/)
    await assert.rejects(call('web_filter', { view: 'archived' }), /LIVE_WEB_INPUT/)
    await assert.rejects(call('web_read', { url: site.url }), /LIVE_WEB_INPUT/)
    await call('web_complete', a)
    await call('web_complete', a)
    assert.deepEqual(await call('web_filter', { view: 'completed' }), {
      view: 'completed',
      activeCount: 0,
      completedCount: 1,
      count: 1,
      items: [{ ...a, completed: true }],
    })
    const active = await call('web_filter', { view: 'active' })
    assert.deepEqual(active, {
      view: 'active',
      count: 1,
      activeCount: 1,
      completedCount: 0,
      items: [two],
    })
    assert.deepEqual(await call('web_read'), active)
    assert.deepEqual(await call('web_reopen', a), last)
    assert.deepEqual(await call('web_read'), last)
    const image = await app.screenshot()
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    await app.close()
    await assert.rejects(call('web_read'), /LIVE_WEB_CLOSED/)
  },
)

const inline = `<!doctype html>
  <input aria-label="备忘"><ol></ol>
  <script>
    const box=document.querySelector("input")
    box.onkeydown=e=>{
      if(e.key!=="Enter")return
      const row=document.createElement("li"), checkbox=document.createElement("input")
      checkbox.type="checkbox"
      row.append(checkbox,box.value==="incomplete write"?"other":box.value)
      document.querySelector("ol").append(row)
      box.value=""
    }
  </script>`
test(
  'live web derives a smaller catalog, pins across ports, verifies UI updates and stops on divergence',
  { timeout: 45000 },
  async (t) => {
    const files = { '/': inline }
    const first = await serve(t, files, '/')
    const second = await serve(t, files, '/')
    const app = await openWeb(first.url, false)
    const call = caller(t, app)
    assert.deepEqual(app.identity.actions, ['web_read', 'web_add', 'web_complete', 'web_reopen'])
    await call('web_add', { text: 'captured in the first session only' })
    await app.close()
    const reopened = await openWeb(second.url, false, JSON.parse(JSON.stringify(app.identity)))
    const invoke = caller(t, reopened)
    assert.deepEqual(reopened.identity, app.identity)
    assert.deepEqual(await invoke('web_read'), empty)
    await assert.rejects(invoke('web_add', { text: 'incomplete write' }), /LIVE_WEB_UNVERIFIED/)
    await assert.rejects(invoke('web_read'), /LIVE_WEB_CLOSED/)
  },
)

test(
  'changed assets are refused before script execution and only declared public assets are read',
  { timeout: 45000 },
  async (t) => {
    const files = resources()
    const { url, requests } = await serve(t, files)
    const app = await openWeb(url, false)
    await app.close()
    files['/kit/assets/list.js'] = 'throw new Error("should never execute")'
    await assert.rejects(openWeb(url, false, app.identity), /LIVE_WEB_CHANGED/)
    assert.equal(requests.length, 6)
    files['/kit/index.html'] += '<script src="https://example.invalid/app.js"></script>'
    await assert.rejects(openWeb(url, false), /LIVE_WEB_RESOURCE/)
    assert.equal(requests.length, 7)
    files['/kit/index.html'] = layout + '<script>try {fetch("/unused")} catch {}</script>'
    await assert.rejects(openWeb(url, false), /LIVE_WEB_DENIED/)
    assert.deepEqual(
      requests.slice(6).map((r) => r.path),
      ['/kit/index.html', '/kit/index.html'],
    )
  },
)

test(
  'only canonical local targets and a single unambiguous empty input are accepted',
  { timeout: 30000 },
  async (t) => {
    const { url, requests } = await serve(t, { '/': inline + '<input>' }, '/')
    for (const target of [
      'https://example.invalid',
      'http://localhost:12000/',
      url + '?x=1',
      url + '#s',
      url + 'a/../b',
      url + '%20',
      'http://127.0.0.1:81/',
    ])
      await assert.rejects(openWeb(target, false), /LIVE_WEB_TARGET/)
    assert.equal(requests.length, 0)
    await assert.rejects(openWeb(url, false), /LIVE_WEB_LAYOUT/)
    assert.equal(requests.length, 1)
  },
)

test(
  'published stdio MCP limits granted actions, retains one live session and returns its current PNG',
  { timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-live-board-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const file = join(dir, 'board.html'),
      out = join(dir, 'tools')
    await writeFile(file, inline, { mode: 0o600, flag: 'wx' })
    const grant = { confirmOpen: true, confirmEdit: true }
    const only = ['web_add', 'web_complete']
    await assert.rejects(createLive('web', file, { out, only }), /LIVE_CONFIRM_OPEN/)
    const report = await createLive('web', file, { ...grant, out, only })
    assert.deepEqual(report.actions, ['web_read', ...only])
    await assert.rejects(
      withLive(out, report.pin, { confirmOpen: true }, () => {}),
      /LIVE_CONFIRM_EDIT/,
    )
    await withLive(out, report.pin, grant, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((x) => x.name).sort(), report.actions.slice().sort())
      const call = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args })
        assert.ok(!result.isError)
        return result.structuredContent
      }
      assert.deepEqual(await call('web_read'), empty)
      const text = '检查试印清样'
      await call('web_add', { text })
      await call('web_complete', { text })
      assert.deepEqual(await call('web_read'), {
        view: 'all',
        count: 1,
        activeCount: 0,
        completedCount: 1,
        items: [{ text, completed: true }],
      })
      const image = (await client.readResource({ uri: 'live://session/view' })).contents[0]
      assert.equal(image.mimeType, 'image/png')
      assert.equal(
        Buffer.from(image.blob, 'base64').subarray(0, 8).toString('hex'),
        '89504e470d0a1a0a',
      )
    })
  },
)

test(
  'a partially rendered title can settle without replaying a write, but a missing title fails closed',
  { timeout: 45000 },
  async (t) => {
    const files = resources()
    files['/kit/assets/list.js'] = script.replace(
      'name.textContent=i.text',
      `
      if(i.text==='slow item')setTimeout(()=>{name.textContent=i.text},160)
      else if(i.text!=='missing item')name.textContent=i.text
    `,
    )
    const site = await serve(t, files)
    const app = await openWeb(site.url, false)
    const run = caller(t, app)
    const result = await run('web_add', { text: 'slow item' })
    assert.deepEqual(result.items, [{ text: 'slow item', completed: false }])
    assert.deepEqual((await run('web_read')).items, result.items)
    await assert.rejects(run('web_add', { text: 'missing item' }), /LIVE_WEB_LAYOUT/)
    await assert.rejects(run('web_read'), /LIVE_WEB_CLOSED/)
  },
)

// Opt-in compatibility test. Never downloads or redistributes the application.
test(
  'real cached Playwright TodoMVC supports a multi-turn session without a backend',
  {
    timeout: 45000,
    skip: process.env.ANY2MCP_TODOMVC_TEST !== '1',
  },
  async (t) => {
    const pinned = {
      'index.html': 'd84724f9a3b5de3a6cf87b79d3efda1156663e964bba4e43f18b3755fee2ff36',
      'index.css': 'd7ebcb5a6adfe097c9c355e9a2548eacf000e3c70b061346b5550617dfacc3fe',
      'base.css': '5c67ddc771b558bc07b58695c9c4b7f663d2ba813edb4810341799c47ba0822d',
      'js/director.js': '14865b5da5286e38fee44584f0eaa228f16e66d34829e1d53ab593c61fe98cac',
      'js/bundle.js': '0e639b342c23262b71c7f41d353aa7d16a69ea0563ceeda1ab7f04beb870b07b',
    }
    const files = {}
    for (const [path, hash] of Object.entries(pinned)) {
      const bytes = await readFile('.any2mcp/todomvc/' + path)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
      files[path === 'index.html' ? '/' : '/' + path] = bytes
    }
    const site = await serve(t, files, '/')
    const app = await openWeb(site.url, false)
    const call = caller(t, app)
    assert.deepEqual(await call('web_read'), empty)
    const a = { text: '备料 13:30' },
      b = { text: 'Check supplies' }
    await call('web_add', a)
    await call('web_add', b)
    await call('web_complete', a)
    assert.deepEqual((await call('web_filter', { view: 'active' })).items, [
      { ...b, completed: false },
    ])
    assert.deepEqual((await call('web_filter', { view: 'completed' })).items, [
      { ...a, completed: true },
    ])
    const final = await call('web_reopen', a)
    assert.deepEqual(final.items, [
      { ...a, completed: false },
      { ...b, completed: false },
    ])
    assert.deepEqual(await call('web_read'), final)
    assert.equal(site.requests.length, 5)
  },
)
