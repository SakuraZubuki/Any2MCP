import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createLive, withLive, liveRuntime } from '../dist/live/index.js'
import { call } from '../dist/client.js'
import { evidence } from '../dist/live/explore-action.js'

async function site(t, files, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-nav-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const save = async (name, body) => {
    const file = join(dir, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, body)
  }
  if (files) for (const [name, body] of Object.entries(files)) await save(name, body)
  const out = join(dir, 'service')
  const grant = { confirmOpen: true, confirmEdit: true }
  const config = files
    ? {
        page: Object.keys(files).filter((f) => f !== 'index.html' && f.endsWith('.html')),
        asset: Object.keys(files).filter((f) => /\.(css|js)$/.test(f)),
      }
    : { page: ['review.html', 'edit.html'], asset: ['app.js', 'style.css'] }
  const entry = files ? join(dir, 'index.html') : resolve('examples/navigation/desk/index.html')
  const report = await createLive('explore', entry, { out, ...grant, ...config, ...options })
  return {
    save,
    report,
    runtime: () => liveRuntime(out, report.pin, grant),
    connect: (fn) =>
      withLive(out, report.pin, grant, (client) =>
        fn((name, input = {}) => call(client, name, input), client),
      ),
  }
}
const field = (state, label) => state.controls.find((c) => c.label === label)
const tool = (state, label) => field(state, label)?.tool

test('separate documents share approved assets and state only inside one MCP connection', async (t) => {
  const common = '<h1>Same heading</h1><button>Stamp</button><output></output>'
  const app = await site(t, {
    'index.html':
      common +
      '<link rel=stylesheet href="shared.css"><a href="./docs/detail.html">Details</a><script src="ui.js"></script>',
    'docs/detail.html':
      common +
      '<link rel=stylesheet href="../shared.css"><ul><li><a href="../index.html">Home</a></li></ul><script src="../ui.js"></script>',
    'shared.css': 'button{color:purple}',
    'ui.js': `const log=document.querySelector('output')
    log.value=sessionStorage.getItem('previous')||'Fresh'
    document.querySelector('button').onclick=()=>{
      sessionStorage.setItem('previous',location.pathname)
      log.value=location.pathname
    }`,
  })
  const links = app.report.identity.actions.filter((a) => a.control.kind === 'link')
  assert.deepEqual(
    links.map((a) => [a.sourcePage, a.arrivedAt]),
    [
      ['/index.html', '/docs/detail.html'],
      ['/docs/detail.html', '/index.html'],
    ],
  )
  for (const invalid of [
    { arrivedAt: '/other.html' },
    { sourcePage: links[0].arrivedAt },
    { arrivedAt: undefined },
    { sourcePage: undefined },
  ])
    assert.ok(!evidence.safeParse({ ...links[0], ...invalid }).success)
  await app.connect(async (run, client) => {
    const start = await run('web_read')
    assert.equal(start.path, '/index.html')
    assert.equal(start.heading, 'Same heading')
    assert.match(start.text, /Fresh/)
    const first = tool(start, 'Stamp')
    const open = tool(start, 'Details')
    assert.equal(field(start, 'Details').destination, '/docs/detail.html')
    assert.equal((await run('web_open_home')).applied, false)
    const nav = (await client.listTools()).tools.find((t) => t.name === open)
    assert.deepEqual(nav.inputSchema.properties, {})
    for (const args of [{ url: '/docs/detail.html' }, { value: 'details' }, { selector: 'a' }])
      assert.equal((await client.callTool({ name: open, arguments: args })).isError, true)
    await run(first)
    const next = await run(open)
    assert.deepEqual(next.navigated, { from: start.path, to: '/docs/detail.html' })
    assert.match(next.text, /\/index\.html/)
    const second = tool(next, 'Stamp')
    assert.ok(first && second && first !== second)
    assert.equal((await run(first)).applied, false)
    assert.equal((await run(open)).applied, false)
    await run(second)
    const home = await run(tool(next, 'Home'))
    assert.equal(home.path, start.path)
    assert.match(home.text, /\/docs\/detail\.html/)
    assert.equal(tool(home, 'Stamp'), first)
    assert.equal((await run(second)).applied, false)
    assert.equal((await run(open)).path, next.path)
  })
  await app.connect(async (run) => assert.match((await run('web_read')).text, /Fresh/))
  await app.save('docs/detail.html', '<h1>Changed after learning</h1>')
  await assert.rejects(app.runtime(), /LIVE_CHANGED/)
})

