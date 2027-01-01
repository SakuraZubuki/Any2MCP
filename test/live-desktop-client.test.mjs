import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { Command } from 'commander'
import { runAgent } from '../dist/live/agent.js'
import { liveCommands, readBack } from '../dist/live/cli.js'
import { bindClock, clockWindow, inspect, locate } from '../dist/live/desktop.js'

test('a clock requires distinct cold starts and leaves all other evidence in the view', async () => {
  const first = {
    title: 'Empty',
    controls: [{ kind: 'multiline', value: '', disabled: false, path: [1], label: 'Body' }],
    lines: ['00:00:00', '12:01:36', 'Words: 0'],
    clock: { line: 1, path: [3, 4], identifier: 'Status.Label' },
  }
  const second = { ...first, lines: ['00:00:00', '12:01:39', 'Words: 0'] }
  let current = second
  const host = {
    view: second,
    read: async () => current,
    act: async (_target, _value, strict) => {
      assert.equal(strict, true)
      return current
    },
  }
  const early = { ...host, view: { ...second, title: '' } }
  const ready = await clockWindow(early)
  assert.equal(ready.view.title, 'Empty')
  await assert.rejects(
    clockWindow({ ...early, read: async () => ({ ...second, clock: undefined }) }),
    /DESKTOP_CHANGED/,
  )
  const checked = bindClock(ready, first, true)
  assert.deepEqual(checked.view.lines, ['00:00:00', 'Words: 0'])
  assert.deepEqual(checked.view.clock, first.clock)
  for (const view of [
    first,
    { ...second, clock: undefined },
    { ...second, clock: { ...first.clock, path: [3, 5] } },
    { ...second, title: 'Other' },
    { ...second, menus: [] },
    { ...second, lines: ['00:00:00', '12:01:39', 'Unsaved'] },
    { ...second, controls: [{ ...first.controls[0], value: 'Existing' }] },
    { ...second, controls: [{ ...first.controls[0], path: [2] }] },
    { ...second, controls: [...first.controls, { kind: 'press' }] },
  ])
    assert.throws(() => bindClock({ ...host, view }, first, true), /DESKTOP_CHANGED/)
  current = { ...second, lines: ['00:00:00', '12:02:00', 'Words: 1'] }
  assert.deepEqual((await checked.act(first.controls[0], 'Example')).lines, [
    '00:00:00',
    'Words: 1',
  ])
  current = { ...second, clock: undefined }
  await assert.rejects(checked.read(), /DESKTOP_CHANGED/)
  await assert.rejects(checked.act(first.controls[0], 'Test'), /DESKTOP_CHANGED/)
})

// Synthetic bridge snapshots, before the agent-facing control projection.
const snapshot = (...controls) => ({ title: 'Studio', controls, lines: [], menus: ['Review'] })
const apply = {
  kind: 'press',
  role: 'AXButton',
  groups: ['Left'],
  label: 'Apply',
  identifier: 'apply',
  path: [0, 1],
  disabled: false,
}
const menu = {
  kind: 'menu',
  role: 'AXMenuItem',
  groups: ['Review', 'Draft'],
  label: 'Apply',
  identifier: '',
  path: [2, 0, 3, 0, 1],
  disabled: false,
}

test('desktop projections distinguish identical captions by group and menu ancestry', () => {
  const right = { ...apply, groups: ['Right'], path: [1, 1] }
  const proof = { ...menu, groups: ['Review', 'Proof'], path: [2, 0, 4, 0, 1] }
  const controls = [apply, right, menu, proof]
  const candidates = inspect(snapshot(...controls))
  assert.deepEqual(
    candidates.map(({ name, title }) => [name, title]),
    [
      ['desktop_press_left_apply', 'Left › Apply'],
      ['desktop_press_right_apply', 'Right › Apply'],
      ['desktop_menu_review_draft_apply', 'Review › Draft › Apply'],
      ['desktop_menu_review_proof_apply', 'Review › Proof › Apply'],
    ],
  )
  const reread = snapshot(proof, menu, right, apply)
  candidates.forEach(({ control }, i) => assert.equal(locate(reread, control), controls[i]))
})

