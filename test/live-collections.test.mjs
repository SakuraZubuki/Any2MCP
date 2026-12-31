import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLive, withLive } from '../dist/live/index.js'
import { call } from '../dist/client.js'
import { evidence } from '../dist/live/explore-action.js'

async function page(t, body, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-rows-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const target = body ? join(root, 'fixture.html') : resolve('examples/collections/inventory.html')
  if (body)
    await writeFile(target, '<!doctype html><meta charset=utf-8><title>Records</title>' + body)
  const out = join(root, 'service')
  const grant = { confirmOpen: true, confirmEdit: true, ...options }
  const report = await createLive('explore', target, { ...grant, out })
  return {
    report,
    connect: (fn) =>
      withLive(out, report.pin, grant, (client) =>
        fn((name, input = {}) => call(client, name, input), client),
      ),
  }
}

const list = (remove = 'item.remove()') => `
<form><label>Title<input required maxlength=90></label><button>Add</button></form><ol></ol>
<script>
const input=document.querySelector('input'),list=document.querySelector('ol')
document.forms[0].onsubmit=e=>{
 e.preventDefault()
 const item=document.createElement('li'),heading=document.createElement('h3'),button=document.createElement('button')
 heading.textContent=input.value
 input.value=''
 button.textContent='Remove'
 button.onclick=()=>{${remove}}
 item.append(heading,button)
 list.prepend(item)
}
</script>`
const add = async (run, value) => {
  await run('web_set_title', { value })
  return run('web_press_add')
}
const rows = (v) => v.controls.filter((c) => c.tool === 'web_press_remove').map((c) => c.row)

test('a generated record tool accepts novel exact titles, ignores duplicates and never falls back to the first row', async (t) => {
  const app = await page(t, list())
  const a = app.report.identity.actions.find((a) => a.control.row)
  assert.equal(a.rowEffect, 'unavailable')
  assert.equal(a.secondRow.otherRows, 1)
  assert.notEqual(a.path.at(-1).key, a.secondRow.path.at(-1).key)
  assert.equal(a.secondRow.path.length, 5)
  for (const invalid of [{ otherRows: 0 }, { rowEffect: 'changed' }, { path: a.path }]) {
    assert.ok(!evidence.safeParse({ ...a, secondRow: { ...a.secondRow, ...invalid } }).success)
  }
  await app.connect(async (run, client) => {
    const tools = (await client.listTools()).tools
    const names = tools.filter((t) => t.name === 'web_press_remove')
    assert.equal(names.length, 1)
    assert.deepEqual(names[0].inputSchema.required, ['row'])
    for (const input of [
      {},
      { row: 1 },
      { row: 'A', index: 0 },
      { row: 'A', selector: 'li' },
      { row: '' },
    ]) {
      assert.equal((await client.callTool({ name: names[0].name, arguments: input })).isError, true)
    }
    assert.equal((await run('web_press_remove', { row: 'Sample' })).applied, false)
    const target = '蓝色 [2] " ' + randomUUID()
    await add(run, 'First')
    await add(run, target)
    const view = await add(run, 'Last')
    assert.deepEqual(rows(view), ['Last', target, 'First'])
    for (const row of ['first', '*', '2', target + ' ']) {
      const refused = await run('web_press_remove', { row })
      assert.equal(refused.applied, false)
      assert.equal(refused.text, view.text)
    }
    const result = await run('web_press_remove', { row: target })
    assert.equal(result.applied, true)
    assert.equal(result.row, target)
    assert.equal(result.otherRows, 2)
    assert.deepEqual(rows(result), ['Last', 'First'])
    assert.equal((await run('web_press_remove', { row: target })).applied, false)
    await add(run, 'Cafe\u0301')
    const repeated = await add(run, 'Café')
    assert.deepEqual(rows(repeated), ['Last', 'First'])
    const denied = await run('web_press_remove', { row: 'Café' })
    assert.equal(denied.applied, false)
    assert.equal(denied.text, repeated.text)
  })
  await app.connect(async (run) => assert.deepEqual(rows(await run('web_read')), []))
})

