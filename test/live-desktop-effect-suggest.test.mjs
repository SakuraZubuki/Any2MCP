import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { effectPlanner } from '../dist/live/desktop-effect-suggest.js'

const goal = '把整份文档里的各行拼成一段'
const alias = 'test-operator'
const candidate = (id, kind, label, groups = [], data = {}) => ({
  name: 'private_name_' + id,
  title: [...groups, label].join(' › '),
  control: {
    kind,
    label,
    groups,
    identifier: 'private_id',
    path: [101, 102],
    ...data,
  },
})
const document = candidate(1, 'multiline', 'Article', [], { value: 'private_value' })
const slider = candidate(2, 'range', 'Width', [], { min: -10, max: 100 })
const button = candidate(3, 'press', 'Expand')
const merge = candidate(4, 'menu', 'Fuse paragraphs', ['Layout', 'Paragraphs'])
const selection = candidate(5, 'menu', 'Select All', ['Layout'])
const plan = { field: 'f1', helper: 'a2', command: 'a1' }

// Exercise the real completion boundary, but never invoke a model or desktop.
async function fixture(t, replies) {
  const calls = []
  const server = createServer(async (req, res) => {
    const body = await json(req)
    const reply = replies[calls.length]
    calls.push({ route: req.method + ' ' + req.url, body })
    if (reply === null) return res.writeHead(307, { location: '/skip' }).end()
    const content = typeof reply === 'string' ? reply : JSON.stringify(reply)
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const endpoint = 'http://127.0.0.1:' + server.address().port
  return { calls, planner: (task = goal) => effectPlanner(task, endpoint, alias) }
}

test('planner validates explicit local point of inference, model and goal synchronously', () => {
  const local = 'http://127.0.0.1:12345'
  for (const endpoint of [
    undefined,
    'http://localhost:12345',
    'http://127.0.0.1:65536',
    local + '/path',
    local + '?query',
  ])
    assert.throws(() => effectPlanner(goal, endpoint, alias), /LIVE_AGENT_ENDPOINT/)
  for (const model of [undefined, '', '  ', 'x'.repeat(161), 'bad\0alias'])
    assert.throws(() => effectPlanner(goal, local, model), /LIVE_AGENT_OPTIONS/)
  for (const task of ['', ' ', '\u202ewrong', 'a'.repeat(8193)])
    assert.throws(() => effectPlanner(task, local, alias), /LIVE_AGENT_OPTIONS/)
})

test('Chinese goal resolves a qualified command and helper through local IDs, without leaking control details', async (t) => {
  const { planner, calls } = await fixture(t, [{ menu: 'm2' }, plan])
  const p = planner()
  const visible = [slider, button, document]
  assert.equal(await p.menu(['Units', 'Layout'], visible), 'Layout')
  assert.deepEqual(await p.controls([merge, document, button, slider, selection]), [
    document,
    selection,
    merge,
  ])
  assert.equal(calls.length, 2)
  for (const { body, route } of calls) {
    assert.equal(route, 'POST /v1/chat/completions')
    assert.equal(body.model, alias)
    assert.equal(body.response_format.json_schema.strict, true)
    assert.equal(body.response_format.json_schema.schema.additionalProperties, false)
    assert.doesNotMatch(JSON.stringify(body), /private_|identifier|\[101,102\]/)
  }
  const content = calls.map(({ body }) => JSON.parse(body.messages.at(-1).content))
  assert.deepEqual(content[0], {
    goal,
    menus: [
      { id: 'm1', label: 'Units' },
      { id: 'm2', label: 'Layout' },
    ],
    fields: [
      { id: 'f1', kind: 'range', label: 'Width', min: -10, max: 100 },
      { id: 'f2', kind: 'multiline', label: 'Article' },
    ],
    commands: [{ id: 'a1', kind: 'press', label: 'Expand' }],
  })
  assert.deepEqual(content[1].commands, [
    { id: 'a1', kind: 'menu', label: merge.title },
    { id: 'a2', kind: 'menu', label: selection.title },
  ])
  const schema = calls[1].body.response_format.json_schema.schema
  assert.deepEqual(schema.required, ['field', 'helper', 'command'])
  assert.deepEqual(schema.properties.command.enum, ['a1', 'stop'])
  assert.deepEqual(schema.properties.helper.enum, ['none', 'a2'])
})

test('selection is helper-only and is never available for a local edit', async (t) => {
  const all = candidate(9, 'menu', '全选', ['Layout'])
  const similar = candidate(8, 'menu', 'Select All Files', ['Layout'])
  const controls = [document, merge, all, similar]
  const { planner, calls } = await fixture(t, [
    plan,
    { ...plan, command: 'a2', helper: 'none' },
    { ...plan, helper: 'a3' },
    plan,
    plan,
  ])
  const p = planner('将文档中的多行文本合并成一行')
  assert.deepEqual(await p.controls(controls), [document, all, merge])
  assert.equal(await p.controls(controls), null)
  assert.equal(await p.controls(controls), null)
  assert.equal(await p.controls([...controls, selection]), null)
  for (const local of ['将当前行向上移动一行', 'Modify the current line'])
    assert.equal(await planner(local).controls(controls), null)
  assert.equal(calls.length, 5)
  for (const { body } of calls.slice(-2))
    assert.deepEqual(body.response_format.json_schema.schema.properties.helper.enum, ['none'])
})

test('visible button avoids expanding menus, numeric fields cannot take selection helpers', async (t) => {
  const { planner, calls } = await fixture(t, [
    { menu: 'visible' },
    { ...plan, helper: 'none' },
    plan,
  ])
  const p = planner('增大宽度')
  const visible = [slider, button, candidate(6, 'press', 'Shrink')]
  assert.equal(await p.menu(['Layout'], visible), null)
  assert.equal(await p.controls([...visible, merge]), null)
  assert.deepEqual(await p.controls(visible), [slider, button])
  assert.deepEqual(calls[1].body.response_format.json_schema.schema.properties.helper.enum, [
    'none',
  ])
  assert.equal(await p.controls([...visible, document]), null)
})

test('stop, wrong namespace, hidden roots, malformed plans and duplicate IDs never expand scope', async (t) => {
  const menus = [
    { menu: 'stop' },
    { menu: 'visible' },
    { menu: 'Layout' },
    { menu: 'm1', extra: 'x' },
  ]
  const plans = [
    { ...plan, field: 'stop' },
    { ...plan, field: 'a1' },
    { ...plan, command: 'a01' },
    { ...plan, helper: plan.command },
    { ...plan, command: merge.name },
    { ...plan, args: {} },
    { field: 'f1', command: 'a1' },
    '{"field":"f1","helper":"none","command":"a2","command":"a1"}',
    'malformed',
  ]
  const { planner, calls } = await fixture(t, [...menus, { menu: 'm1' }, ...plans])
  const p = planner()
  const controls = [document, merge, selection]
  for (const _ of menus) {
    assert.equal(await p.menu(['Layout'], [document]), undefined)
    assert.equal(await p.controls(controls), null)
  }
  assert.equal(await p.menu(['Layout'], [document]), 'Layout')
  assert.equal(await p.controls([document, candidate(7, 'menu', 'Other', ['Other'])]), null)
  for (const _ of plans) assert.equal(await p.controls(controls), null)
  assert.equal(calls.length, menus.length + plans.length + 1)
})

test('ambiguous previews and invalid field domains abstain before sending labels', async (t) => {
  const { planner, calls } = await fixture(t, [])
  for (const items of [
    [slider, { ...button, name: slider.name }],
    [slider, button, candidate(7, 'press', 'ＥＸＰＡＮＤ')],
    [document, { ...merge, title: 'Forged' }],
    [document, candidate(8, 'menu', 'Missing path')],
    [candidate(9, 'range', 'Invalid', [], { min: 1, max: 3 }), button],
    [document, merge, candidate(10, 'menu', 'Second', ['Tools'])],
    [button],
    [document],
  ])
    assert.equal(await planner().controls(items), null)
  assert.equal(await planner().menu(['Layout', 'LAYOUT'], [document]), undefined)
  assert.equal(calls.length, 0)
})

test('the model endpoint cannot redirect the planning request', async (t) => {
  const { planner, calls } = await fixture(t, [null])
  await assert.rejects(planner().menu(['Layout'], [document]), /LIVE_MODEL_HTTP_307/)
  assert.equal(calls.length, 1)
})
