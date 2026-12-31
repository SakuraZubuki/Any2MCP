import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLive, withLive } from '../dist/live/index.js'
import { call } from '../dist/client.js'
import { evidence } from '../dist/live/explore-action.js'

async function generate(t, html, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-dialog-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const file = html ? join(root, 'modal.html') : resolve('examples/dialogs/schedule.html')
  if (html) await writeFile(file, '<!doctype html><meta charset=utf-8><title>Dialog</title>' + html)
  const grant = { confirmOpen: true, confirmEdit: true, ...options }
  const out = join(root, 'service')
  const report = await createLive('explore', file, { out, ...grant })
  return {
    report,
    connect: (fn) =>
      withLive(out, report.pin, grant, (client) =>
        fn((name, input = {}) => call(client, name, input), client),
      ),
  }
}
const control = (s, label) => s.controls.find((c) => c.label === label)
const tool = (s, label) => control(s, label)?.tool

test('a fresh MCP client can edit, cancel and reopen different records while stale tools are denied', async (t) => {
  const app = await generate(t)
  const learn = (label) => app.report.identity.actions.find((a) => a.control.label === label)
  const open = learn('编辑')
  assert.equal(open.secondRow.rowEffect, 'opened')
  assert.equal(open.secondRow.otherRows, 3)
  for (const [label, effect] of [
    ['保存', 'updated'],
    ['取消', 'unchanged'],
  ]) {
    const action = learn(label)
    assert.equal(action.dialogKey, open.dialogKey)
    assert.equal(action.dialogEffect, effect)
    assert.equal(action.secondDialog.dialogEffect, effect)
    assert.notEqual(action.path[0].key, action.secondDialog.path[0].key)
    assert.ok(action.path.some((s) => s.value === 'Sample'))
    for (const invalid of [
      { dialogKey: '0'.repeat(64) },
      { path: action.path },
      { dialogEffect: 'closed' },
    ])
      assert.equal(
        evidence.safeParse({ ...action, secondDialog: { ...action.secondDialog, ...invalid } })
          .success,
        false,
      )
  }
  await app.connect(async (run, client) => {
    const first = await run('web_read')
    const edit = tool(first, '编辑')
    const row = '落日民谣'
    const start = await run(edit, { row })
    assert.equal(start.dialogEffect, 'opened')
    assert.deepEqual(start.dialog, { kind: 'native', title: '编辑排期', row })
    assert.doesNotMatch(start.text, /春日序曲|星光合唱/)
    assert.deepEqual(
      start.controls.map((c) => c.label),
      ['负责人', '场地', '取消', '保存'],
    )
    assert.equal(control(start, '负责人').value, '赵宁')
    assert.equal(control(start, '场地').value, '露台')
    const lead = tool(start, '负责人'),
      venue = tool(start, '场地'),
      save = tool(start, '保存'),
      cancel = tool(start, '取消')
    const refused = await run(edit, { row: '星光合唱' })
    assert.equal(refused.applied, false)
    assert.equal(refused.dialog.row, row)
    assert.equal(
      (await client.callTool({ name: venue, arguments: { value: '别处' } })).isError,
      true,
    )
    const draft = await run(lead, { value: '' })
    assert.equal(control(draft, '保存').disabled, true)
    assert.equal((await run(save)).applied, false)
    await run(lead, { value: '顾言' })
    await run(venue, { value: '小剧场' })
    const changed = await run(save)
    assert.equal(changed.dialog, undefined)
    assert.equal(changed.dialogEffect, 'updated')
    assert.equal(changed.otherRows, 3)
    assert.equal(changed.row, row)
    assert.match(changed.text, /落日民谣\s+顾言\s+小剧场/)
    assert.ok(!changed.addedLines.some((s) => s.includes('春日序曲')))
    for (const [name, args] of [
      [save, {}],
      [cancel, {}],
      [lead, { value: '错行' }],
    ]) {
      const result = await run(name, args)
      assert.equal(result.applied, false)
      assert.equal(result.text, changed.text)
    }
    await run(edit, { row: '春日序曲' })
    await run(lead, { value: '乔远' })
    const dropped = await run(cancel)
    assert.equal(dropped.dialogEffect, 'unchanged')
    assert.equal(dropped.text, changed.text)
    const again = await run(edit, { row })
    assert.equal(control(again, '负责人').value, '顾言')
    const same = await run(save)
    assert.equal(same.dialogEffect, 'unchanged')
    assert.equal((await run('web_read')).text, changed.text)
  })
  await app.connect(async (run) =>
    assert.match((await run('web_read')).text, /落日民谣\s+赵宁\s+露台/),
  )
})