test('reordered and disabled controls keep their typed record identity in an independent MCP session', async (t) => {
  const app = await page(t)
  assert.equal(app.report.actions.length, 5)
  const actions = app.report.identity.actions.filter((a) => a.control.row)
  assert.equal(actions.length, 3)
  assert.ok(actions.every((a) => a.rowEffect === 'changed' && a.secondRow.otherRows === 4))
  await app.connect(async (run, client) => {
    const start = await run('web_read')
    const tool = (state, label, row) =>
      state.controls.find((c) => c.label === label && c.row === row)?.tool
    const quantity = tool(start, '数量', '无反相机')
    assert.equal(tool(start, '减少', '无反相机'), undefined)
    assert.equal(quantity, tool(start, '数量', '三脚架'))
    for (const value of [10, -1, '2', 1.1]) {
      const r = await client.callTool({ name: quantity, arguments: { row: '三脚架', value } })
      assert.equal(r.isError, true)
    }
    await run(quantity, { row: '无反相机', value: 2 })
    const sorted = await run(tool(start, '按押金排序'))
    assert.deepEqual(
      sorted.controls.filter((c) => c.kind === 'number').map((c) => c.row),
      ['三脚架', '无线麦克风', '柔光灯', '定焦镜头', '无反相机'],
    )
    const minus = tool(sorted, '减少', '无反相机')
    assert.equal((await run(minus, { row: '三脚架' })).applied, false)
    const plus = await run(tool(sorted, '增加', '三脚架'), { row: '三脚架' })
    assert.equal(plus.otherRows, 4)
    assert.deepEqual(
      plus.changedValues.find((c) => c.row === '三脚架'),
      { label: '数量', row: '三脚架', value: 1 },
    )
    await run(minus, { row: '无反相机' })
    const end = await run('web_read')
    assert.deepEqual(
      end.controls.filter((c) => c.kind === 'number').map((c) => c.value),
      [1, 0, 0, 0, 1],
    )
    assert.match(end.text, /押金合计\s+¥920/)
  })
})

test('a button that always removes a neighboring item cannot become a general row action', async (t) => {
  const app = await page(t, list('list.lastElementChild.remove()'))
  const a = app.report.identity.actions.find((a) => a.control.row)
  assert.equal(a.secondRow, undefined)
  await app.connect(async (run) => {
    await add(run, 'East')
    const before = await add(run, 'West')
    assert.deepEqual(rows(before), [])
    const denied = await run('web_press_remove', { row: 'West' })
    assert.equal(denied.applied, false)
    assert.equal(denied.text, before.text)
  })
})

test('read-only and scoped catalogs never expose a hidden, nested or ambiguous row action', async (t) => {
  const body =
    '<ul><li><span>One</span><button>Mark</button></li><li><span>Two</span><button>Mark</button></li><li><span hidden>Hidden</span><button>Hide</button></li><li><h3>Many</h3><h3>Titles</h3><button>Other</button></li><li><ul><li><h3>Nested</h3><button>Nested</button></li></ul></li></ul><button>Enabled</button><output></output><script>for(const b of document.querySelectorAll("li button"))b.onclick=()=>b.disabled=true;document.querySelector("body>button").onclick=()=>document.querySelector("output").value="OK"</script>'
  const view = await page(t, body, { confirmEdit: false })
  assert.equal(view.report.identity.attempted, 0)
  await view.connect(async (run) => {
    const state = await run('web_read')
    assert.deepEqual(
      state.controls.map((c) => c.label),
      ['Mark', 'Mark', 'Enabled'],
    )
    assert.ok(!state.controls.some((c) => c.tool))
  })
  const scope = await page(t, body, { only: ['web_press_enabled'] })
  assert.ok(scope.report.identity.actions.some((a) => a.control.row))
  await scope.connect(async (run) => {
    const changed = await run('web_press_enabled')
    assert.ok(changed.controls.filter((c) => c.row).every((c) => !c.tool))
  })
})
