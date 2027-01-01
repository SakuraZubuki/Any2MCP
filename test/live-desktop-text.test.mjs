import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { learnDesktopText } from '../dist/live/desktop-text.js'
import { simulate } from './live-model-peer.mjs'
import { pipeEditors } from '../dist/live/agent-pipe.js'
import { operate, readBack } from '../dist/live/cli.js'
import { control, getDesktopSource } from '../dist/live/desktop-host.js'
import { priorPaths, mapPaths, retestDesktop } from '../dist/live/desktop-review.js'
import { desktopApproval, inspect, locate } from '../dist/live/desktop.js'
import { hash, taskString, taskOutput } from '../dist/live/local.js'

test('input and result limits match the desktop bridges even for surrogate pairs', () => {
  for (const [schema, limit] of [
    [taskString, 512],
    [taskOutput, 4096],
  ]) {
    const exact = '🟩'.repeat(limit / 2)
    assert.equal(schema.safeParse(exact).success, true)
    assert.equal(schema.safeParse(exact + 'X').success, false)
  }
})

const field = {
  role: 'TEXT',
  path: [0],
  identifier: '',
  label: 'Draft',
  kind: 'multiline',
  value: '',
  disabled: false,
}
const menu = {
  role: 'MENU_ITEM',
  path: [1, 2],
  identifier: '',
  label: 'Something',
  kind: 'menu',
  groups: ['Edit'],
  disabled: false,
}

// Deliberately opaque menu names. Only observed effects distinguish operations.
function fixture() {
  const start = {
    title: 'Draft',
    lines: [],
    controls: [field, menu, { ...menu, path: [1, 3], label: 'Another' }],
  }
  const candidates = inspect(start)
  let view = start
  const bridge = {
    start,
    actions: candidates.map((t) => t.name),
    dispatches: 0,
    locate: (v, i) => locate(v, candidates[i].control),
    next: async () => (view = start),
    read: async () => structuredClone(view),
    close: async () => {
      bridge.closed = true
    },
    convert: (s) => s.toUpperCase(),
    select: (s) => s,
    perform: async (before, target, value) => {
      bridge.dispatches++
      const current = before.controls[0].value
      const text = value ?? (target.label === menu.label ? current : bridge.convert(current))
      const selection = target.label === menu.label ? { selected: bridge.select(text) } : {}
      view = {
        ...start,
        controls: [{ ...field, value: text, ...selection }, ...start.controls.slice(1)],
      }
      return { after: view, applied: true }
    },
  }
  return bridge
}

test('a selection is dynamic evidence and must be part of the observed document', () => {
  const selected = { ...field, value: 'Blue lake', selected: 'lake' }
  assert.equal(control.safeParse(selected).success, true)
  assert.equal(
    locate({ controls: [selected] }, inspect({ controls: [field] })[0].control),
    selected,
  )
  for (const c of [
    { ...selected, selected: 'red' },
    { ...menu, selected: 'text' },
    { ...selected, kind: 'text' },
  ])
    assert.equal(control.safeParse(c).success, false)
})

test('learning a document operation requires approved steps, a blank editor and matching selection', async () => {
  for (const opts of [
    {},
    {
      confirmEdit: true,
      approveVisible: '1'.repeat(64),
      allowTool: ['desktop_set_draft', 'desktop_menu_edit_something'],
      confirmTrials: true,
    },
  ])
    await assert.rejects(
      getDesktopSource('/usr/bin/unknown', { learnText: true, ...opts }),
      /DESKTOP_TEXT_SCOPE/,
    )
  const occupied = fixture()
  occupied.start.controls[0] = { ...field, value: 'unrelated draft' }
  await assert.rejects(learnDesktopText(occupied), /DESKTOP_TEXT_SCOPE/)
  assert.equal(occupied.dispatches, 0)
  const partial = fixture()
  partial.select = (s) => s.slice(0, 2)
  await assert.rejects(learnDesktopText(partial), /DESKTOP_TEXT_SELECTION/)
  assert.equal(partial.dispatches, 2)
  const unstable = fixture()
  unstable.convert = (s) => (unstable.dispatches <= 3 ? s.toUpperCase() : s.toLowerCase())
  await assert.rejects(learnDesktopText(unstable), /DESKTOP_TEXT_UNVERIFIED/)
})

test('only the learned operation is public and a changed output invalidates the session and its resource', async () => {
  const bridge = fixture()
  const app = await learnDesktopText(bridge)
  assert.deepEqual(
    app.tools.map((t) => t.name),
    ['desktop_read', 'desktop_uppercase'],
  )
  const [a, b] = app.identity.trials
  assert.notEqual(a.sample, b.sample)
  assert.equal(bridge.dispatches, 12)
  const fresh = fixture()
  const live = await learnDesktopText(fresh, app.identity)
  assert.equal(fresh.dispatches, 0)
  const edit = live.tools[1].run
  const file = live.exports[0].read
  for (const args of [
    { value: '' },
    { value: '\udcff' },
    { value: 'A', path: [] },
    { value: 'X'.repeat(513) },
  ])
    await assert.rejects(edit(args), /DESKTOP_INPUT/)
  assert.equal(fresh.dispatches, 0)
  const actual = await edit({ value: '北门 aB 45' })
  assert.equal(file().toString(), '北门 AB 45')
  assert.equal(actual.states.length, 4)
  fresh.convert = () => 'unexpected'
  await assert.rejects(edit({ value: 'fresh' }), /DESKTOP_TEXT_RESULT/)
  assert.ok(fresh.closed)
  assert.throws(file, /DESKTOP_TEXT_MISSING/)
  await assert.rejects(live.tools[0].run({}), /DESKTOP_SESSION/)
  const bad = structuredClone(app.identity)
  bad.trials[0].states[1] = bad.trials[0].states[0]
  await assert.rejects(learnDesktopText(fixture(), bad), /DESKTOP_TEXT_PROOF/)
})