test('desktop projections reject duplicate captions even if identifiers, paths or roles differ', () => {
  for (const original of [apply, menu]) {
    const [{ control }] = inspect(snapshot(original))
    for (const duplicate of [
      { ...original },
      { ...original, path: [8], identifier: 'other' },
      { ...original, path: [1], disabled: true },
      { ...apply, groups: original.groups, role: 'AXRadioButton', kind: 'radio', value: false },
      { ...apply, groups: undefined, label: [...original.groups, original.label].join(' › ') },
    ]) {
      const ambiguous = snapshot(original, duplicate)
      assert.deepEqual(inspect(ambiguous), [])
      assert.equal(locate(ambiguous, control), undefined)
    }
  }
})

test('desktop projections bind the full structure even when displayed text is unchanged', () => {
  const [{ control }] = inspect(snapshot(menu))
  assert.equal(locate(snapshot(), control), undefined)
  for (const changed of [
    { path: [2, 0, 3, 0, 2] },
    { label: 'Accept' },
    { identifier: 'apply' },
    { groups: ['Review', 'Final'] },
    { groups: ['Review › Draft'] },
    { groups: undefined },
    { role: 'AXButton' },
    { kind: 'press' },
    { role: 'AXButton', kind: 'press' },
    { path: [] },
    { min: 0, max: 100 },
  ])
    assert.equal(locate(snapshot({ ...menu, ...changed }), control), undefined)
  const slider = { ...apply, kind: 'range', role: 'AXSlider', min: 1, max: 10, value: '2' }
  const [range] = inspect(snapshot(slider))
  const next = { ...slider, disabled: true, value: '3' }
  assert.equal(locate(snapshot(next), range.control), next)
  assert.equal(locate(snapshot({ ...slider, max: 100 }), range.control), undefined)
})

test('desktop projections block NFC ambiguity in both labels and groups without rebinding', () => {
  for (const original of [
    { ...apply, label: 'Café' },
    { ...menu, groups: ['Review', 'Café'] },
  ]) {
    const equivalent = {
      ...original,
      label: original.label.normalize('NFD'),
      groups: original.groups.map((s) => s.normalize('NFD')),
    }
    const [{ control }] = inspect(snapshot(original))
    const both = snapshot(original, { ...equivalent, path: [5, 0, 1] })
    assert.deepEqual(inspect(both), [])
    assert.equal(locate(both, control), undefined)
    assert.equal(locate(snapshot(equivalent), control), undefined)
  }
})

// Only parse command options. No desktop app, model or real user data is used.
test('only live-desktop offers control approvals and never accepts browser flags', () => {
  const get = (name) => {
    const program = new Command()
    liveCommands(program)
    return program.commands.find((c) => c.name() === name)
  }
  const desk = get('live-desktop')
  const options = [
    '--confirm-open',
    '--confirm-edit',
    '--allow-control',
    'Name',
    '--allow-control',
    'Copy',
    '--only',
    'desktop_set_name',
    '--out',
    'new',
  ]
  assert.deepEqual(desk.parseOptions(options).unknown, [])
  assert.deepEqual(desk.opts().allowControl, ['Name', 'Copy'])
  assert.deepEqual(desk.opts().only, ['desktop_set_name'])
  assert.ok(desk.opts().confirmOpen && desk.opts().confirmEdit)
  assert.equal(desk.opts().confirmTrials, undefined)
  const batch = get('live-desktop')
  batch.parseOptions(['--approve-visible', 'a'.repeat(64), '--confirm-trials'])
  assert.equal(batch.opts().approveVisible, 'a'.repeat(64))
  assert.equal(batch.opts().confirmTrials, true)
  const discovery = get('live-desktop')
  const approval = 'b'.repeat(64)
  assert.deepEqual(
    discovery.parseOptions(['--discover-operations', '--approve-operations', approval]).unknown,
    [],
  )
  assert.equal(discovery.opts().discoverOperations, true)
  assert.equal(discovery.opts().approveOperations, approval)
  const effects = get('live-desktop')
  assert.deepEqual(effects.parseOptions(['--discover-effects']).unknown, [])
  assert.equal(effects.opts().discoverEffects, true)
  for (const flag of ['--visible', '--asset'])
    assert.ok(desk.parseOptions([flag]).unknown.includes(flag))
  for (const family of ['web', 'code', 'explore']) {
    const cmd = get('live-' + family)
    assert.ok(cmd.parseOptions(['--allow-control', 'X']).unknown.length)
    assert.ok(cmd.parseOptions(['--approve-visible', 'x']).unknown.length)
    assert.ok(cmd.parseOptions(['--confirm-trials']).unknown.length)
    for (const flag of ['--discover-operations', '--approve-operations', '--discover-effects'])
      assert.ok(cmd.parseOptions([flag]).unknown.includes(flag))
  }
})

