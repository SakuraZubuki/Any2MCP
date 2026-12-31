import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'

// Opening a card moves it to the top of the sidebar in memory. Only New and
// field edits save the order. The app itself deliberately allows duplicate
// titles, so rejecting an unsafe rename is the generated service's job.
const editor = `<!doctype html>
<meta charset="utf-8"><title>Field journal</title>
<style>
  body { font: 16px sans-serif; max-width: 800px; margin: 2rem auto }
  section { display:grid; grid-template-columns: 220px 1fr; gap: 24px }
  aside > div { cursor: pointer; padding: 8px; background: #eee }
  aside > div.active { color: white; background: #184778 }
  h3 { margin: 0; padding: 6px }
  button, input, textarea { font: inherit; padding: 8px; margin-bottom: 12px }
  input, textarea { display: block; width: 92% }
</style>
<button type="button">New</button>
<section>
  <aside></aside>
  <main hidden>
    <label>Title<input type="text"></label>
    <label>Body<textarea rows="6"></textarea></label>
  </main>
</section>
<script>
  const sidebar = document.querySelector('aside')
  const editor = document.querySelector('main')
  const title = document.querySelector('input')
  const body = document.querySelector('textarea')
  const notes = JSON.parse(localStorage.getItem('journal') || '[]')
  let active
  function draw() {
    sidebar.replaceChildren()
    for (const note of notes) {
      const card = document.createElement('div')
      const heading = document.createElement('h3')
      heading.textContent = note.title
      card.append(heading)
      if (note === active) card.className = 'active'
      card.onclick = () => select(note)
      sidebar.append(card)
    }
  }
  function select(note) {
    active = note
    notes.splice(notes.indexOf(note), 1)
    notes.unshift(note)
    editor.hidden = false
    title.value = note.title
    body.value = note.body
    draw()
  }
  function save() {
    localStorage.setItem('journal', JSON.stringify(notes))
    draw()
  }
  document.querySelector('button').onclick = () => {
    const draft = { title: 'Draft ' + (notes.length + 1), body: '' }
    notes.unshift(draft)
    select(draft)
    save()
  }
  title.oninput = () => { active.title = title.value; save() }
  body.oninput = () => { active.body = body.value; save() }
  if (notes.length) select(notes[0])
</script>`

const grants = { confirmOpen: true, confirmEdit: true, confirmStore: true }
const inspect = { confirmOpen: true, confirmStore: true, readOnly: true }
const open = 'web_open_document'
const get = (client) => call(client, 'web_read', {})
const field = (state, label) => state.controls.find((c) => c.label === label)
const write = (client, tool, document, value) => call(client, tool, { document, value })

function check(state, expected) {
  const [active, ...others] = expected
  assert.equal(state.documents.active, active.title)
  assert.deepEqual(
    state.documents.titles,
    expected.map((note) => note.title),
  )
  assert.equal(field(state, 'Title').value, active.title)
  assert.equal(field(state, 'Body').value, active.body)
  const offered = state.controls.filter((c) => c.kind === 'document' && c.tool === open)
  assert.deepEqual(offered.map((c) => c.row).sort(), others.map((note) => note.title).sort())
}

// Domain rejection may be a guarded no-op or an MCP tool error. Either
// outcome must leave the session usable, including the saved revision.
async function denied(client, tool, args, baseline) {
  const result = await client.callTool({ name: tool, arguments: args })
  if (!result.isError) assert.equal(result.structuredContent.applied, false)
  assert.deepEqual(await get(client), baseline)
}

