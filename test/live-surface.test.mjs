import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { launch } from '../dist/browser.js'
import { board, snapshot, WebFailure } from '../dist/live/web-page.js'
import { actOnSurface, inspectSurface } from '../dist/live/surface.js'

let browser
before(async () => {
  browser = await launch()
})
after(async () => {
  await browser?.close()
})
async function fixture(t, html) {
  const requests = []
  const server = createServer((req, res) => {
    requests.push([req.method, req.url])
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end('<!doctype html><meta charset="utf-8"><title>样板</title>' + html)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const doc = await snapshot(browser, 'http://127.0.0.1:' + server.address().port + '/view')
  const b = await board(browser, doc)
  t.after(b.close)
  const read = () => inspectSurface(b)
  const find = async (label) => {
    const found = (await read()).controls.filter((c) => c.label === label)
    assert.equal(found.length, 1, label)
    return found[0]
  }
  const act = async (label, value) => actOnSurface(b, await find(label), value)
  return { b, read, find, act, requests }
}

test('text, textarea, range, number and select use visible labels and real change events', async (t) => {
  const { act, read, find, requests } = await fixture(
    t,
    `
    <label for="x">名称</label><input id="x" placeholder="Nom" minlength="2" maxlength="12">
    <span id="prefix">商品</span> <span id="note">メモ</span>
    <textarea id="y" aria-labelledby="prefix note"></textarea>
    <label>密度 <input id="n" type="number" min="-1" max="2" step="0.25"></label>
    <label>音量 <input id="r" type="range" min="1" max="11" step="2" value="3"><output>3</output></label>
    <label>城市 <select id="s">
      <option value="raw1">上海</option>
      <option value="raw2" label="京都">Kyoto</option>
      <option disabled>大阪</option><option hidden>广州</option>
    </select></label>
    <div>报表汇总</div><p>Final value</p><output id="events"></output>
    <script>
      document.addEventListener('change',e=>{
        document.getElementById('events').textContent+=e.target.id
      })
    </script>`,
  )
  const v = await read()
  assert.equal(v.title, '样板')
  assert.match(v.text, /报表汇总/)
  assert.match(v.text, /Final value/)
  assert.equal(v.controls.length, 5)
  for (const control of v.controls) assert.match(control.key, /^[a-f0-9]{64}$/)
  assert.equal((await find('名称')).hint, 'Nom')
  assert.equal((await find('名称')).minLength, 2)
  assert.equal((await find('名称')).maxLength, 12)
  assert.equal((await find('商品 メモ')).multiline, true)
  assert.equal((await find('密度')).step, 0.25)
  assert.equal((await find('密度')).value, '')
  assert.equal((await find('音量')).value, 3)
  assert.deepEqual((await find('城市')).options, ['上海', '京都'])
  assert.doesNotMatch(JSON.stringify(v), /raw[12]/)
  await act('名称', 'Café 23')
  await act('商品 メモ', '甲\n  乙\t丙')
  await act('密度', -0.75)
  await act('音量', 9)
  await act('城市', '京都')
  assert.deepEqual(
    (await read()).controls.map((c) => c.value),
    ['Café 23', '甲\n  乙\t丙', -0.75, 9, '京都'],
  )
  assert.match((await read()).text, /xynrs/)
  await act('商品 メモ', '')
  assert.equal((await find('商品 メモ')).value, '')
  assert.match((await read()).text, /xynrsy/)
  for (const [name, value] of [
    ['密度', 1.1],
    ['密度', '1'],
    ['音量', 12],
    ['音量', 4],
    ['城市', 'raw1'],
    ['城市', '大阪'],
    ['名称', 'A'],
    ['名称', 'AB\nCD'],
  ])
    await assert.rejects(act(name, value), /LIVE_WEB_INPUT/)
  assert.deepEqual(requests, [['GET', '/view']])
})

test('native and ARIA selections, disclosure, tab and pressed state are read after interaction', async (t) => {
  const { act, read, find } = await fixture(
    t,
    `
    <input type="button" value="触发" id="go">
    <label><input type="checkbox">勾选</label>
    <label><input type="radio" name="paper" checked>普通</label>
    <label><input type="radio" name="paper">彩色</label>
    <button type="button" aria-label="تبديل" role="switch" aria-checked="false">●</button>
    <span tabindex="0" role="checkbox" aria-checked="true">图例</span>
    <span tabindex="0" role="radio" aria-checked="false">右侧</span>
    <div tabindex="0" role="tab" aria-selected="false">Details</div>
    <div tabindex="0" role="button" aria-expanded="false">展开</div>
    <button aria-pressed="false">锁定</button>
    <details><summary>披露</summary><button>更多</button></details>
    <output></output>
    <script>
      document.querySelector('#go').addEventListener('click',()=>document.querySelector('output').textContent='✓')
      for(const attr of ['aria-checked','aria-selected','aria-expanded','aria-pressed'])
        for(const el of document.querySelectorAll('['+attr+']'))
          el.addEventListener('click',()=>el.setAttribute(attr,String(el.getAttribute(attr)!=='true')))
    </script>`,
  )
  const initial = await read()
  assert.ok(!initial.controls.some((c) => c.label === '更多'))
  await act('触发')
  assert.match((await read()).text, /✓/)
  for (const [name, input, expected] of [
    ['勾选', true, true],
    ['彩色', undefined, true],
    ['تبديل', true, true],
    ['图例', false, false],
    ['右侧', undefined, true],
    ['Details', undefined, true],
    ['展开', undefined, true],
    ['锁定', undefined, true],
    ['披露', undefined, true],
  ]) {
    const before = await find(name)
    await act(name, input)
    const now = await find(name)
    assert.equal(now.key, before.key)
    assert.equal(now.value, expected)
  }
  assert.equal((await find('普通')).value, false)
  assert.equal((await find('更多')).kind, 'press')
  await act('图例', false)
  assert.equal((await find('图例')).value, false)
  await assert.rejects(act('图例', 1), /LIVE_WEB_INPUT/)
  await assert.rejects(act('彩色', true), /LIVE_WEB_INPUT/)
})

test('stale controls cannot redirect edits after reorder, duplication, bounds or availability changes', async (t) => {
  const { b, read, act, find } = await fixture(
    t,
    `
    <button id="order">移位</button><button id="next">切换</button>
    <input type="text" aria-label="编号" id="id">
    <select aria-label="级别"><option>甲</option><option>乙</option></select>
    <button id="take">确认</button>
    <script>
      document.getElementById('order').onclick=()=>document.body.prepend(document.getElementById('id'))
      document.getElementById('next').onclick=()=>{
        document.querySelector('select').lastElementChild.textContent='丙'
        document.getElementById('id').readOnly=true
        document.body.append(document.getElementById('take').cloneNode(true))
      }
    </script>`,
  )
  const field = await find('编号'),
    submit = await find('确认'),
    choice = await find('级别')
  await act('移位')
  assert.equal((await find('编号')).key, field.key)
  await actOnSurface(b, field, '设计')
  assert.equal((await find('编号')).value, '设计')
  await act('切换')
  assert.equal((await find('编号')).disabled, true)
  assert.ok(!(await read()).controls.some((c) => c.label === '确认'))
  for (const [c, v] of [
    [field, '写入'],
    [choice, '甲'],
    [submit, undefined],
    [{ ...field, key: 'fake' }, 'abc'],
  ])
    await assert.rejects(actOnSurface(b, c, v), /LIVE_WEB_CONTROL/)
})

test('hidden controls, duplicate options, unlabelled actions, submit and links are excluded', async (t) => {
  const { read, act, requests } = await fixture(
    t,
    `
    <input><button></button><button hidden>不可见</button>
    <div aria-hidden="true"><button>隐藏</button></div>
    <input type="hidden" value="private">
    <select aria-label="多选" multiple><option>1</option></select>
    <select aria-label="重名"><option value="1">一</option><option value="2">一</option></select>
    <a role="button" href="https://example.invalid/">链接</a>
    <form action="/send"><button>提交</button><input type="submit" value="发送"></form>
    <button aria-disabled="true">停用</button><input readonly aria-label="只读">
    <fieldset disabled><input aria-label="禁用"></fieldset>`,
  )
  const initial = await read()
  assert.deepEqual(
    initial.controls.map((c) => c.label),
    ['停用', '只读', '禁用'],
  )
  assert.ok(initial.controls.every((c) => c.disabled))
  assert.doesNotMatch(JSON.stringify(initial), /private/)
  await assert.rejects(act('停用'), /LIVE_WEB_CONTROL/)
  assert.deepEqual(requests, [['GET', '/view']])
})

test('a page with only results is readable and attempted external effects remain blocked', async (t) => {
  const staticPage = await fixture(t, '<p>3.4 minutes</p><output>204</output>')
  const result = await staticPage.read()
  assert.deepEqual(result.controls, [])
  assert.match(result.text, /3.4 minutes/)
  assert.match(result.text, /204/)
  const { act, requests } = await fixture(
    t,
    `<button>测试</button>
    <script>document.querySelector('button').onclick=()=>{try{fetch('/never')}catch{}}</script>`,
  )
  await assert.rejects(
    act('测试'),
    (e) => e instanceof WebFailure && e.message === 'LIVE_WEB_DENIED',
  )
  assert.deepEqual(requests, [['GET', '/view']])
})

test('ordinary JS form buttons follow current form validity and submit only through a local handler', async (t) => {
  const { b, find, read, act, requests } = await fixture(
    t,
    `
    <form>
      <label>标题 <input required></label>
      <label>明细 <textarea required></textarea></label>
      <button>记录</button>
      <input type="submit" value="备选">
    </form>
    <output></output>
    <script>
      const editor=document.querySelector('form')
      editor.addEventListener('submit',event=>{
        event.preventDefault()
        document.querySelector('output').textContent=[editor.elements[0].value,editor.elements[1].value].join(' / ')
        editor.reset()
      })
    </script>`,
  )
  const create = await find('记录')
  assert.equal(create.submit, true)
  assert.equal(create.disabled, true)
  assert.equal((await find('备选')).submit, true)
  await assert.rejects(actOnSurface(b, create), /LIVE_WEB_CONTROL/)
  await act('标题', '选择纸张')
  assert.equal((await find('记录')).disabled, true)
  await act('明细', '二十张')
  assert.equal((await find('记录')).disabled, false)
  assert.equal((await find('记录')).key, create.key)
  await actOnSurface(b, create)
  assert.match((await read()).text, /选择纸张 \/ 二十张/)
  assert.equal((await find('备选')).disabled, true)
  await act('标题', '装订')
  await act('明细', '三份')
  await act('备选')
  assert.match((await read()).text, /装订 \/ 三份/)
  assert.deepEqual(requests, [['GET', '/view']])
})

test('excluded form destinations, override attributes and sensitive fields cannot offer a submit action', async (t) => {
  const { read } = await fixture(
    t,
    `
    <form action=""><button>地址</button></form>
    <form target="_blank"><input type="submit" value="目标"></form>
    <form method="post"><button>提交</button></form>
    <form><button formaction="/write">覆盖地址</button></form>
    <form><button formmethod="get">覆盖方法</button></form>
    <form><input type="hidden" name="reference"><button>隐藏输入</button></form>
    <form><input autocomplete="one-time-code" aria-label="One time code"><button>凭据</button></form>
    <form><label>验证码<input></label><button>受限提交</button></form>
    <button type="reset">还原</button>
    <input type="reset" value="重置">`,
  )
  assert.deepEqual((await read()).controls, [])
})

test('native form navigation remains blocked without an application preventDefault', async (t) => {
  const { act, requests } = await fixture(t, '<form><button>尝试提交</button></form>')
  await assert.rejects(
    act('尝试提交'),
    (e) => e instanceof WebFailure && e.message === 'LIVE_WEB_DENIED',
  )
  assert.deepEqual(requests, [['GET', '/view']])
})

test('dialog form submit and reset are scoped to a native modal, without navigation or hidden controls', async (t) => {
  const { act, find, read, requests } = await fixture(
    t,
    `
  <form id="external" method="dialog"><button>Outside</button></form>
  <button id="start">Open</button>
  <dialog aria-label="Pick one">
    <form method="dialog">
      <label>Color<select><option></option><option>Blue</option><option>Gold</option></select></label>
      <button type="reset">Clear</button><button>Confirm</button>
    </form>
    <button type="reset" form="external">Reset outside</button>
    <button form="external">Submit outside</button>
    <form method="dialog" action="/"><button>Destination</button></form>
    <form method="dialog"><button formmethod="post">Override</button></form>
    <form method="dialog"><input type="hidden"><button>Has hidden</button></form>
    <form method="post"><button>Post</button></form>
  </dialog>
  <script>
  const d=document.querySelector('dialog')
  document.getElementById('start').onclick=()=>d.showModal()
  d.querySelector('button').onclick=()=>d.close()
  </script>`,
  )
  assert.deepEqual(
    (await read()).controls.map((c) => c.label),
    ['Open'],
  )
  await act('Open')
  const view = await read()
  assert.deepEqual(
    view.controls.map((c) => c.label),
    ['Color', 'Clear', 'Confirm'],
  )
  assert.doesNotMatch(view.text, /Blue|Gold/)
  assert.deepEqual((await find('Color')).options, ['Blue', 'Gold'])
  await act('Color', 'Blue')
  await act('Confirm')
  assert.equal((await read()).dialog, undefined)
  await act('Open')
  assert.equal((await find('Color')).value, 'Blue')
  await act('Color', 'Gold')
  await act('Clear')
  await act('Open')
  assert.equal((await find('Color')).value, '')
  assert.deepEqual(requests, [['GET', '/view']])
})

test('a submit handler changing dialog submission into navigation stays denied', async (t) => {
  const { act, requests } = await fixture(
    t,
    `
  <dialog><form method="dialog"><button>Done</button></form></dialog>
  <script>
   document.querySelector('dialog').showModal()
   document.forms[0].onsubmit=()=>{document.forms[0].method='post'}
  </script>`,
  )
  await assert.rejects(act('Done'), /LIVE_WEB_DENIED/)
  assert.deepEqual(requests, [['GET', '/view']])
})