const reader = (name = 'desktop_read') => ({
  name,
  _meta: { 'any2mcp/visible-controls': true },
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: {} },
})
const setter = (name) => ({
  name,
  annotations: { readOnlyHint: false },
  inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
})
const view = (title, controls = []) => ({ title, text: 'Visible ' + title, controls })
const field = (tool, value = '') => ({ label: 'Name', kind: 'text', value, ...(tool && { tool }) })
const answer = { answer: 'Done.' }
const clientFor = (tools, result) => ({
  listTools: async () => ({ tools }),
  callTool: async ({ name, arguments: input }) => ({
    structuredContent: result(name, input),
    content: [],
  }),
})

async function fixture(t, tools, result, decisions) {
  const requests = [],
    calls = []
  const client = clientFor(tools, (name, input) => {
    calls.push({ name, input })
    return result(name, input)
  })
  const server = createServer(async (req, res) => {
    const request = await json(req)
    requests.push(request)
    const decision = decisions[requests.length - 1] ?? answer
    const content = JSON.stringify(typeof decision === 'function' ? decision(request) : decision)
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const run = (goal = 'Read the name.', maxSteps = 4) =>
    runAgent(client, {
      endpoint: 'http://127.0.0.1:' + server.address().port,
      model: 'test',
      goal,
      maxSteps,
      observeLivePages: true,
    })
  const schema = (i) => JSON.stringify(requests[i].response_format.json_schema.schema)
  return { calls, requests, run, schema }
}

test('a verified read-only desktop observation can answer without repeating the read', async (t) => {
  const id = randomUUID()
  const state = view('Card', [field(undefined, id)])
  const f = await fixture(t, [reader()], () => state, [
    (request) => ({
      answer: /[a-f0-9-]{36}/.exec(request.messages.at(-1).content)?.[0] ?? 'missing',
    }),
  ])
  assert.deepEqual(await f.run(), { answer: id, initial: { desktop_read: state }, steps: [] })
  assert.deepEqual(f.calls, [{ name: 'desktop_read', input: {} }])
})

test('editable services cannot claim success from the automatic observation alone', async (t) => {
  const f = await fixture(
    t,
    [reader(), setter('desktop_set_name')],
    () => view('Card', [field('desktop_set_name')]),
    [answer, answer],
  )
  await assert.rejects(f.run('Type a new name.'), /LIVE_AGENT_NO_CALLS/)
  assert.equal(f.requests.length, 2)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].name, 'desktop_read')
})

test('desktop observers are trusted only with metadata and read-only permission', async (t) => {
  for (const bad of [
    { ...reader(), _meta: {} },
    { ...reader(), annotations: { readOnlyHint: false } },
    { ...reader('first_desktop_read') },
  ]) {
    const f = await fixture(t, [bad, setter('desktop_set_name')], () => assert.fail(), [])
    await assert.rejects(f.run(), /LIVE_AGENT_CATALOG/)
    assert.equal(f.calls.length + f.requests.length, 0)
  }
})