test('a text deliverable must agree with the independent control, digest and MCP resource', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const text = 'MAY\n蓝色',
    uri = 'live://session/export/txt'
  const snapshot = {
    title: 'Output',
    text,
    controls: [{ ...field, value: text }],
    document: { uri, sha256: hash(text), bytes: Buffer.byteLength(text) },
  }
  const check = (view, content = text) =>
    readBack(dir, {
      kind: 'desktop',
      textResult: true,
      client: {
        callTool: async () => ({ structuredContent: view, content: [] }),
        readResource: async () => ({
          contents: [
            { uri, mimeType: 'text/plain', blob: Buffer.from(content).toString('base64') },
          ],
        }),
      },
    })
  await assert.rejects(check({ ...snapshot, document: undefined }), /LIVE_READBACK/)
  await assert.rejects(check({ ...snapshot, controls: [field] }), /LIVE_READBACK/)
  await assert.rejects(
    check({ ...snapshot, document: { ...snapshot.document, bytes: text.length } }),
    /LIVE_READBACK/,
  )
  await assert.rejects(check(snapshot, 'wrong'), /LIVE_READBACK/)
  assert.deepEqual(await readdir(dir), [])
  await check(snapshot)
  assert.equal(await readFile(join(dir, 'desktop.txt'), 'utf8'), text)
})

// No executable name or menu caption encodes the operation. The same
// reviewed commands arrive in different orders, with one unrelated control.
function discoveryFixture(actions = ['b', 'c', 'a', 'd', 'e']) {
  const menuItems = ['a', 'b', 'd', 'e', 'f'].map((label, i) => ({ ...menu, label, path: [1, i] }))
  const start = { title: 'Untitled', lines: [], controls: [field, ...menuItems] }
  const seen = []
  const bridge = {
    start,
    discover: true,
    actions,
    seen,
    locate: (v, i) =>
      v.controls.find((c) => c.label === (actions[i] === 'c' ? 'Draft' : actions[i])),
    read: async () => view,
    next: async () => (view = start),
    close: async () => {},
    perform: async (before, target, input) => {
      const { value, selected } = before.controls[0]
      const key = target.label
      seen.push(key)
      assert.notEqual(key, 'f')
      let next = input ?? value
      if (key === 'a') next = value.trimEnd() + '\n?'
      if (key === 'd') next = value + '\n' + value.split('\n').at(-1)
      if (key === 'b') {
        if (!selected) next = value.replace(/^\w+/, (s) => s.toLowerCase())
        else next = value === value.toLowerCase() ? value.toUpperCase() : value.toLowerCase()
      }
      view = {
        ...start,
        controls: [
          { ...field, value: next, ...(key === 'e' ? { selected: value } : {}) },
          ...menuItems,
        ],
      }
      return { after: view, applied: true }
    },
  }
  let view = start
  return bridge
}

test('discovery identifies a prerequisite and discriminates toggle case from lowercase', async () => {
  const first = await learnDesktopText(discoveryFixture())
  const other = await learnDesktopText(discoveryFixture(['d', 'a', 'c', 'e', 'b']))
  assert.deepEqual(first.identity, other.identity)
  const { textOperations, discovery } = first.identity
  const plans = Object.fromEntries(textOperations.map((o) => [o.name, o.plan.map((s) => s.tool)]))
  assert.deepEqual(plans, {
    desktop_toggle_case: ['c', 'e', 'b'],
    desktop_duplicate_last_line: ['c', 'd'],
  })
  assert.ok(discovery.attempts.some((t) => t.outcome === 'word_case' && t.trials.length === 2))
  assert.ok(discovery.attempts.some((t) => t.outcome === 'unverified'))
  const fresh = discoveryFixture()
  const live = await learnDesktopText(fresh, first.identity)
  assert.deepEqual(fresh.seen, [])
  const names = live.tools.map((t) => t.name).sort()
  assert.deepEqual(names, ['desktop_duplicate_last_line', 'desktop_read', 'desktop_toggle_case'])
  for (const [name, value, want] of [
    ['desktop_toggle_case', 'abc', 'ABC'],
    ['desktop_duplicate_last_line', 'A\nBb', 'A\nBb\nBb'],
    ['desktop_toggle_case', 'Abc', 'abc'],
  ]) {
    const result = await live.tools.find((t) => t.name === name).run({ value })
    assert.equal(result.text, want)
    assert.equal(live.exports[0].read().toString(), want)
  }
  assert.deepEqual(fresh.seen, ['Draft', 'e', 'b', 'Draft', 'd', 'Draft', 'e', 'b'])
})

