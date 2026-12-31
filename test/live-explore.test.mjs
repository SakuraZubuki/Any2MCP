import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { createLive, liveRuntime, withLive, loadLive } from '../dist/live/index.js'
import { call } from '../dist/client.js'
const grant = { confirmOpen: true, confirmEdit: true }
async function explore(t, body, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-new-page-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'application.html'),
    out = join(root, 'service')
  await writeFile(file, '<!doctype html><meta charset="utf-8"><title>Local app</title>' + body)
  const report = await createLive('explore', file, { ...grant, out, ...options })
  return {
    file,
    out,
    report,
    run: (fn) =>
      withLive(out, report.pin, grant, (client) =>
        fn((name, input = {}) => call(client, name, input), client),
      ),
  }
}
test('cold start learns a gated form and a newly revealed action, never replays samples in the real session', async (t) => {
  const app = await explore(
    t,
    `<form><label>Heading<input required maxlength=55></label>
    <label>Body<textarea required></textarea></label><button>Publish</button></form>
    <aside></aside><button hidden>Undo</button>
    <script>
    const f=document.forms[0], pane=document.querySelector('aside'),undo=document.querySelector('[hidden]')
    f.onsubmit=e=>{e.preventDefault();pane.textContent=f.elements[0].value+' '+f.elements[1].value;f.reset();undo.hidden=false}
    undo.onclick=()=>{pane.textContent='';undo.hidden=true}
    </script>`,
  )
  const { actions, identity } = app.report
  assert.deepEqual(actions, [
    'web_read',
    'web_set_heading',
    'web_set_body',
    'web_press_publish',
    'web_press_undo',
  ])
  assert.ok(identity.views >= 3)
  const submit = identity.actions.find((a) => a.control.submit)
  assert.deepEqual(submit.revealed, ['Undo'])
  assert.notEqual(submit.before, submit.after)
  assert.equal(submit.path.length, 3)
  const id = randomUUID()
  await app.run(async (run, client) => {
    const first = await run('web_read')
    assert.ok(!first.text.includes('Sample'))
    assert.equal(first.controls.at(-1).disabled, true)
    assert.equal((await run('web_press_publish')).applied, false)
    assert.equal((await run('web_press_undo')).applied, false)
    const page = await client.listTools()
    assert.equal(page.tools[0]._meta['any2mcp/visible-controls'], true)
    assert.equal(page.tools.at(-1).annotations.destructiveHint, true)
    const set = await run('web_set_heading', { value: id })
    assert.equal(set.controls.at(-1).tool, undefined)
    const body = await run('web_set_body', { value: '新的一行\n第二行' })
    assert.equal(body.controls.at(-1).tool, 'web_press_publish')
    const post = await run('web_press_publish')
    assert.ok(post.text.includes(id + ' 新的一行 第二行'))
    assert.equal(post.controls[0].value, '')
    assert.equal(post.controls.at(-1).tool, 'web_press_undo')
    assert.ok(!(await run('web_press_undo')).text.includes(id))
  })
  await app.run(async (run) => assert.equal((await run('web_read')).controls.length, 3))
  await writeFile(app.file, '<body>changed</body>')
  await assert.rejects(liveRuntime(app.out, app.report.pin, grant), /LIVE_CHANGED/)
})
test('discovers controls behind a later dropdown option and refuses off-step numbers', async (t) => {
  const app = await explore(
    t,
    `<label>Layout<select><option>Small</option><option>Large</option><option>Custom</option></select></label>
    <section hidden><label>Margin<input type="number" min="2" max="12" step="2" value="2"></label></section>
    <script>document.querySelector('select').onchange=e=>document.querySelector('section').hidden=e.target.value!=='Custom'</script>`,
  )
  assert.deepEqual(app.report.actions, ['web_read', 'web_set_layout', 'web_set_margin'])
  await app.run(async (run, client) => {
    const list = (await client.listTools()).tools
    assert.deepEqual(list[1].inputSchema.properties.value.enum, ['Small', 'Large', 'Custom'])
    assert.equal((await run('web_set_margin', { value: 4 })).applied, false)
    await run('web_set_layout', { value: 'Custom' })
    for (const args of [{ value: 3 }, { value: 14 }, { value: 4, selector: '*' }, { value: '4' }])
      assert.ok((await client.callTool({ name: 'web_set_margin', arguments: args })).isError)
    assert.equal((await run('web_set_margin', { value: 8 })).controls.at(-1).value, 8)
    assert.equal((await run('web_set_margin', { value: 8 })).applied, false)
  })
})
test('read-only generation takes no action and restricted readbacks never offer excluded tools', async (t) => {
  const page = '<label>One<input></label><label>Two<input></label>'
  const readOnly = await explore(t, page, { confirmEdit: false })
  assert.equal(readOnly.report.identity.attempted, 0)
  assert.deepEqual(readOnly.report.actions, ['web_read'])
  const scoped = await explore(t, page, { only: ['web_set_two'] })
  await scoped.run(async (run, client) => {
    assert.deepEqual(
      (await run('web_read')).controls.map((c) => c.tool),
      [undefined, 'web_set_two'],
    )
    assert.equal(
      (await client.callTool({ name: 'web_set_one', arguments: { value: 'secret' } })).isError,
      true,
    )
  })
  await assert.rejects(
    loadLive(scoped.out, scoped.report.pin, { confirmOpen: true }),
    /LIVE_CONFIRM_EDIT/,
  )
  const path = join(scoped.out, 'live.json')
  const manifest = JSON.parse(await readFile(path))
  manifest.identity.actions[0].control.label = 'replaced'
  await writeFile(path, JSON.stringify(manifest))
  await assert.rejects(loadLive(scoped.out, scoped.report.pin, grant), /LIVE_PIN/)
})
test('inert buttons and forbidden effects are omitted while unrelated operations remain available', async (t) => {
  const app = await explore(
    t,
    `<button>Decorative</button><button>Remote</button>
    <button>Show result</button><output></output><script>
    const [a,b,c]=document.querySelectorAll('button')
    b.onclick=()=>fetch('/forbidden')
    c.onclick=()=>document.querySelector('output').value='Ready'
    </script>`,
  )
  assert.deepEqual(app.report.actions, ['web_read', 'web_press_show_result'])
  assert.deepEqual(
    app.report.identity.skipped.map((s) => s.reason),
    ['no_effect', 'blocked'],
  )
  await app.run(async (run) => {
    const r = await run('web_press_show_result')
    assert.match(r.text, /Ready/)
    assert.equal((await run('web_press_show_result')).applied, false)
  })
})
test('retains visible legend colors as text evidence and ignores ambiguous matches', async (t) => {
  const app = await explore(
    t,
    `<style>i{display:inline-block;height:12px;width:12px}.a{background:gold}.b{background:cyan}</style>
   <p><i class=a></i>Delayed</p><p><i class=b></i>Done</p><p><i class=b></i>Other</p>
   <main><span class=a>Bus</span><span class=b>Train</span></main>`,
    { confirmEdit: false },
  )
  await app.run(async (run) =>
    assert.deepEqual((await run('web_read')).highlights, [{ legend: 'Delayed', text: 'Bus' }]),
  )
})