test('two desktop states select independent scopes, skip disabled actions, and update after edits', async (t) => {
  const target = 'second_desktop_set_name'
  const first = 'first_desktop_set_name'
  const id = randomUUID()
  const f = await fixture(
    t,
    [reader('first_desktop_read'), setter(first), reader('second_desktop_read'), setter(target)],
    (name, input) => {
      if (name === 'first_desktop_read')
        return view('From', [{ ...field(first, id), disabled: true }])
      if (name === 'second_desktop_read') return view('To', [field(target)])
      assert.equal(name, target)
      return { ...view('To', [field(undefined, input.value)]), applied: true }
    },
    [
      { tool: first, input: { value: 'unexpected' } },
      { tool: target, input: { value: id } },
      { tool: target, input: { value: 'unexpected' } },
      answer,
    ],
  )
  const result = await f.run('Copy Name from the first window to the second.')
  assert.doesNotMatch(f.schema(0), /first_desktop_set_name/)
  assert.match(f.schema(0), /second_desktop_set_name/)
  assert.doesNotMatch(f.schema(2), /desktop_set_name/)
  assert.deepEqual(
    f.calls.map((c) => c.name),
    ['first_desktop_read', 'second_desktop_read', target],
  )
  assert.equal(result.steps.length, 1)
  assert.equal(result.steps[0].output.controls[0].value, id)
})

test('views cannot delegate to another source or advertise unapproved actions', async (t) => {
  for (const tool of ['second_desktop_set_name', 'first_desktop_set_missing', 'web_set_name']) {
    const f = await fixture(
      t,
      [
        reader('first_desktop_read'),
        reader('second_desktop_read'),
        setter('second_desktop_set_name'),
        reader('web_read'),
        setter('web_set_name'),
      ],
      () => view('From', [field(tool)]),
      [],
    )
    await assert.rejects(f.run(), /LIVE_AGENT_VIEW/)
    assert.equal(f.requests.length, 0)
    assert.equal(f.calls.length, 1)
  }
})

test('both desktop catalogs may include 64 controls plus a reader, with inactive controls omitted', async (t) => {
  const tools = ['first_', 'second_'].flatMap((prefix) => [
    reader(prefix + 'desktop_read'),
    ...Array.from({ length: 64 }, (_, n) => setter(prefix + 'desktop_set_' + n)),
  ])
  const f = await fixture(t, tools, () => view('Card'), [
    { tool: 'first_desktop_read', input: {} },
    answer,
  ])
  await f.run()
  assert.doesNotMatch(f.schema(0), /desktop_set_/)
  assert.match(f.schema(0), /second_desktop_read/)
  assert.equal(f.calls.length, 3)
})

test('web and desktop observers coexist with the original names and the editor needs no pre-read', async (t) => {
  const f = await fixture(
    t,
    [
      reader('web_read'),
      setter('web_set_name'),
      reader(),
      setter('desktop_set_name'),
      { ...reader('code_read'), _meta: undefined },
    ],
    (name) => {
      if (name === 'web_read') return view('Web')
      if (name === 'desktop_read') return view('App', [field('desktop_set_name')])
      assert.equal(name, 'code_read')
      return { text: 'Document' }
    },
    [{ tool: 'code_read', input: {} }, answer],
  )
  const result = await f.run('Read the editor document.')
  assert.deepEqual(
    f.calls.map((c) => c.name),
    ['web_read', 'desktop_read', 'code_read'],
  )
  assert.match(f.schema(0), /desktop_set_name/)
  assert.doesNotMatch(f.schema(0), /web_set_name/)
  assert.equal(result.steps[0].output.text, 'Document')
})