test('neither altered routes nor unapproved selection helpers can drive a session', async () => {
  const restricted = await learnDesktopText(discoveryFixture(['b', 'c', 'd']))
  assert.deepEqual(
    restricted.tools.map((t) => t.name),
    ['desktop_read', 'desktop_duplicate_last_line'],
  )
  const { identity } = await learnDesktopText(discoveryFixture())
  for (const alter of [
    (d) => (d.textOperations[0].plan[1].tool = 'f'),
    (d) => d.discovery.attempts.pop(),
    (d) => d.discovery.attempts[0].tools.reverse(),
    (d) => d.discovery.attempts.at(-1).trials.pop(),
    (d) => (d.discovery.attempts.at(-1).trials[2].observed = 'forged'),
  ]) {
    const bridge = discoveryFixture()
    const changed = structuredClone(identity)
    alter(changed)
    await assert.rejects(learnDesktopText(bridge, changed), /DESKTOP_TEXT_(PROOF|UNVERIFIED)/)
    assert.deepEqual(bridge.seen, [])
  }
})

test('desktop discovery rejects conflicting or oversized authorizations before launch', async () => {
  const opts = {
    discoverText: true,
    approveVisible: '1'.repeat(64),
    allowTool: ['desktop_a', 'desktop_b'],
    menu: ['Draft'],
    confirmTrials: true,
    confirmEdit: true,
  }
  for (const change of [
    { learnText: true },
    { menu: [] },
    { only: ['desktop_read'] },
    { confirmTrials: false },
    { allowTool: ['desktop_a'] },
    { allowTool: Array.from({ length: 8 }, (_, i) => 'desktop_' + i) },
  ]) {
    await assert.rejects(
      getDesktopSource('/usr/bin/unknown', { ...opts, ...change }),
      /DESKTOP_(TEXT_SCOPE|TRIAL_SCOPE)/,
    )
  }
})

test('explicit handoff binds the original value and checked result outside the model', async (t) => {
  const first = 'first_desktop_duplicate_last_line',
    second = 'second_desktop_uppercase'
  const value = '  云 9\t\nCedar-42  '
  const mid = value + '\nCedar-42  '
  const result = (text) => ({ applied: true, text, document: { sha256: hash(text) } })
  const views = [
    { title: 'A', text: '', controls: [{ ...field, tool: first }] },
    {
      title: 'B',
      text: '',
      controls: [field, { kind: 'operation', label: 'uppercase', tool: second }],
    },
  ]
  const fixture = async (plan, observed = mid) => {
    const sim = await simulate(
      t,
      [...views, result(observed), result(observed.toUpperCase())],
      [plan],
      [first, second].map((name) => ({
        name,
        annotations: { readOnlyHint: false },
        inputSchema: {
          type: 'object',
          properties: { value: { type: 'string' } },
          required: ['value'],
        },
      })),
    )
    const run = (read = observed) =>
      pipeEditors(
        sim.peer,
        {
          goal: 'duplicate the last line and then uppercase',
          model: 'test',
          port: sim.port,
          value,
        },
        async (which) => result(which === 'first' ? read : read.toUpperCase()),
      )
    return { ...sim, run }
  }
  const exact = await fixture({ first, second })
  const session = await exact.run()
  assert.equal(exact.requests.length, 1)
  assert.doesNotMatch(JSON.stringify(exact.requests), /Cedar-42|云/)
  assert.deepEqual(exact.calls.slice(2), [
    { tool: first, input: { value } },
    { tool: second, input: { value: mid } },
  ])
  assert.deepEqual(session.binding, { inputSha256: hash(value), handoffSha256: hash(mid) })
  assert.equal(session.answer, mid.toUpperCase())
  for (const choice of [
    { first, second: 'stop' },
    { first, second: first },
    { first, second, value: 'override' },
  ]) {
    const bad = await fixture(choice)
    await assert.rejects(bad.run(), /LIVE_PIPE_PLAN/)
    assert.equal(bad.calls.length, 2)
  }
  const stale = await fixture({ first, second })
  await assert.rejects(stale.run('wrong'), /LIVE_READBACK/)
  assert.equal(stale.calls.length, 3)
  const large = await fixture({ first, second }, 'X'.repeat(513))
  await assert.rejects(large.run(), /LIVE_PIPE_INPUT/)
  assert.equal(large.calls.length, 3)
})

