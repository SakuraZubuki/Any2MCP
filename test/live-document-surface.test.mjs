import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { launch } from '../dist/browser.js'
import { board, snapshot, WebFailure } from '../dist/live/web-page.js'
import { inspectSurface, actOnSurface } from '../dist/live/surface.js'
import { inspectDocuments, inspectMatches, selectDocument } from '../dist/live/documents.js'

let browser
before(async () => {
  browser = await launch()
})
after(async () => {
  await browser?.close()
})

async function fixture(t, html, assets = {}) {
  const server = createServer((req, res) => {
    const asset = assets[req.url]
    if (asset) {
      res.writeHead(200, {
        'content-type': req.url.endsWith('.css') ? 'text/css' : 'text/javascript',
      })
      return res.end(asset)
    }
    res.writeHead(req.url === '/index.html' ? 200 : 404, {
      'content-type': 'text/html; charset=utf-8',
    })
    res.end(html)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const source = await snapshot(
      browser,
      'http://127.0.0.1:' + server.address().port + '/index.html',
    )
    const b = await board(browser, source)
    t.after(b.close)
    return b
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
async function read(b) {
  const view = await inspectSurface(b)
  return { view, panel: await inspectDocuments(b, view) }
}
const body = (view, panel) => view.controls.find((c) => c.key === panel.bodyKey)?.value

test('optional original QuickNotes uses only the observable UI to switch, edit and switch back', async (t) => {
  const file = await readFile(
    join(process.env.ANY2MCP_QUICK_FIXTURE ?? '.any2mcp/persistence/pages', 'index.html'),
  ).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!file) return t.skip('No local QuickNotes fixture')
  assert.equal(
    createHash('sha256').update(file).digest('hex'),
    '3a5b8140223995d8582da39efdb46ade1a707cbbbe71945c689000c3fedf58f3',
  )
  const b = await fixture(t, file)
  const act = async (label, value) => {
    const c = (await inspectSurface(b)).controls.find((c) => c.label === label)
    assert.ok(c, label)
    await actOnSurface(b, c, value)
  }
  const note = async (title, text) => {
    await act('+ New Note')
    await act('Note title...', title)
    await act('Start typing your note...', text)
    return read(b)
  }
  assert.equal((await read(b)).panel, undefined)
  const first = await note('Rail', 'Platform 7')
  assert.deepEqual(first.panel?.titles, ['Rail'])
  const second = await note('展览', '开放时间')
  assert.equal(first.panel.key, second.panel.key)
  assert.deepEqual(second.panel.titles, ['展览', 'Rail'])
  const rail = await selectDocument(b, second.view, second.panel, 'Rail')
  assert.equal(body(rail.after, rail.panel), 'Platform 7')
  await act('Start typing your note...', 'Platform 8')
  const edited = await read(b)
  const other = await selectDocument(b, edited.view, edited.panel, '展览')
  assert.equal(body(other.after, other.panel), '开放时间')
  const again = await selectDocument(b, other.after, other.panel, 'Rail')
  assert.equal(body(again.after, again.panel), 'Platform 8')
  await b.page.setViewportSize({ width: 1100, height: 350 })
  for (let i = 0; i < 5; i++) await note('Memo ' + i, 'Text ' + i)
  const full = await read(b)
  assert.ok(full.panel.offscreen.includes('Rail'))
  const restored = await selectDocument(b, full.view, full.panel, 'Rail')
  assert.equal(restored.panel.key, first.panel.key)
  assert.ok(!restored.panel.offscreen.includes('Rail'))
  assert.equal(body(restored.after, restored.panel), 'Platform 8')
  assert.equal(await b.page.evaluate(() => window.scrollY), 0)
  assert.ok(await b.page.locator('aside').evaluate((n) => n.scrollTop > 0))
})

const template = (behavior = '') => `<!doctype html><meta charset="utf-8"><title>Letters</title>
  <style>li{cursor:pointer; width:230px}li h3{margin:0}li.active{background:yellow}</style>
  <aside><ul>
  <li class=active><h3>Lake</h3><p>One</p></li>
  <li><h3>Sky</h3><p>Two</p></li>
  </ul></aside>
  <main>
  <label>Title<input value="Lake"></label>
  <label>Body<textarea>Blue</textarea></label>
  </main>
  <script>
  const list=document.querySelector('ul')
  list.addEventListener('click', e=>{
    if(!e.isTrusted)throw Error('not a browser click')
    document.body.dataset.clicked='true'
    const item=e.target.closest('li')
    for(const node of list.children)node.classList.toggle('active',node===item)
    document.querySelector('input').value=item.querySelector('h3').textContent
    document.querySelector('textarea').value=item.querySelector('p').textContent
    list.prepend(item)
    ${behavior}
  })
  </script>`

test('real clicks allow a reordering list but reject stale controls, stale titles and active targets', async (t) => {
  const b = await fixture(t, template())
  const { view, panel } = await read(b)
  assert.equal(panel.active, 'Lake')
  for (const name of ['Lake', 'Sky ', 'Missing', 'sky', 'li:nth-child(2)'])
    await assert.rejects(selectDocument(b, view, panel, name), WebFailure)
  await assert.rejects(selectDocument(b, view, { ...panel, key: 'fake' }, 'Sky'), WebFailure)
  await b.page.locator('textarea').fill('Draft')
  await assert.rejects(selectDocument(b, view, panel, 'Sky'), WebFailure)
  assert.equal(await b.page.locator('body').getAttribute('data-clicked'), null)
  const fresh = await read(b)
  const next = await selectDocument(b, fresh.view, fresh.panel, 'Sky')
  assert.equal(next.panel.key, panel.key)
  assert.equal(next.panel.active, 'Sky')
  assert.deepEqual(next.panel.titles, ['Sky', 'Lake'])
  assert.equal(body(next.after, next.panel), 'Two')
  await assert.rejects(selectDocument(b, fresh.view, fresh.panel, 'Sky'), WebFailure)
})

test('navigation buttons support plain titles, ARIA state and labels without depending on IDs', async (t) => {
  const b = await fixture(
    t,
    `<!doctype html><nav>
  <button aria-current=page>Nord</button><button>Süd</button></nav>
  <input aria-label="Name" value="Nord"><textarea aria-label="Contents">A</textarea>
  <script>
    document.querySelector('nav').addEventListener('click',e=>{
      document.querySelector('[aria-current]').removeAttribute('aria-current')
      e.target.setAttribute('aria-current','page')
      document.querySelector('input').value=e.target.innerText
      document.querySelector('textarea').value='B'
    })
  </script>`,
  )
  const { view, panel } = await read(b)
  const next = await selectDocument(b, view, panel, 'Süd')
  assert.equal(next.panel.active, 'Süd')
  assert.equal(body(next.after, next.panel), 'B')
  await b.page.evaluate(() =>
    document
      .querySelectorAll('nav,button,textarea,input')
      .forEach((el, i) => (el.id = 'changed-' + i)),
  )
  assert.equal((await read(b)).panel.key, panel.key)
})

test('missing or ambiguous addresses, hidden content and structural drift fail closed', async (t) => {
  const b = await fixture(t, template())
  const { view, panel } = await read(b)
  assert.ok(panel)
  assert.equal(await inspectDocuments(b, { ...view, path: '/page.html' }), undefined)
  assert.equal(await inspectDocuments(b, { ...view, dialog: { kind: 'native' } }), undefined)
  for (const [label, edit] of [
    ['duplicate', () => (document.querySelector('li:last-child h3').textContent = 'Lake')],
    ['path', () => (document.querySelector('li:last-child h3').textContent = '../file')],
    ['mixed roles', () => document.querySelector('li').setAttribute('role', 'checkbox')],
    ['blank', () => (document.querySelector('li:last-child h3').textContent = '')],
    ['hidden', () => (document.querySelector('li:last-child').hidden = true)],
    ['extra control', () => document.querySelector('li').append(document.createElement('button'))],
    ['double active', () => (document.querySelector('li:last-child').className = 'active')],
    ['no active', () => (document.querySelector('li').className = '')],
    ['different input', () => (document.querySelector('input').value = 'Sky')],
    [
      'unlabelled',
      () => document.querySelector('label').replaceWith(document.querySelector('input')),
    ],
    ['extra title', () => document.body.append(document.createElement('input'))],
    ['readonly body', () => (document.querySelector('textarea').readOnly = true)],
    ['mixed shape', () => document.querySelector('li:last-child p').remove()],
    ['two lists', () => document.body.append(document.querySelector('aside').cloneNode(true))],
    ['no pointer', () => (document.querySelector('li').style.cursor = 'default')],
    [
      'covered',
      () => {
        const el = document.createElement('div')
        el.style.cssText = 'position:fixed;inset:0;background:white'
        document.body.append(el)
      },
    ],
    [
      'too many',
      () => {
        for (let i = 0; i < 31; i++) {
          const item = document.querySelector('li:last-child').cloneNode(true)
          item.firstChild.innerText = 'Item ' + i
          document.querySelector('ul').append(item)
        }
      },
    ],
  ]) {
    const state = await b.page.evaluateHandle(() => document.body.cloneNode(true))
    try {
      await b.page.evaluate(edit)
      assert.equal((await read(b)).panel, undefined, label)
    } finally {
      await state.evaluate((node) => document.body.replaceWith(node))
      await state.dispose()
    }
  }
})

test('a changed heading between mousedown and click cancels the click', async (t) => {
  const b = await fixture(t, template())
  const { view, panel } = await read(b)
  await b.page.evaluate(() =>
    document.querySelector('li:last-child').addEventListener('mousedown', (e) => {
      e.currentTarget.querySelector('h3').textContent = 'Moved'
    }),
  )
  await assert.rejects(selectDocument(b, view, panel, 'Sky'), WebFailure)
  assert.equal(await b.page.locator('body').getAttribute('data-clicked'), null)
})

test('a switch changing the title set or missing the active mark is not verified', async (t) => {
  for (const behavior of ['list.lastElementChild.remove()', 'item.className=""']) {
    const b = await fixture(t, template(behavior))
    const { view, panel } = await read(b)
    await assert.rejects(selectDocument(b, view, panel, 'Sky'), WebFailure)
  }
})

test('a blank search box is separate from title and body; only a known placeholder may stand for an empty title', async (t) => {
  const b = await fixture(
    t,
    `<!doctype html><style>li{cursor:pointer}</style>
    <aside><input type="text" placeholder="Search notes"><ul>
      <li class="active"><div>(untitled)</div><div></div></li>
      <li><div>Bedtime</div><div>Read</div></li></ul>
    </aside><main><input placeholder="Title"><textarea placeholder="Body"></textarea></main>`,
  )
  const first = await read(b)
  assert.equal(first.panel.active, '(untitled)')
  assert.equal(first.view.controls.find((c) => c.key === first.panel.titleKey).label, 'Title')
  await b.page.getByPlaceholder('Search notes').fill('Bed')
  assert.equal((await read(b)).panel, undefined)
  await b.page.getByPlaceholder('Search notes').fill('')
  await b.page
    .locator('li:first-child div:first-child')
    .evaluate((n) => (n.innerText = 'Arbitrary'))
  assert.equal((await read(b)).panel, undefined)
})

test('optional original Scribble keeps the same panel through deferred edits, new documents and real switches', async (t) => {
  const dir = process.env.ANY2MCP_SCRIBBLE_FIXTURE
  if (!dir) return t.skip('No local Scribble fixture')
  const load = async (file, hash) => {
    const bytes = await readFile(dir + '/' + file)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
    return bytes
  }
  const b = await fixture(
    t,
    await load('index.html', '7422c6213ef0c24ed4608bd71bb85a49e2160b191df469ff1e65d2d8d3fac14b'),
    {
      '/style.css': await load(
        'style.css',
        'ca25edbca214d904da1e43805830b87a581ecdffe9e899375284af52eb57d533',
      ),
      '/script.js': await load(
        'script.js',
        'e9f3e7f81b5bfc7653bb75b59ad5ddff6e1718355468fa4d8d894dcf4aa020de',
      ),
    },
  )
  const act = async (label, value) => {
    const c = (await inspectSurface(b)).controls.find((c) => c.label === label)
    assert.ok(c, label)
    await actOnSurface(b, c, value)
  }
  const start = await read(b)
  assert.deepEqual(start.panel.titles, ['(untitled)'])
  await act('title', 'Sky')
  await act('write…', 'Light aircraft')
  await b.page.waitForTimeout(750)
  await act('+ new note')
  const pair = await read(b)
  assert.equal(start.panel.key, pair.panel.key)
  assert.deepEqual(pair.panel.titles, ['(untitled)', 'Sky'])
  const chosen = await selectDocument(b, pair.view, pair.panel, 'Sky')
  assert.equal(body(chosen.after, chosen.panel), 'Light aircraft')
  const blank = await selectDocument(b, chosen.after, chosen.panel, '(untitled)')
  assert.equal(body(blank.after, blank.panel), '')
  for (const [q, expected] of [
    ['Sky', ['Sky']],
    ['aircraft', ['Sky']],
    ['neverfound', []],
  ]) {
    await act('search…', q)
    const result = await read(b)
    assert.equal(result.panel, undefined)
    assert.deepEqual(await inspectMatches(b, result.view, blank.panel, q), expected)
  }
  await act('search…', '')
  await b.page.setViewportSize({ width: 1100, height: 280 })
  for (let i = 0; i < 4; i++) {
    if (i > 0) await act('+ new note')
    await act('title', 'Doc ' + i)
    await act('write…', 'Line ' + i)
    await b.page.waitForTimeout(720)
  }
  const more = await read(b)
  assert.ok(more.panel.offscreen.includes('Sky'))
  const last = await selectDocument(b, more.view, more.panel, 'Sky')
  assert.ok(await b.page.evaluate(() => window.scrollY > 0))
  assert.ok(!last.panel.offscreen?.includes('Sky'))
  assert.equal(body(last.after, last.panel), 'Light aircraft')
  const top = await selectDocument(b, last.after, last.panel, 'Doc 3')
  assert.equal(body(top.after, top.panel), 'Line 3')
})

test('the 32-title limit counts every item and rejects visually equivalent Unicode names', async (t) => {
  const names = Array.from({ length: 32 }, (_, i) => 'T' + i)
  const b = await fixture(
    t,
    `<!doctype html><nav>
    ${names.map((title, i) => `<button aria-selected="${i === 0}">${title}</button>`).join('')}
  </nav><input placeholder="Title" value="T0"><textarea placeholder="Body"></textarea>`,
  )
  const { panel } = await read(b)
  assert.deepEqual(panel.titles, names)
  await b.page.locator('nav').evaluate((n) => {
    const extra = document.createElement('button')
    extra.textContent = 'T32'
    n.append(extra)
  })
  assert.equal((await read(b)).panel, undefined)
  await b.page.locator('nav').evaluate((n) => {
    n.lastElementChild.remove()
    n.children[1].textContent = 'Café'
    n.children[2].textContent = 'Cafe\u0301'
  })
  assert.equal((await read(b)).panel, undefined)
})

test('a relabelled editor between pointerdown and click also blocks dispatch', async (t) => {
  const b = await fixture(t, template())
  const { view, panel } = await read(b)
  await b.page.evaluate(() =>
    document.querySelector('li:last-child').addEventListener('pointerdown', () => {
      document.querySelector('input').setAttribute('aria-label', 'New name')
    }),
  )
  await assert.rejects(selectDocument(b, view, panel, 'Sky'), WebFailure)
  assert.equal(await b.page.locator('body').getAttribute('data-clicked'), null)
})

function scrollable() {
  return `<!doctype html><style>
    aside{width:260px;height:130px;overflow-y:auto;border:1px solid}
    aside>div{cursor:pointer;padding:8px;height:36px}
    aside h3{margin:0;font-size:16px}
    aside>div.active{background:yellow}
  </style>
  <aside>${Array.from({ length: 9 }, (_, i) => `<div ${i === 0 ? 'class="active"' : ''}><h3>Doc ${i}</h3></div>`).join('')}</aside>
  <input aria-label="Title" value="Doc 0"><textarea aria-label="Body">Text 0</textarea>
  <script>
    const list=document.querySelector('aside')
    list.addEventListener('click',e=>{
      if(!e.isTrusted)throw Error('real clicks only')
      const target=e.target.closest('div')
      for(const n of list.children)n.classList.toggle('active',n===target)
      document.querySelector('input').value=target.innerText
      document.querySelector('textarea').value=target.innerText.replace('Doc','Text')
      document.body.dataset.clicked='yes'
    })
  </script>`
}

test('read-only observation leaves every scroll offset untouched; selection brings a retained item into view', async (t) => {
  const b = await fixture(t, scrollable())
  const offset = () => b.page.locator('aside').evaluate((el) => el.scrollTop)
  const start = await read(b)
  assert.deepEqual(start.panel.offscreen, [
    'Doc 2',
    'Doc 3',
    'Doc 4',
    'Doc 5',
    'Doc 6',
    'Doc 7',
    'Doc 8',
  ])
  assert.equal(await offset(), 0)
  await b.page.locator('aside').evaluate((el) => (el.scrollTop = 92))
  const moved = await read(b)
  assert.equal(await offset(), 92)
  assert.equal(moved.panel.key, start.panel.key)
  assert.ok(moved.panel.offscreen.includes('Doc 0'))
  const bottom = await selectDocument(b, start.view, start.panel, 'Doc 8')
  assert.ok((await offset()) > 92)
  assert.equal(bottom.panel.active, 'Doc 8')
  assert.equal(body(bottom.after, bottom.panel), 'Text 8')
  const top = await selectDocument(b, bottom.after, bottom.panel, 'Doc 0')
  assert.equal(top.panel.active, 'Doc 0')
  assert.equal(await offset(), 0)
})

test('offscreen detection does not authorize clipped, hidden, duplicate or virtual rows', async (t) => {
  const b = await fixture(t, scrollable())
  const original = await read(b)
  assert.ok(original.panel)
  for (const [label, edit] of [
    ['clipped', (n) => (n.style.overflow = 'hidden')],
    ['horizontal', (n) => (n.lastElementChild.style.width = '480px')],
    ['unreachable', (n) => (n.lastElementChild.hidden = true)],
    ['transparent', (n) => (n.lastElementChild.style.opacity = '0')],
    ['duplicate', (n) => (n.lastElementChild.firstChild.innerText = 'Doc 0')],
    ['virtual', (n) => (n.lastElementChild.style.transform = 'translateY(900px)')],
    ['incomplete', (n) => n.lastElementChild.setAttribute('aria-setsize', '56')],
    [
      'overlay',
      (n) => {
        const el = document.createElement('div')
        el.style.cssText = 'position:fixed;top:0;left:0;width:280px;height:150px;background:white'
        document.body.append(el)
      },
    ],
  ]) {
    const saved = await b.page.evaluateHandle(() => document.body.cloneNode(true))
    try {
      await b.page.locator('aside').evaluate(edit)
      assert.equal((await read(b)).panel, undefined, label)
    } finally {
      await saved.evaluate((node) => document.body.replaceWith(node))
      await saved.dispose()
    }
  }
})

test('old titles and a replaced row during scrolling are rejected before dispatch', async (t) => {
  const b = await fixture(t, scrollable())
  const start = await read(b)
  await b.page
    .locator('aside h3')
    .last()
    .evaluate((n) => (n.textContent = 'Renamed'))
  await assert.rejects(selectDocument(b, start.view, start.panel, 'Doc 8'), WebFailure)
  assert.equal(await b.page.locator('aside').evaluate((n) => n.scrollTop), 0)
  const fresh = await read(b)
  await b.page.locator('aside').evaluate((n) =>
    n.addEventListener(
      'scroll',
      () => {
        n.lastElementChild.replaceWith(n.lastElementChild.cloneNode(true))
      },
      { once: true },
    ),
  )
  await assert.rejects(selectDocument(b, fresh.view, fresh.panel, 'Renamed'), WebFailure)
  assert.equal(await b.page.locator('body').getAttribute('data-clicked'), null)
})

test('search accepts only exact, complete matches within the original panel, including an empty result', async (t) => {
  const b = await fixture(
    t,
    `<!doctype html><style>li{cursor:pointer}</style>
    <aside><input type="search" aria-label="Search"><ul>
      <li class=active><h3>Lake</h3></li><li><h3>Sky</h3></li></ul></aside>
    <main><input aria-label="Document title" value="Lake"><textarea placeholder="Body">Notes</textarea></main>`,
  )
  const { panel } = await read(b)
  assert.ok(panel)
  const query = 'L'
  await b.page.getByRole('searchbox').fill(query)
  const matches = async (q = query, original = panel) =>
    inspectMatches(b, await inspectSurface(b), original, q)
  assert.deepEqual(await matches(), ['Lake', 'Sky'])
  assert.equal(await matches('l'), undefined)
  assert.equal(await matches('L', { ...panel, key: 'invalid' }), undefined)
  const list = b.page.locator('ul')
  const item = (html) => list.evaluate((node, value) => (node.innerHTML = value), html)
  for (const invalid of [
    '<li><h3>Lake</h3></li>',
    '<li class="active"><h3>Sky</h3></li>',
    '<li><h3>Sky</h3></li><li><h3>Sky</h3></li>',
    '<li><h3>Unrelated</h3></li>',
    '<li><h2>Sky</h2></li>',
    '<li><h3>Sky</h3><button>Open</button></li>',
    '<li hidden><h3>Sky</h3></li>',
  ]) {
    await item(invalid)
    assert.equal(await matches(), undefined, invalid)
  }
  await item('<li><h3>Sky</h3></li>')
  assert.deepEqual(await matches(), ['Sky'])
  await item('')
  assert.deepEqual(await matches(), [])
  await list.evaluate((n) => n.before(document.createElement('hr')))
  assert.equal(await matches(), undefined)
})

test('a scroll-time overlay or a newly shortened set cannot receive the click', async (t) => {
  for (const block of [
    (el) =>
      el.addEventListener(
        'scroll',
        () => {
          const cover = document.createElement('div')
          cover.style.cssText = 'position:fixed;inset:0;background:black'
          document.body.append(cover)
        },
        { once: true },
      ),
    (el) => el.addEventListener('scroll', () => el.firstElementChild.remove(), { once: true }),
  ]) {
    const b = await fixture(t, scrollable())
    const { view, panel } = await read(b)
    await b.page.locator('aside').evaluate(block)
    await assert.rejects(selectDocument(b, view, panel, 'Doc 8'), WebFailure)
    assert.equal(await b.page.locator('body').getAttribute('data-clicked'), null)
  }
})