test('desktop final evidence uses an independent state read and never requires a screenshot', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-desktop-read-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const one = view('One', [{ label: 'Done', kind: 'check', value: true }])
  const two = view('Two', [field('desktop_set_name', 'Other')])
  const window = (state) => ({
    kind: 'desktop',
    code: false,
    client: clientFor([], (name) => {
      assert.equal(name, 'desktop_read')
      return state
    }),
  })
  await assert.rejects(readBack(dir, window({ text: 'partial' })), /LIVE_READBACK/)
  assert.deepEqual(await readBack(dir, window(one), 'web'), one)
  assert.deepEqual(await readBack(dir, window(two), 'desktop'), two)
  assert.deepEqual((await readdir(dir)).sort(), ['desktop.json', 'other-desktop.json'])
  for (const [name, expected] of [
    ['desktop', one],
    ['other-desktop', two],
  ]) {
    assert.deepEqual(JSON.parse(await readFile(join(dir, name + '.json'), 'utf8')), expected)
  }
  await assert.rejects(readBack(dir, window(two)), /EEXIST/)
})

test('an early answer after only one edit gets one review, never an automatic edit', async (t) => {
  const desktop = 'desktop_set_name',
    web = 'web_set_name'
  const f = await fixture(
    t,
    [reader(), setter(desktop), reader('web_read'), setter(web)],
    (name, input) => {
      if (name.endsWith('_read')) return view('From', [field(name === 'web_read' ? web : desktop)])
      return { ...view('Updated', [field(name, input.value)]), applied: true }
    },
    [
      { tool: desktop, input: { value: 'Desk' } },
      answer,
      (request) => {
        assert.match(request.messages.at(-1).content, /NO edits/)
        return { tool: web, input: { value: 'Board' } }
      },
      answer,
    ],
  )
  const r = await f.run('Change both names.')
  assert.deepEqual(
    r.steps.map((s) => s.tool),
    [desktop, web],
  )
  assert.equal(f.calls.length, 4)
})

test('an invalid numeric continuation never reaches the app, and a second display read must agree before handoff', async (t) => {
  const key = (label) => 'first_desktop_press_' + label
  const editor = 'second_desktop_set_document'
  const choices = ['2', '8', '4', '7', 'add', 'result']
  const controls = [...'0123456789', 'add', 'result'].map((label) => ({
    label,
    kind: 'press',
    ...(choices.includes(label) ? { tool: key(label) } : {}),
  }))
  const buttons = choices.map((label) => ({
    name: key(label),
    annotations: { readOnlyHint: false },
    inputSchema: { type: 'object', properties: {} },
  }))
  const tools = [
    reader('first_desktop_read'),
    reader('second_desktop_read'),
    ...buttons,
    setter(editor),
  ]
  for (const [acknowledged, actual] of [
    ['75', '75'],
    ['2894', '2894'],
    ['75', '2894'],
  ]) {
    let text = '',
      written
    const fake = await fixture(
      t,
      tools,
      (name, input) => {
        if (name === 'second_desktop_read') return view('Blank', [field(editor)])
        if (name === editor) {
          written = input.value
          return { ...view('Draft', [field(editor, written)]), applied: true }
        }
        if (name === 'first_desktop_read')
          return { title: 'Pad', controls, text: text === acknowledged ? actual : text }
        if (name === key('result')) text = acknowledged
        else text += name === key('add') ? '+' : name.slice(-1)
        return { title: 'Pad', controls, applied: true, text }
      },
      [
        ...['2', '8', '4', 'add', '4', '7', 'result'].map((label) => ({
          tool: key(label),
          input: {},
        })),
        { tool: editor, input: { value: '75' } },
        answer,
      ],
    )
    const attempt = fake.run('在第一个窗口计算 28 加 47，将屏幕结果写入第二个文档。', 10)
    if (acknowledged === '75' && actual === '75') {
      const result = await attempt
      assert.deepEqual(result.checkedDisplay, { reader: 'first_desktop_read', text: '75' })
      assert.equal(written, '75')
      assert.deepEqual(
        fake.calls.slice(-2).map((c) => c.name),
        ['first_desktop_read', editor],
      )
    } else {
      await assert.rejects(attempt, /LIVE_AGENT_RESULT/)
      assert.equal(written, undefined)
    }
    assert.deepEqual(
      fake.calls.filter((c) => c.name.includes('_press_')).map((c) => c.name),
      ['2', '8', 'add', '4', '7', 'result'].map(key),
    )
  }
})