const multiply = {
  first: 'first_desktop_multiply',
  second: 'second_desktop_duplicate_last_line',
  input: { left: '26', right: '13' },
}
const firstText = 'first_desktop_trim'
const secondTask = 'second_desktop_stamp'
const alternate = { first: 'first_desktop_alternate', second: 'second_desktop_alternate' }
async function resultPipe(
  t,
  {
    selection,
    plan = multiply,
    sourceName = multiply.first,
    goal,
    text = '338',
    schema = {},
    observed = {},
    sourceText,
    extraSource,
    target,
    extraTarget,
    targetKind = 'result',
  } = {},
) {
  const tool = (name, required, overrides = {}) => ({
    name,
    description: name,
    annotations: { readOnlyHint: false },
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(required.map((key) => [key, { type: 'string' }])),
      required,
      additionalProperties: false,
      ...overrides,
    },
  })
  const result = (text) => ({ applied: true, text, document: { sha256: hash(text) } })
  const output = { first: result(text), second: result(target ? 'Stamped' : text + '\n' + text) }
  const source =
    sourceText === undefined
      ? tool(sourceName, ['left', 'right'], schema)
      : tool(firstText, ['value'])
  const sources = [source]
  if (extraSource) sources.push(tool(alternate.first, [], extraSource))
  const targets = target ? [tool(secondTask, [], target)] : [tool(multiply.second, ['value'])]
  if (extraTarget) targets.push(tool(alternate.second, [], extraTarget))
  const sim = await simulate(
    t,
    [
      {
        title: 'First',
        text: '',
        controls: [
          sourceText === undefined ? { kind: 'result', label: 'Display', value: '' } : field,
          ...sources.map(({ name }) => ({ kind: 'operation', label: name, tool: name })),
        ],
      },
      {
        title: 'Second',
        text: '',
        controls: [
          target ? { kind: targetKind, label: 'Display', value: '' } : field,
          ...targets.map(({ name }) => ({ kind: 'operation', label: name, tool: name })),
        ],
      },
      output.first,
      output.second,
    ],
    selection === undefined ? [plan] : [selection, plan],
    [...sources, ...targets],
  )
  const reads = []
  const run = () =>
    pipeEditors(
      sim.peer,
      {
        goal:
          goal ??
          (target ? 'Stamp the first result' : 'Multiply 26 by 13 and duplicate the result line'),
        model: 'test',
        port: sim.port,
        ...(sourceText === undefined ? { pipeResult: true } : { value: sourceText }),
        targetTask: !!target,
      },
      async (which) => {
        reads.push([which, sim.calls.length])
        return { ...structuredClone(output[which]), ...observed[which] }
      },
    )
  return { ...sim, reads, run }
}

test('result handoff lets the model plan once, then sends the independently checked string to the editor', async (t) => {
  const sim = await resultPipe(t)
  const session = await sim.run()
  assert.equal(sim.requests.length, 1)
  assert.doesNotMatch(JSON.stringify(sim.requests), /338/)
  const schema = sim.requests[0].response_format.json_schema.schema
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(schema.required, ['first', 'second', 'input'])
  assert.deepEqual(schema.properties.input, {
    type: 'object',
    properties: { left: { type: 'string' }, right: { type: 'string' } },
    required: ['left', 'right'],
    additionalProperties: false,
  })
  assert.deepEqual(sim.calls, [
    { tool: 'first_desktop_read', input: {} },
    { tool: 'second_desktop_read', input: {} },
    { tool: multiply.first, input: multiply.input },
    { tool: multiply.second, input: { value: '338' } },
  ])
  assert.deepEqual(sim.reads, [
    ['first', 3],
    ['second', 4],
  ])
  assert.equal(session.steps.length, 2)
  assert.equal(session.answer, '338\n338')
  assert.deepEqual(session.binding, {
    inputSha256: hash(JSON.stringify(multiply.input)),
    handoffSha256: hash('338'),
  })
})

test('result handoff rejects unoffered actions, injected fields and invalid tool arguments before dispatch', async (t) => {
  for (const change of [
    { first: 'first_desktop_add' },
    { second: multiply.first },
    { second: 'second_desktop_uppercase' },
    { value: 'replace the result' },
    { third: multiply.second },
    { input: { left: '26' } },
    { input: { left: '26', other: '13' } },
    { input: { left: '26', right: 13 } },
    { input: { left: '🟩'.repeat(257), right: '13' } },
    { input: { ...multiply.input, value: 'replace the result' } },
  ]) {
    const sim = await resultPipe(t, { plan: { ...multiply, ...change } })
    await assert.rejects(sim.run(), /LIVE_PIPE_PLAN/)
    assert.equal(sim.calls.length, 2)
    assert.deepEqual(sim.reads, [])
  }
  for (const schema of [
    { required: undefined },
    { required: ['left'] },
    { properties: { left: { type: 'string' }, right: { type: 'number' } } },
  ]) {
    const sim = await resultPipe(t, { schema })
    await assert.rejects(sim.run(), /LIVE_PIPE_VIEW/)
    assert.equal(sim.requests.length, 0)
    assert.ok(sim.calls.every((call) => call.tool.endsWith('_read')))
  }
})

test('result handoff stops on stale readback or a result outside the editor input limit', async (t) => {
  for (const [observed, count] of [
    [{ first: { text: '339' } }, 3],
    [{ first: { document: { sha256: hash('339') } } }, 3],
    [{ second: { text: '338' } }, 4],
  ]) {
    const sim = await resultPipe(t, { observed })
    await assert.rejects(sim.run(), /LIVE_READBACK/)
    assert.equal(sim.calls.length, count)
  }
  const large = await resultPipe(t, { text: '🟩'.repeat(257) })
  await assert.rejects(large.run(), /LIVE_PIPE_INPUT/)
  assert.equal(large.calls.length, 3)
})