const records = (choose = 'button.parentElement', save = 'selected') => `
<ul><li><h3>Pine</h3><i>blue</i><button>Edit</button></li>
<li><h3>Pine tree</h3><i>pink</i><button>Edit</button></li>
<li><h3>Birch</h3><i>gold</i><button>Edit</button></li></ul>
<dialog aria-label="Editor"><strong></strong><form method="dialog">
<label>Paint<input required></label><button>Save</button></form></dialog>
<script>
const modal=document.querySelector('dialog'),field=document.querySelector('input')
let selected
for (const button of document.querySelectorAll('li button')) button.onclick=()=>{
  selected=${choose}
  modal.querySelector('strong').textContent=selected.firstElementChild.textContent
  field.value=selected.querySelector('i').textContent
  modal.showModal()
}
document.forms[0].onsubmit=()=>{(${save}).querySelector('i').textContent=field.value}
</script>`

test('a window for a different row cannot be generalized even when the titles overlap', async (t) => {
  const app = await generate(t, records("document.querySelector('li')"))
  const action = app.report.identity.actions.find((a) => a.control.row)
  assert.equal(action.secondRow, undefined)
  await app.connect(async (run) => {
    const rows = (await run('web_read')).controls.filter((c) => c.tool).map((c) => c.row)
    assert.deepEqual(rows, ['Pine'])
    assert.equal((await run('web_press_edit', { row: 'Pine tree' })).applied, false)
  })
})

test('opening the right row does not authorize a handler that writes to a different record', async (t) => {
  const app = await generate(t, records(undefined, "document.querySelector('li')"))
  assert.ok(app.report.identity.actions[0].secondRow)
  assert.ok(!app.report.actions.includes('web_press_save'))
  await app.connect(async (run) => {
    const state = await run('web_press_edit', { row: 'Pine tree' })
    assert.equal(tool(state, 'Save'), undefined)
  })
})

test('a divergent third row invalidates the live session instead of reporting success or retrying', async (t) => {
  const app = await generate(
    t,
    records(
      undefined,
      "selected===selected.parentElement.lastElementChild?document.querySelector('li'):selected",
    ),
  )
  assert.ok(app.report.actions.includes('web_press_save'))
  await app.connect(async (run) => {
    await run('web_press_edit', { row: 'Birch' })
    await run('web_set_paint', { value: 'Green' })
    await assert.rejects(run('web_press_save'))
    await assert.rejects(run('web_read'))
  })
})

const aria = `<p id="background">Outside</p><button id="open">Show</button>
<button id="outer">Done</button><output></output>
<section hidden role="dialog" aria-modal="true" aria-labelledby="title">
<h2 id="title">Preview</h2><input aria-labelledby="background">
<button id="inner">Done</button></section>
<script>
const view=document.querySelector('section')
document.getElementById('open').onclick=()=>view.hidden=false
document.getElementById('inner').onclick=()=>view.hidden=true
document.getElementById('outer').onclick=()=>document.querySelector('output').value='Clicked outside'
</script>`
test('same-label ARIA actions are distinct and cannot use a background label or call a stale peer', async (t) => {
  const app = await generate(t, aria)
  await app.connect(async (run) => {
    const start = await run('web_read')
    const outer = tool(start, 'Done')
    const view = await run('web_press_show')
    assert.deepEqual(view.dialog, { title: 'Preview', kind: 'aria' })
    assert.equal(view.controls.length, 1)
    const inner = tool(view, 'Done')
    assert.ok(outer && inner && outer !== inner)
    assert.doesNotMatch(JSON.stringify(view), /Outside/)
    assert.equal((await run(outer)).applied, false)
    assert.equal((await run(inner)).dialogEffect, 'closed')
    assert.equal((await run(inner)).applied, false)
    assert.match((await run(outer)).text, /Clicked outside/)
  })
})

test('read-only mode sees only the initially open dialog, rejects stacked dialogs and never probes', async (t) => {
  const html =
    '<button>Back</button><dialog><button>Next</button></dialog><script>document.querySelector("dialog").showModal()</script>'
  const app = await generate(t, html, { confirmEdit: false })
  assert.deepEqual(app.report.actions, ['web_read'])
  assert.equal(app.report.identity.attempted, 0)
  await app.connect(async (run) => {
    const view = await run('web_read')
    assert.deepEqual(view.dialog, { kind: 'native', title: '' })
    assert.deepEqual(
      view.controls.map((c) => c.label),
      ['Next'],
    )
    assert.equal(tool(view, 'Next'), undefined)
  })
  await assert.rejects(
    generate(
      t,
      html + '<dialog></dialog><script>document.querySelectorAll("dialog")[1].showModal()</script>',
      { confirmEdit: false },
    ),
    /LIVE_WEB_/,
  )
})