test('spoken keys require exact presses and read a single result field independently of status', async (t) => {
  const labels = 'Zero One Two Three Four Five Six Seven Eight Nine Add Equals'.split(' ')
  const pad = labels.map((label) => ({
    kind: 'press',
    label,
    tool: 'desktop_press_' + label.toLowerCase(),
  }))
  const entry = 'desktop_set_field'
  const tools = [
    reader(),
    setter(entry),
    ...pad.map(({ tool: name }) => ({
      name,
      annotations: { readOnlyHint: false },
      inputSchema: { type: 'object', properties: {} },
    })),
  ]
  for (const scenario of ['match', 'changed', 'renamed', 'collision']) {
    let value = ''
    const fixturePad = scenario === 'collision' ? [...pad, { kind: 'press', label: '1' }] : pad
    const f = await fixture(
      t,
      tools,
      (name) => {
        const reading = name === 'desktop_read'
        const final = reading && value === '3'
        if (!reading) value = name.endsWith('_equals') ? '3' : '1+2'
        const result = {
          kind: 'text',
          label: final && scenario === 'renamed' ? 'Other' : 'Display',
          value: final && scenario === 'changed' ? '8' : value,
          tool: entry,
        }
        return {
          title: 'Calculator',
          text: 'MODE',
          controls: [...fixturePad, result],
          applied: !reading,
        }
      },
      [
        { tool: entry, input: { value: '1+2' } },
        ...[1, 10, 2, 11].map((i) => ({ tool: pad[i].tool, input: {} })),
        answer,
      ],
    )
    const run = f.run('计算 1 + 2。', 6)
    if (scenario === 'match')
      assert.deepEqual((await run).checkedDisplay, { reader: 'desktop_read', text: '3' })
    else
      await assert.rejects(
        run,
        scenario === 'collision' ? /LIVE_AGENT_KEYPAD/ : /LIVE_AGENT_RESULT/,
      )
    assert.deepEqual(
      f.calls.map((c) => c.name),
      scenario === 'collision'
        ? ['desktop_read']
        : ['desktop_read', ...[1, 10, 2, 11].map((i) => pad[i].tool), 'desktop_read'],
    )
  }
})

test('only observed numeric directions can exclude an opposite action before dispatch', async (t) => {
  const command = (n, direction) => ({
    ...setter('desktop_effect_press_' + n),
    _meta: { 'any2mcp/observed-direction': direction },
  })
  const up = command('alpha', 'increase'),
    down = command('beta', 'decrease')
  const tools = [reader(), up, down]
  const state = (text = '') => ({
    title: 'untitled',
    text,
    controls: [
      { kind: 'result', label: 'Size', value: text },
      ...[up, down].map((t) => ({ kind: 'operation', label: 'press', tool: t.name })),
    ],
  })
  const requested = (t) => ({ tool: t.name, input: { value: '29' } })
  for (const [goal, correct, wrong] of [
    ['设为 29，然后缩小一次', down, up],
    ['Zoom in once from 29', up, down],
  ]) {
    const f = await fixture(
      t,
      tools,
      (name) =>
        name === 'desktop_read'
          ? state()
          : { ...state('observed'), applied: true, verification: 'repeat' },
      [requested(wrong), requested(correct), answer],
    )
    await f.run(goal)
    assert.deepEqual(
      f.calls.map((x) => x.name),
      ['desktop_read', correct.name],
    )
    assert.ok(!f.schema(0).includes(wrong.name))
    assert.ok(f.schema(0).includes(correct.name))
  }
  for (const goal of ['把 29 放大后缩小', 'Increase 29 and 30', '不要缩小 29', 'Read the size']) {
    const f = await fixture(t, tools, () => state(), [{ tool: 'desktop_read', input: {} }, answer])
    await f.run(goal)
    for (const tool of [up, down]) assert.ok(f.schema(0).includes(tool.name))
  }
})