const stamp = {
  required: ['text', 'scale', 'label'],
  properties: {
    text: { type: 'string', pattern: '^[0-9]{1,3}$' },
    scale: { type: 'string', pattern: '^[1-9]$' },
    label: { type: 'string', maxLength: 4 },
  },
}
const stamped = {
  ...multiply,
  second: secondTask,
  secondInput: { scale: '3', text: '$result', label: '蓝' },
}
test('a task can bind one result field without revealing the observed value to the planner', async (t) => {
  const sim = await resultPipe(t, { target: stamp, extraTarget: stamp, plan: stamped })
  const session = await sim.run()
  assert.equal(sim.requests.length, 1)
  assert.doesNotMatch(JSON.stringify(sim.requests), /338|Stamped/)
  const schema = sim.requests[0].response_format.json_schema.schema
  assert.deepEqual(schema.required, ['first', 'second', 'input', 'secondInput'])
  assert.deepEqual(schema.properties.secondInput.required, ['label', 'scale', 'text'])
  assert.equal(schema.properties.secondInput.additionalProperties, false)
  assert.deepEqual(sim.reads, [
    ['first', 3],
    ['second', 4],
  ])
  assert.deepEqual(sim.calls.slice(2), [
    { tool: multiply.first, input: multiply.input },
    { tool: secondTask, input: { scale: '3', text: '338', label: '蓝' } },
  ])
  assert.deepEqual(session.binding, {
    inputSha256: hash(JSON.stringify(multiply.input)),
    handoffSha256: hash('338'),
    target: {
      field: 'text',
      argsSha256: hash(
        JSON.stringify([
          ['label', '蓝'],
          ['scale', '3'],
        ]),
      ),
    },
  })
  assert.equal(session.answer, 'Stamped')
})

test('an editor result binds verbatim to a sole task field or to the second of two fields', async (t) => {
  const sourceText = '   北岸 🟩\t27   '
  const text = sourceText.trim()
  for (const extra of [{}, { batch: 'Q7' }]) {
    const required = [...Object.keys(extra), 'caption']
    const plan = {
      first: firstText,
      second: secondTask,
      secondInput: { ...extra, caption: '$result' },
    }
    const properties = Object.fromEntries(required.map((k) => [k, { type: 'string' }]))
    const sim = await resultPipe(t, { sourceText, text, target: { properties, required }, plan })
    const session = await sim.run()
    assert.equal(sim.requests.length, 1)
    assert.doesNotMatch(JSON.stringify(sim.requests), /北岸|🟩/)
    assert.deepEqual(sim.requests[0].response_format.json_schema.schema.required, [
      'first',
      'second',
      'secondInput',
    ])
    assert.deepEqual(sim.calls.slice(2), [
      { tool: firstText, input: { value: sourceText } },
      { tool: secondTask, input: { ...extra, caption: text } },
    ])
    assert.deepEqual(session.binding, {
      inputSha256: hash(sourceText),
      handoffSha256: hash(text),
      target: { field: 'caption', argsSha256: hash(JSON.stringify(Object.entries(extra))) },
    })
  }
})

test('invalid markers, unknown parameters and invalid unbound domains stop before the first write', async (t) => {
  const { secondInput: args } = stamped
  for (const secondInput of [
    undefined,
    null,
    ['$result'],
    { ...args, text: '338' },
    { ...args, text: '$result+' },
    { ...args, scale: '$result' },
    { ...args, unexpected: 'another' },
    { scale: '3', text: '$result' },
    { ...args, scale: 3 },
    { ...args, scale: '03' },
    { ...args, label: '12345' },
    { ...args, label: '' },
  ]) {
    const sim = await resultPipe(t, { target: stamp, plan: { ...stamped, secondInput } })
    await assert.rejects(sim.run(), /LIVE_PIPE_PLAN/)
    assert.equal(sim.calls.length, 2)
    assert.deepEqual(sim.reads, [])
  }
  const old = await resultPipe(t, { plan: { ...multiply, secondInput: args } })
  await assert.rejects(old.run(), /LIVE_PIPE_PLAN/)
  assert.equal(old.calls.length, 2)
})

test('every offered task needs its own required string shape and a result view', async (t) => {
  for (const change of [
    { targetKind: 'multiline' },
    { target: { properties: {}, required: [] } },
    { target: { ...stamp, required: ['scale', 'text'] } },
    { target: { ...stamp, properties: { ...stamp.properties, label: { type: 'number' } } } },
    {
      target: {
        properties: { ...stamp.properties, x: { type: 'string' } },
        required: [...stamp.required, 'x'],
      },
    },
    { extraTarget: { properties: { label: { type: 'string' } }, required: [] } },
    { extraSource: { properties: { code: { type: 'number' } }, required: ['code'] } },
    { extraSource: { properties: { code: { type: 'string' } }, required: ['code', 'code'] } },
    { extraSource: { properties: { prototype: { type: 'string' } }, required: ['prototype'] } },
  ]) {
    const sim = await resultPipe(t, { target: stamp, plan: stamped, ...change })
    await assert.rejects(sim.run(), /LIVE_PIPE_VIEW/)
    assert.equal(sim.requests.length, 0)
    assert.equal(sim.calls.length, 2)
  }
})

