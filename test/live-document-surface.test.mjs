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
import { inspectDocuments, selectDocument } from '../dist/live/documents.js'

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
  await act('search…', 'Sky')
  assert.equal((await read(b)).panel, undefined)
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