async function integerForm(t, keys, decisions = []) {
  const name = 'desktop_form_output_from_' + keys.join('_')
  const integer = {
    type: 'string',
    description: 'Integer string within 0 to 255',
    pattern: '^(?:0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])$',
  }
  const form = {
    ...setter(name),
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(keys.map((k) => [k, integer])),
      required: keys,
    },
  }
  const f = await fixture(
    t,
    [reader(), form],
    (tool) => {
      const read = tool === 'desktop_read'
      const text = read ? '' : 'observed'
      return {
        title: 'Example',
        text,
        controls: [
          { kind: 'result', label: 'Output', value: text },
          { kind: 'operation', label: 'Calculate', tool: name },
        ],
        ...(!read && { applied: true, verification: 'repeat' }),
      }
    },
    decisions.length
      ? [...decisions.map((input) => ({ tool: name, input })), answer]
      : [{ tool: 'desktop_read', input: {} }, answer],
  )
  const grammar = (i) =>
    JSON.parse(f.schema(i)).anyOf.find((item) => item.properties.tool?.enum[0] === name).properties
      .input.properties
  return { ...f, name, grammar }
}

test('named integer form arguments constrain the grammar and reject swaps before the first edit', async (t) => {
  for (const [goal, correct, swapped] of [
    [
      '请在颜色选择器中用红色 29、绿色 170、蓝色 99 生成十六进制颜色代码。',
      { blue: '99', green: '170', red: '29' },
      { blue: '29', green: '170', red: '99' },
    ],
    [
      'Set columns to 17 and rows to 42.',
      { rows: '42', columns: '17' },
      { rows: '17', columns: '42' },
    ],
  ]) {
    const f = await integerForm(t, Object.keys(correct), [swapped, correct])
    const result = await f.run(goal)
    assert.deepEqual(f.calls, [
      { name: 'desktop_read', input: {} },
      { name: f.name, input: correct },
    ])
    assert.equal(result.steps.length, 1)
    const expected = Object.fromEntries(Object.entries(correct).map(([k, v]) => [k, { enum: [v] }]))
    for (const i of [0, 1]) assert.deepEqual(f.grammar(i), expected)
  }
})

test('named integer form arguments never override the original range pattern', async (t) => {
  const outside = { rows: '256', columns: '17' }
  const f = await integerForm(t, Object.keys(outside), [outside, outside, outside])
  await assert.rejects(f.run('Use rows 256, columns 17.'), /LIVE_AGENT_INVALID_ACTION/)
  assert.deepEqual(f.calls, [{ name: 'desktop_read', input: {} }])
})

test('named integer form arguments leave negated, ambiguous or fractional requests unbound', async (t) => {
  for (const goal of [
    'Do not set rows to 42 and columns to 17.',
    'Set rows 42 and columns 17, then inspect rows.',
    'Use rows 42, columns 17, then rows 33, columns 11.',
    'Set rows to 42.5 and columns to 17.',
  ]) {
    const f = await integerForm(t, ['rows', 'columns'])
    await f.run(goal)
    assert.deepEqual(f.grammar(0), { rows: { type: 'string' }, columns: { type: 'string' } })
  }
})

for (const tool of ['desktop_task_label', 'desktop_form_label']) {
  test(
    'a repeated ' + tool + ' call reads the current result without applying the same edit twice',
    async (t) => {
      const task = (value) => ({ tool, input: { value } })
      const state = (text) => ({
        title: 'Example',
        text,
        controls: [
          { kind: 'result', label: 'Output', value: text },
          { kind: 'operation', label: 'Label', tool },
        ],
      })
      let current = ''
      const f = await fixture(
        t,
        [reader(), setter(tool)],
        (name, input) => {
          if (name === 'desktop_read') return state(current)
          current = 'item ' + input.value
          return { ...state(current), applied: true, verification: 'repeat' }
        },
        [task('A'), task('A'), task('B'), answer],
      )
      const result = await f.run('Use the label task once for A and once for B.')
      assert.deepEqual(
        result.steps.map((s) => s.output.text),
        ['item A', 'item B'],
      )
      assert.equal(result.skippedTaskRepeats, 1)
      assert.deepEqual(
        f.calls.map((c) => c.name),
        ['desktop_read', tool, 'desktop_read', tool],
      )
    },
  )
}