test('a two-window plan rejects swapped named fields before either application is edited', async (t) => {
  const first = 'first_desktop_form_html_from_blue_green_red'
  const second = multiply.second
  const keys = ['blue', 'green', 'red']
  const valid = { red: '13', green: '82', blue: '174' }
  const options = {
    goal: '请用取色器把红色 13 绿色 82 蓝色 174 转成 HTML 颜色代码，将结果传给编辑器并复制末行。',
    sourceName: first,
    text: '#0d52ae',
    schema: {
      required: keys,
      properties: Object.fromEntries(
        keys.map((k) => [
          k,
          {
            type: 'string',
            description: 'Integer string within 0 to 255',
            pattern: '^[0-9]{1,3}$',
          },
        ]),
      ),
    },
    extraSource: { required: ['hue'], properties: { hue: { type: 'string' } } },
    selection: { first, second },
  }
  const invalid = await resultPipe(t, {
    ...options,
    plan: { first, second, input: { blue: '13', green: '82', red: '174' } },
  })
  await assert.rejects(invalid.run(), /LIVE_PIPE_PLAN/)
  assert.equal(invalid.calls.length, 2)
  assert.deepEqual(invalid.reads, [])
  const good = await resultPipe(t, { ...options, plan: { first, second, input: valid } })
  assert.equal((await good.run()).answer, '#0d52ae\n#0d52ae')
  const spec = good.requests[1].response_format.json_schema.schema.properties.input
  assert.deepEqual(spec.properties.red, { enum: ['13'] })
  assert.deepEqual(spec.properties.blue, { enum: ['174'] })
  assert.deepEqual(good.calls.slice(2), [
    { tool: first, input: valid },
    { tool: second, input: { value: '#0d52ae' } },
  ])
})

const mixed = {
  target: stamp,
  extraSource: { properties: { code: { type: 'string' } }, required: ['code'] },
  extraTarget: { properties: { label: { type: 'string' } }, required: ['label'] },
  selection: alternate,
  plan: { ...alternate, input: { code: 'a29' }, secondInput: { label: '$result' } },
}

test('heterogeneous catalogs select both tools before asking for just their fields', async (t) => {
  const text = '  北岸 \t🟩\nPrivate-338  '
  const sim = await resultPipe(t, { ...mixed, text })
  const session = await sim.run()
  assert.equal(sim.requests.length, 2)
  const [select, fill] = sim.requests.map((r) => r.response_format.json_schema.schema)
  assert.deepEqual(select.required, ['first', 'second'])
  assert.equal(select.additionalProperties, false)
  assert.deepEqual(select.properties.first.enum, [multiply.first, alternate.first, 'stop'])
  assert.deepEqual(select.properties.second.enum, [secondTask, alternate.second, 'stop'])
  assert.deepEqual(fill.required, ['first', 'second', 'input', 'secondInput'])
  assert.deepEqual(fill.properties.first.enum, [alternate.first])
  assert.deepEqual(fill.properties.second.enum, [alternate.second])
  assert.deepEqual(fill.properties.input.required, ['code'])
  assert.deepEqual(fill.properties.secondInput.required, ['label'])
  assert.doesNotMatch(
    JSON.stringify(sim.requests[1]),
    /first_desktop_multiply|second_desktop_stamp|scale/,
  )
  assert.doesNotMatch(JSON.stringify(sim.requests), /北岸|🟩|Private-338|Stamped/)
  assert.deepEqual(sim.calls.slice(2), [
    { tool: alternate.first, input: mixed.plan.input },
    { tool: alternate.second, input: { label: text } },
  ])
  assert.deepEqual(sim.reads, [
    ['first', 3],
    ['second', 4],
  ])
  assert.deepEqual(session.binding.target, { field: 'label', argsSha256: hash('[]') })
  assert.equal(session.binding.handoffSha256, hash(text))
  assert.equal(session.answer, 'Stamped')
})

test('one heterogeneous side locks both names and retains the other side’s input contract', async (t) => {
  const { first, second } = stamped
  for (const extra of [{ extraTarget: mixed.extraTarget }, { extraSource: mixed.extraSource }]) {
    const sim = await resultPipe(t, {
      ...extra,
      target: stamp,
      selection: { first, second },
      plan: stamped,
    })
    await sim.run()
    assert.equal(sim.requests.length, 2)
    const { properties } = sim.requests[1].response_format.json_schema.schema
    assert.deepEqual(properties.first.enum, [first])
    assert.deepEqual(properties.second.enum, [second])
    assert.deepEqual(properties.input.required, ['left', 'right'])
    assert.deepEqual(properties.secondInput.required, ['label', 'scale', 'text'])
    assert.deepEqual(sim.calls.at(-1).input, { ...stamped.secondInput, text: '338' })
  }
  const asSource = await resultPipe(t, {
    extraSource: mixed.extraSource,
    selection: { first, second: multiply.second },
  })
  await asSource.run()
  assert.deepEqual(asSource.requests[1].response_format.json_schema.schema.required, [
    'first',
    'second',
    'input',
  ])
  assert.deepEqual(asSource.calls.at(-1).input, { value: '338' })
  const asTarget = await resultPipe(t, {
    ...mixed,
    extraSource: undefined,
    sourceText: '  Private-999 ',
    text: 'Private-999',
    selection: { first: firstText, second: alternate.second },
    plan: { first: firstText, second: alternate.second, secondInput: mixed.plan.secondInput },
  })
  await asTarget.run()
  assert.deepEqual(asTarget.requests[1].response_format.json_schema.schema.required, [
    'first',
    'second',
    'secondInput',
  ])
  assert.doesNotMatch(JSON.stringify(asTarget.requests), /Private-999/)
  assert.deepEqual(asTarget.calls.at(-1).input, { label: 'Private-999' })
})

