import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'

// The sidebar never displays a body preview. Its two visible slots stay in
// insertion order, and opening a card only changes the in-memory selection.
const editor = `<!doctype html>
<meta charset="utf-8"><title>Field archive</title>
<style>
  body { font: 16px sans-serif; max-width: 840px; margin: 2rem auto }
  section { display: grid; grid-template-columns: 250px 1fr; gap: 24px }
  ul { height: 120px; overflow-y: auto; overflow-anchor: none; padding: 0; margin: 0 }
  li { cursor: pointer; height: 60px; display: flex; align-items: center; background: #eee }
  li.active { color: white; background: #184778 }
  h3 { margin: 0; padding: 0 12px; font-size: 16px }
  button, input, textarea { font: inherit; padding: 8px; margin-bottom: 10px }
  input, textarea { display: block; width: 90% }
</style>
<button type="button">New</button>
<section>
  <aside>
    <label>Search<input type="search"></label>
    <ul></ul>
  </aside>
  <main hidden>
    <label>Title<input type="text"></label>
    <label>Body<textarea rows="6"></textarea></label>
  </main>
</section>
<script>
  const filter = document.querySelector('input[type=search]')
  const list = document.querySelector('ul')
  const editor = document.querySelector('main')
  const title = document.querySelector('input[type=text]')
  const body = document.querySelector('textarea')
  const notes = JSON.parse(localStorage.getItem('archive') || '[]')
  let active
  function show(note) {
    active = note
    editor.hidden = false
    title.value = note.title
    body.value = note.body
  }
  function draw() {
    const query = filter.value.toLowerCase()
    list.replaceChildren()
    for (const note of notes) {
      if (!note.title.toLowerCase().includes(query) && !note.body.toLowerCase().includes(query)) continue
      const card = document.createElement('li')
      const heading = document.createElement('h3')
      heading.textContent = note.title
      card.append(heading)
      if (note === active) card.className = 'active'
      card.onclick = () => {
        show(note)
        list.querySelector('.active')?.classList.remove('active')
        card.classList.add('active')
      }
      list.append(card)
    }
  }
  function save() {
    localStorage.setItem('archive', JSON.stringify(notes))
    draw()
  }
  document.querySelector('button').onclick = () => {
    filter.value = ''
    const draft = { title: 'Draft ' + (notes.length + 1), body: '' }
    notes.unshift(draft)
    show(draft)
    save()
    list.scrollTop = 0
  }
  title.oninput = () => { active.title = title.value; save() }
  body.oninput = () => { active.body = body.value; save() }
  filter.oninput = draw
  if (notes.length) show(notes[0])
  draw()
</script>`

const grants = { confirmOpen: true, confirmEdit: true, confirmStore: true }
const inspect = { confirmOpen: true, confirmStore: true, readOnly: true }
const open = 'web_open_document'
const search = 'web_search_documents'
const read = (client) => call(client, 'web_read', {})
const field = (state, label) => state.controls.find((control) => control.label === label)

async function publish(t, html) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-document-query-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const entry = join(root, 'archive.html')
  const out = join(root, 'service')
  await writeFile(entry, html)
  const report = await createLive('explore', entry, { out, ...grants })
  return { report, connect: (options, fn) => withLive(out, report.pin, options, fn) }
}

test(
  'read-only search restores the editor and opens a body-only match beyond the scroll area',
  { timeout: 90000 },
  async (t) => {
    const { report, connect } = await publish(t, editor)
    assert.ok(report.identity.documents?.search)
    assert.ok(report.actions.includes(open))
    assert.ok(report.actions.includes(search))
    assert.ok(!report.actions.includes('web_set_search'))

    const needle = '薄荷色齿轮'
    const target = { title: 'Studio A', body: 'No. 78\n把薄荷色齿轮放至三号抽屉。\n交班前复核。' }
    const current = { title: 'Office', body: 'Reorder labels' }
    const notes = [
      target,
      { title: 'Garden', body: 'Water seedlings' },
      { title: 'Studio B', body: 'Replace filters' },
      { title: 'Pier', body: 'Check tide tables' },
      current,
    ]
    const titles = notes.map((note) => note.title).reverse()
    const revision = await connect(grants, async (client) => {
      const start = await read(client)
      assert.equal(start.appData.revision, 0)
      assert.deepEqual(start.documents?.titles ?? [], [])
      for (const note of notes) {
        const draft = await call(client, 'web_press_new', {})
        assert.equal(draft.applied, true)
        const named = await call(client, 'web_set_title', {
          document: field(draft, 'Title').value,
          value: note.title,
        })
        assert.equal(named.applied, true)
        const filled = await call(client, 'web_set_body', {
          document: note.title,
          value: note.body,
        })
        assert.equal(filled.applied, true)
      }
      const saved = await read(client)
      assert.deepEqual(saved.documents.titles, titles)
      return saved.appData.revision
    })
    assert.ok(Number.isInteger(revision) && revision > 0)

    await connect(inspect, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((tool) => tool.name).sort(), [open, 'web_read', search])
      assert.ok(tools.every((tool) => tool.annotations.readOnlyHint))
      function check(state, active) {
        assert.equal(state.documents.active, active.title)
        assert.deepEqual(state.documents.titles, titles)
        assert.equal(field(state, 'Title').value, active.title)
        assert.equal(field(state, 'Body').value, active.body)
        assert.equal(field(state, 'Search').value, '')
        assert.equal(field(state, 'Search').tool, search)
        assert.equal(state.appData.revision, revision)
        if (active === current) {
          assert.ok(state.documents.offscreen?.includes(target.title))
          assert.ok(!state.text.includes(needle))
          assert.ok(!JSON.stringify(state.controls).includes(needle))
        } else {
          assert.ok(!state.documents.offscreen?.includes(target.title))
        }
      }
      check(await read(client), current)
      async function find(query, expected) {
        const result = await call(client, search, { query })
        assert.equal(result.applied, true)
        assert.deepEqual([...result.matches].sort(), [...expected].sort())
        check(result, current)
        check(await read(client), current)
        return result.matches
      }
      await find('Studio', ['Studio A', 'Studio B'])
      await find('Missing file', [])
      const [row] = await find(needle, [target.title])
      const opened = await call(client, open, { row })
      assert.equal(opened.applied, true)
      assert.deepEqual(opened.switched, { from: current.title, to: target.title, scrolled: true })
      check(opened, target)
      check(await read(client), target)
    })
  },
)

test(
  'a filter that saves search history cannot become a read-only query tool',
  { timeout: 60000 },
  async (t) => {
    const remembers = editor.replace(
      'filter.oninput = draw',
      "filter.oninput = () => { localStorage.setItem('recentSearch', filter.value); draw() }",
    )
    assert.notEqual(remembers, editor)
    const { report } = await publish(t, remembers)
    assert.ok(report.identity.documents)
    assert.equal(report.identity.documents.search, undefined)
    assert.ok(report.actions.includes(open))
    assert.ok(!report.actions.includes(search))
  },
)