test('the client checks an unsaved form once and never presses on the model’s behalf', async (t) => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const { json } = await import('node:stream/consumers')
  const { runAgent } = await import('../dist/live/agent.js')
  const app = await explore(
    t,
    `<form><label>Tag<input required></label><button>Save</button></form>
    <output></output><script>document.forms[0].onsubmit=e=>{e.preventDefault();document.querySelector('output').value='Stored';e.target.reset()}</script>`,
  )
  const requests = []
  const replies = []
  const endpoint = createServer(async (req, res) => {
    requests.push(await json(req))
    const content = JSON.stringify(replies.shift() ?? { answer: 'stop' })
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
  })
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  t.after(() => {
    endpoint.close()
    endpoint.closeAllConnections()
  })
  for (const draft of [true, false]) {
    requests.length = 0
    replies.push({ tool: 'web_set_tag', input: { value: 'Fresh' } }, { answer: 'Ready' })
    if (!draft) replies.push({ tool: 'web_press_save', input: {} })
    const events = []
    await app.run(async (run, client) => {
      const result = await runAgent(client, {
        endpoint: 'http://127.0.0.1:' + endpoint.address().port,
        model: 'mock',
        goal: draft ? 'Just prepare a draft' : 'Save tag',
        maxSteps: 4,
        observeLivePages: true,
        onEvent: (e) => events.push(e),
      })
      const schema = (i) => JSON.stringify(requests[i].response_format.json_schema.schema)
      assert.doesNotMatch(schema(0), /web_press_save/)
      assert.match(schema(1), /web_press_save/)
      assert.match(requests[2].messages.at(-1).content, /NOT been submitted/)
      assert.equal(events.filter((e) => e.type === 'review').length, 1)
      assert.equal(result.steps.length, draft ? 1 : 2)
      assert.deepEqual(result.pendingForms, draft ? ['web_press_save'] : undefined)
      assert.equal((await run('web_read')).text.includes('Stored'), !draft)
    })
  }
})