test('name substitution, wrong bindings and unbound domain failures reject before either write', async (t) => {
  const rejected = async (change, requests) => {
    const sim = await resultPipe(t, { ...mixed, ...change })
    await assert.rejects(sim.run(), /LIVE_PIPE_PLAN/)
    assert.equal(sim.requests.length, requests)
    assert.equal(sim.calls.length, 2)
    assert.deepEqual(sim.reads, [])
  }
  for (const selection of [
    { ...alternate, first: 'stop' },
    { ...alternate, second: 'second_desktop_hidden' },
    { first: alternate.second, second: alternate.first },
    { ...alternate, input: mixed.plan.input },
    { first: alternate.first },
  ])
    await rejected({ selection }, 1)
  for (const change of [
    { first: multiply.first, input: multiply.input },
    { second: secondTask, secondInput: stamped.secondInput },
    { second: 'stop' },
    { input: multiply.input },
    { secondInput: stamped.secondInput },
    { input: { code: '$result' } },
    { input: { code: '$result' }, secondInput: { label: 'a29' } },
    { secondInput: { label: 'a29' } },
    { secondInput: { label: '$result', text: '$result' } },
    { input: { code: 29 } },
    { unexpected: 'extra' },
  ])
    await rejected({ plan: { ...mixed.plan, ...change } }, 2)
  await rejected(
    {
      selection: { first: stamped.first, second: stamped.second },
      plan: { ...stamped, secondInput: { ...stamped.secondInput, scale: '03' } },
    },
    2,
  )
})

test('an invalid or stale observed value stops after the first write and before the task', async (t) => {
  const unbounded = { ...stamp, properties: { ...stamp.properties, text: { type: 'string' } } }
  for (const change of [
    { text: '1200' },
    { text: '1A' },
    { text: '🟩'.repeat(257), target: unbounded },
    { text: '', target: unbounded },
    { observed: { first: { text: '337' } } },
  ]) {
    const sim = await resultPipe(t, { target: stamp, plan: stamped, ...change })
    await assert.rejects(sim.run(), change.observed ? /LIVE_READBACK/ : /LIVE_PIPE_INPUT/)
    assert.equal(sim.calls.length, 3)
    assert.deepEqual(sim.reads, [['first', 3]])
    assert.equal(sim.requests.length, 1)
  }
})

test('explicit handoff checks both grants and both steps before opening a service', async () => {
  const grant = {
    goal: 'uppercase twice',
    model: 'test',
    endpoint: 'http://127.0.0.1:1',
    maxSteps: '2',
    with: 'b',
    withPin: 'pin',
    confirmShare: true,
    confirmEdit: true,
    confirmOpen: true,
  }
  const invalid = [
    { confirmShare: false },
    { confirmEdit: false },
    { confirmOpen: false },
    { readOnly: true },
    { maxSteps: '1' },
    { withPin: undefined },
    { with: undefined },
  ]
  for (const mode of [{ pipeText: 'Lake' }, { pipeResult: true }])
    for (const missing of invalid)
      await assert.rejects(operate('a', { ...grant, ...mode, ...missing }), /LIVE_PIPE_SCOPE/)
  for (const bad of [
    { pipeText: '' },
    { pipeText: 'A'.repeat(513) },
    { pipeText: '🟩'.repeat(257) },
    { pipeText: 'Lake', pipeResult: true },
  ])
    await assert.rejects(operate('a', { ...grant, ...bad }), /LIVE_PIPE_SCOPE/)
})

test('a blank auxiliary field remains hidden, immutable and distinct from the single editor', async () => {
  const side = { ...field, kind: 'text', path: [2], label: 'Filter' }
  const build = (extra) => {
    const b = fixture()
    b.start.controls.push(extra)
    return b
  }
  for (const extra of [
    { ...side, value: 'existing' },
    { ...side, kind: 'multiline' },
  ]) {
    const invalid = build(extra)
    await assert.rejects(learnDesktopText(invalid), /TEXT_SCOPE/)
    assert.equal(invalid.dispatches, 0)
  }
  const b = build(side)
  const app = await learnDesktopText(b)
  const read = await app.tools[0].run({})
  assert.equal(read.controls.length, 1)
  const perform = b.perform
  b.perform = async (...args) => {
    const result = await perform(...args)
    result.after.controls[3] = { ...side, value: 'changed' }
    return result
  }
  await assert.rejects(app.tools[1].run({ value: 'Fresh' }), /TEXT_SCOPE/)
  assert.ok(b.closed)
  assert.throws(app.exports[0].read, /TEXT_MISSING/)
})