test(
  'generated document tools address titles after reorder and guard every edit across reconnects',
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-journal-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const entry = join(root, 'journal.html'),
      out = join(root, 'service')
    await writeFile(entry, editor)
    const report = await createLive('explore', entry, { out, ...grants })
    assert.ok(report.identity.documents)
    assert.ok(report.actions.includes(open))
    const a = { title: 'North', body: 'Paper\nBlue ink' }
    const b = { title: 'North Annex', body: 'Binders for the annex' }
    const c = { title: '东区 · 03', body: '补充标签纸' }
    const renamed = { title: 'North revised', body: 'Paper\nGreen ink' }

    await withLive(out, report.pin, grants, async (client) => {
      const start = await get(client)
      assert.equal(start.appData.revision, 0)
      assert.deepEqual(start.documents?.titles ?? [], [])
      for (const [i, note] of [a, b, c].entries()) {
        const created = await call(client, 'web_press_new', {})
        assert.equal(created.applied, true)
        const draft = field(created, 'Title').value
        assert.equal(draft, 'Draft ' + (i + 1))
        const titled =
          i === 0
            ? await call(client, 'web_set_title', { value: note.title })
            : await write(client, 'web_set_title', draft, note.title)
        assert.equal(titled.applied, true)
        const updated =
          i === 0
            ? await call(client, 'web_set_body', { value: note.body })
            : await write(client, 'web_set_body', note.title, note.body)
        assert.equal(updated.applied, true)
      }
      check(await get(client), [c, b, a])
    })

    const revision = await withLive(out, report.pin, grants, async (client) => {
      check(await get(client), [c, b, a])
      // The last card moves to the first position. Similar titles must still
      // address different documents, even with opposite positions in the DOM.
      const selected = await call(client, open, { row: a.title })
      assert.equal(selected.applied, true)
      check(selected, [a, c, b])
      const before = await get(client)
      check(before, [a, c, b])
      for (const tool of ['web_set_title', 'web_set_body']) {
        await denied(client, tool, { value: 'Missing target' }, before)
        await denied(client, tool, { document: b.title, value: 'Wrong target' }, before)
      }
      await denied(client, 'web_set_title', { document: a.title, value: b.title }, before)
      const retitled = await write(client, 'web_set_title', a.title, renamed.title)
      assert.equal(retitled.applied, true)
      check(retitled, [{ ...renamed, body: a.body }, c, b])
      const after = await get(client)
      await denied(client, 'web_set_body', { document: a.title, value: 'Old target' }, after)
      const edited = await write(client, 'web_set_body', renamed.title, renamed.body)
      assert.equal(edited.applied, true)
      check(edited, [renamed, c, b])
      return edited.appData.revision
    })
    assert.ok(Number.isInteger(revision) && revision > 0)

    await withLive(out, report.pin, inspect, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((t) => t.name).sort(), [open, 'web_read'])
      assert.ok(tools.every((t) => t.annotations.readOnlyHint))
      const initial = await get(client)
      check(initial, [renamed, c, b])
      assert.equal(initial.appData.revision, revision)
      await denied(client, 'web_set_body', { document: renamed.title, value: 'Read only' }, initial)
      for (const order of [
        [b, renamed, c],
        [c, b, renamed],
        [renamed, c, b],
      ]) {
        const observed = await call(client, open, { row: order[0].title })
        assert.equal(observed.applied, true)
        check(observed, order)
        check(await get(client), order)
        assert.equal(observed.appData.revision, revision)
        assert.ok(observed.controls.every((control) => !control.tool || control.tool === open))
        if (order[0] === b) {
          // Neither the old exact title nor a prefix of a remaining title
          // should redirect to another card.
          for (const row of [a.title, 'Missing record']) {
            assert.equal((await call(client, open, { row })).applied, false)
          }
          const unchanged = await get(client)
          check(unchanged, order)
          assert.equal(unchanged.appData.revision, revision)
        }
      }
    })
  },
)

for (const [failure, handler] of [
  [
    'updates the title while leaving the previous body',
    'const old=body.value;select(note);body.value=old',
  ],
  ['persists a new order on navigation', 'select(note);save()'],
]) {
  test(
    'a sidebar that ' + failure + ' cannot become a read-only tool',
    { timeout: 45000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'any2mcp-shadow-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const file = join(root, 'app.html')
      await writeFile(
        file,
        editor.replace(
          'card.onclick = () => select(note)',
          'card.onclick = () => {' + handler + '}',
        ),
      )
      const report = await createLive('explore', file, { ...grants, out: join(root, 'service') })
      assert.ok(report.actions.includes('web_set_title'))
      assert.equal(report.identity.documents, undefined)
      assert.ok(!report.actions.includes(open))
      assert.ok(report.identity.skipped.some((s) => s.label === 'Open document'))
    },
  )
}
test(
  'a side effect appearing only on real content stops the session without saving it',
  { timeout: 45000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-late-write-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const file = join(root, 'app.html'),
      out = join(root, 'service')
    await writeFile(
      file,
      editor.replace(
        'card.onclick = () => select(note)',
        "card.onclick = () => {select(note);if(note.title==='North') save()}",
      ),
    )
    const report = await createLive('explore', file, { ...grants, out })
    assert.ok(report.actions.includes(open))
    const before = await withLive(out, report.pin, grants, async (client) => {
      await call(client, 'web_press_new', {})
      await call(client, 'web_set_title', { value: 'North' })
      await call(client, 'web_press_new', {})
      const initial = await get(client)
      const failure = await client.callTool({ name: open, arguments: { row: 'North' } })
      assert.equal(failure.isError, true)
      assert.match(JSON.stringify(failure.content), /LIVE_WEB_DOCUMENT_DATA/)
      assert.equal(
        (
          await client.callTool({
            name: 'web_set_body',
            arguments: { value: 'unsafe', document: 'North' },
          })
        ).isError,
        true,
      )
      return initial
    })
    await withLive(out, report.pin, grants, async (client) => {
      assert.deepEqual(await get(client), before)
    })
  },
)