test('a repeated composed task checks both the handoff and the replay trace before skipping another edit', async (t) => {
  const tool = 'desktop_task_trim_then_uppercase'
  const action = { tool, input: { value: 'Lake ' } }
  for (const key of ['handoffSha256', 'traceSha256', undefined]) {
    let count = 0
    const f = await fixture(
      t,
      [reader(), setter(tool)],
      (name) => {
        const result = {
          ...view('Chain', [{ kind: 'operation', label: 'Run', tool }]),
          text: 'LAKE',
          verification: 'chain',
          handoffSha256: 'a'.repeat(64),
          traceSha256: 'b'.repeat(64),
        }
        if (name === tool) return { ...result, applied: true }
        if (!count++) return { ...result, text: '' }
        return key ? { ...result, [key]: 'e'.repeat(64) } : result
      },
      [action, action, answer],
    )
    if (key) await assert.rejects(f.run('Trim Lake and uppercase it.'), /LIVE_AGENT_TASK_CHANGED/)
    else assert.equal((await f.run('Trim Lake and uppercase it.')).skippedTaskRepeats, 1)
    assert.deepEqual(
      f.calls.map((c) => c.name),
      ['desktop_read', tool, 'desktop_read'],
    )
  }
})

test('a duplicate task stops if the independent application result has changed', async (t) => {
  const tool = 'desktop_task_format'
  const task = { tool, input: { value: 'Lake' } }
  const controls = [{ kind: 'operation', label: 'Format', tool }]
  const f = await fixture(
    t,
    [reader(), setter(tool)],
    (name) =>
      name === tool
        ? { ...view('Editor', controls), text: 'LAKE', verification: 'repeat', applied: true }
        : { ...view('Editor', controls), text: 'changed' },
    [task, task, answer],
  )
  await assert.rejects(f.run('Format Lake.'), /LIVE_AGENT_TASK_CHANGED/)
  assert.deepEqual(
    f.calls.map((c) => c.name),
    ['desktop_read', tool, 'desktop_read'],
  )
})

test('only the most recent operation on that desktop can satisfy a repeated request', async (t) => {
  const names = ['desktop_add', 'desktop_multiply']
  const tools = names.map((name) => ({
    ...setter(name),
    inputSchema: {
      type: 'object',
      properties: { left: { type: 'string' }, right: { type: 'string' } },
      required: ['left', 'right'],
    },
  }))
  const state = (text) => ({
    title: 'Numbers',
    text,
    controls: [
      { kind: 'result', label: 'Output', value: text },
      ...names.map((tool) => ({ kind: 'operation', label: tool, tool })),
    ],
  })
  const [add, multiply] = names.map((tool) => ({ tool, input: { left: '12', right: '3' } }))
  let current = ''
  const f = await fixture(
    t,
    [reader(), ...tools],
    (name) => {
      if (name === 'desktop_read') return state(current)
      current = name === add.tool ? '15' : '36'
      return { ...state(current), applied: true, verification: 'integer' }
    },
    [add, multiply, add, add, answer],
  )
  const result = await f.run('Add, multiply, then add again.', 6)
  assert.deepEqual(
    result.steps.map((s) => s.output.text),
    ['15', '36', '15'],
  )
  assert.equal(result.skippedTaskRepeats, 1)
  assert.deepEqual(
    f.calls.map((c) => c.name),
    ['desktop_read', add.tool, multiply.tool, add.tool, 'desktop_read'],
  )
})