test('review reconstructs approved effects from old samples and requires current witnesses', async () => {
  const bridge = fixture()
  const app = await learnDesktopText(bridge)
  const inventory = inspect(bridge.start)
  const source = {
    type: 'desktop',
    file: '/Example.app',
    digest: '0'.repeat(64),
    controls: [],
    selected: bridge.actions,
    learnText: true,
    trials: true,
    menus: ['Edit'],
  }
  const identity = {
    bundle: 'org.test',
    candidates: inventory,
    initial: hash(JSON.stringify(bridge.start)),
    bridgeDigest: '1'.repeat(64),
    ...app.identity,
  }
  source.approval = identity.approval = desktopApproval(source, identity)
  const old = { engine: '0.40.0', identity, source, actions: app.tools }
  const paths = await priorPaths(old)
  assert.deepEqual(
    paths.map((p) => p.action.name),
    ['desktop_uppercase'],
  )
  const corrupt = structuredClone(identity)
  corrupt.trials[1].observed = 'not the upper case result'
  await assert.rejects(priorPaths({ ...old, identity: corrupt }), /TEXT_PROOF|TEXT_UNVERIFIED/)
  const short = { ...identity, trials: identity.trials.slice(0, 2) }
  await assert.rejects(priorPaths({ ...old, identity: short }), /TEXT_PROOF/)
  assert.equal((await priorPaths({ ...old, identity: short, engine: '0.39.0' })).length, 1)
  const current = structuredClone(inventory)
  current[2].control.path = [1, 4]
  const moved = mapPaths(paths, { candidates: current })
  assert.deepEqual(moved.relocated, ['desktop_uppercase'])
  for (const change of [
    (c) => c.pop(),
    (c) => c.push(c[2]),
    (c) => (c[2].control.identifier = 'new-action'),
    (c) => (c[1].control.role = 'different'),
    (c) => (c[2].control.groups = ['Other']),
  ]) {
    const candidates = structuredClone(current)
    change(candidates)
    assert.deepEqual(mapPaths(paths, { candidates }).removed, ['desktop_uppercase'])
  }
})

test('a renamed terminal action requires a separate preview and the same measured effect', async () => {
  const b = fixture()
  const original = inspect(b.start)
  const next = structuredClone(original)
  next[2].control.label = 'New'
  next[2].title = 'Edit › New'
  next[2].name = 'desktop_menu_edit_new'
  const action = { name: 'desktop_uppercase', mutates: true, inputSchema: {}, description: 'old' }
  const paths = [{ action, controls: original }]
  const old = { source: {}, identity: { bundle: 'test', candidates: original } }
  const source = {
    type: 'desktop',
    file: '/Example.app',
    controls: [],
    digest: 'a'.repeat(64),
    menus: ['Edit'],
    trials: false,
  }
  const options = { pin: 'b'.repeat(64) }
  const dispatch = []
  async function open(s) {
    if (!s.trials)
      return {
        identity: { bundle: 'test', approval: 'c'.repeat(64), candidates: next },
        close: async () => {},
      }
    dispatch.push(s.selected)
    const current = fixture()
    current.convert = (v) => v.toLowerCase()
    return learnDesktopText(current)
  }
  const run = (o) =>
    retestDesktop(old, paths, source, { ...options, ...o }, (app) => app.tools, open)
  const unbound = await run({})
  assert.deepEqual(unbound.report.removed, [action.name])
  const rebind = [action.name + '=' + next[2].name]
  const preview = await run({ rebind })
  assert.notEqual(preview.report.approval, unbound.report.approval)
  await assert.rejects(run({ rebind, approveVisible: unbound.report.approval }), /APPROVAL/)
  for (const hint of [
    [...rebind, ...rebind],
    [action.name + '=' + next[1].name],
    ['other=' + next[2].name],
  ])
    await assert.rejects(run({ rebind: hint }), /REVIEW_BINDING/)
  assert.equal(dispatch.length, 0)
  const result = await run({ rebind, approveVisible: preview.report.approval })
  assert.deepEqual(dispatch, [next.map((c) => c.name)])
  assert.deepEqual(result.report.changed, [{ name: action.name, reason: 'effect' }])
  assert.equal(result.kept, undefined)
})

test('a retained catalog replays exactly its kept evidence without rediscovery', async () => {
  const { identity } = await learnDesktopText(discoveryFixture())
  const keep = identity.textOperations.find((op) => op.name === 'desktop_toggle_case')
  const proof = {
    textOperations: [keep],
    discovery: { attempts: identity.discovery.attempts.filter((t) => t.outcome === 'toggle_case') },
  }
  const build = () => ({ ...discoveryFixture(['e', 'b', 'c']), retained: true })
  const good = build()
  const service = await learnDesktopText(good, proof)
  assert.equal(good.seen.length, 0)
  assert.equal((await service.tools[1].run({ value: 'green' })).text, 'GREEN')
  assert.deepEqual(good.seen, ['Draft', 'e', 'b'])
  for (const change of [
    (p) => p.discovery.attempts[0].trials.pop(),
    (p) => p.discovery.attempts[0].tools.splice(1, 1, 'd'),
    (p) => p.discovery.attempts[0].tools.reverse(),
    (p) => p.discovery.attempts.push(p.discovery.attempts[0]),
    (p) => (p.textOperations[0].name = 'desktop_lowercase'),
  ]) {
    const corrupt = structuredClone(proof)
    change(corrupt)
    const b = build()
    await assert.rejects(learnDesktopText(b, corrupt), /TEXT_PROOF/)
    assert.equal(b.seen.length, 0)
  }
})