test('links require an exact approved destination, a unique label and a real document load', async (t) => {
  const files = {
    'index.html': `<a href="index.html">Same</a>
      <a href="next.html" target="_blank">Popup</a>
      <a href="next.html" download>Download</a>
      <a href="next.html" ping="/other">Ping</a>
      <a href="next.html?x=y">Query</a><a href="next.html#x">Hash</a>
      <a href="missing.html">Missing</a><a href="https://example.invalid/">Offsite</a>
      <a href="next.html">Repeat</a><a href="third.html">Repeat</a>
      <a href="next.html" hidden>Hidden</a>
      <a href="next.html" id="cancel">Cancelled</a>
      <a href="next.html" id="swap">Swapped</a>
      <button>Redirect</button>
      <a href="next.html">Allowed</a>
      <script>
      document.getElementById('cancel').onclick=e=>{e.preventDefault();document.title='Changed'}
      document.getElementById('swap').onclick=e=>{e.preventDefault();location.assign('third.html')}
      document.querySelector('button').onclick=()=>location.assign('third.html')
      </script>`,
    'next.html': '<h1>Ready</h1>',
    'third.html': '<h1>Unreachable</h1>',
  }
  const app = await site(t, files)
  assert.deepEqual(app.report.actions, ['web_read', 'web_open_allowed'])
  for (const name of ['Redirect', 'Swapped', 'Cancelled'])
    assert.ok(app.report.identity.skipped.some((s) => s.label === name))
  await app.connect(async (run) => {
    const next = await run('web_open_allowed')
    assert.equal(next.path, '/next.html')
    assert.equal(next.heading, 'Ready')
    assert.deepEqual(next.controls, [])
  })
})

test('only the currently observed destination is allowed even when another declared page has the same title', async (t) => {
  const app = await site(t, {
    'index.html':
      '<button>Switch</button><a href="blue.html">Details</a><script>document.querySelector("button").onclick=()=>{document.querySelector("a").href="red.html"}</script>',
    'blue.html': '<h1>Detail</h1>',
    'red.html': '<h1>Detail</h1>',
  })
  await app.connect(async (run) => {
    const first = await run('web_read')
    const second = await run('web_press_switch')
    const blue = tool(first, 'Details'),
      red = tool(second, 'Details')
    assert.ok(blue && red && blue !== red)
    assert.equal((await run(blue)).applied, false)
    assert.equal((await run(red)).path, '/red.html')
  })
})

test('preview, scoped and ordinary single-file services cannot navigate beyond their grants', async (t) => {
  const files = {
    'index.html': '<a href="one.html">One</a><a href="two.html">Two</a>',
    'one.html': '<a href="two.html">Next</a>',
    'two.html': '<h1>Done</h1>',
  }
  const preview = await site(t, files, { confirmEdit: false })
  assert.equal(preview.report.identity.attempted, 0)
  assert.deepEqual(preview.report.actions, ['web_read'])
  await preview.connect(async (run) =>
    assert.ok((await run('web_read')).controls.every((c) => !c.tool)),
  )
  const scoped = await site(t, files, { only: ['web_open_one'] })
  await scoped.connect(async (run) => {
    assert.equal(tool(await run('web_read'), 'Two'), undefined)
    assert.equal(tool(await run('web_open_one'), 'Next'), undefined)
  })
  const ordinary = await site(t, files, { page: [] })
  assert.deepEqual(ordinary.report.actions, ['web_read'])
  await ordinary.connect(async (run) => assert.deepEqual((await run('web_read')).controls, []))
})

test('the print desk is learned through a gated eight-step path and verifies two different jobs in one live client', async (t) => {
  const app = await site(t)
  const home = app.report.identity.actions.find((a) => a.arrivedAt === '/index.html')
  assert.equal(home.path.length, 8)
  assert.equal(home.sourcePage, '/review.html')
  assert.equal(app.report.actions.length, 9)
  await app.connect(async (run) => {
    let view = await run('web_read')
    const submit = async (name, stock, count, price) => {
      const edit = await run(tool(view, '新建打样'))
      assert.equal(edit.path, '/edit.html')
      assert.ok(field(edit, '暂存').disabled)
      assert.equal((await run('web_open_review')).applied, false)
      await run(tool(edit, '份数'), { value: count })
      await run(tool(edit, '项目名'), { value: name })
      const ready = await run(tool(edit, '材料'), { value: stock })
      const saved = await run(tool(ready, '暂存'))
      const review = await run(tool(saved, '复核打样'))
      assert.equal(review.path, '/review.html')
      assert.match(review.text, /待确认/)
      assert.ok(review.text.includes('¥' + price))
      assert.equal((await run('web_open_index')).applied, false)
      const confirm = tool(review, '确认打样')
      const done = await run(confirm)
      assert.equal((await run(confirm)).applied, false)
      view = await run(tool(done, '返回工作台'))
      assert.equal(view.path, '/index.html')
      assert.equal(view.text.split(name).length, 2)
      assert.ok(view.text.includes('¥' + price))
    }
    await submit('春山画册', '铜版纸', 12, 36)
    await submit('海风明信片', '白卡纸', 8, 32)
    assert.match(view.text, /春山画册\s+铜版纸\s+12 份\s+¥36/)
    assert.match(view.text, /海风明信片\s+白卡纸\s+8 份\s+¥32/)
  })
})
