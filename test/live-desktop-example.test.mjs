import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { VERSION } from '../dist/version.js'
import { prepareComposition } from '../dist/live/desktop-compose.js'
import { readDesktopExample } from '../dist/live/desktop-example.js'
import { inputSha256 } from '../dist/live/desktop-params.js'
import { manifest, seal } from '../dist/live/manifest.js'

const hash = (s) => createHash('sha256').update(s).digest('hex')
const failure = { message: 'DESKTOP_EXAMPLE' }

function capture(side, name, input, text, kind) {
  const task = kind === 'result'
  const tool = 'desktop_' + name
  const alias = side + '_' + tool
  function view(value, operation) {
    const primary = { kind, label: task ? 'line:0' : 'Document', value }
    const controls =
      kind === 'multiline' && side === 'first'
        ? [{ ...primary, tool: operation }] // Older single-operation editor
        : [primary, { kind: 'operation', label: name, tool: operation }]
    return {
      title: value ? '*Test' : 'Test',
      text: value,
      controls,
      ...(value && {
        document: {
          uri: 'live://session/export/txt',
          bytes: Buffer.byteLength(value),
          sha256: hash(value),
        },
      }),
    }
  }
  return {
    initial: view('', alias),
    step: {
      tool: alias,
      input,
      output: {
        ...view(text, alias),
        applied: true,
        states: [hash('start'), hash(task ? 'start' : 'filled'), hash('end')],
        ...(task ? { verification: 'repeat' } : { changed: input.value !== text }),
      },
    },
    final: view(text, tool),
  }
}

function sample(task = true) {
  const handoff = 'café\n蓝'
  const input = task ? { last: '蓝', first: 'café' } : { value: 'CAFÉ\n蓝' }
  const a = capture(
    'first',
    task ? 'task_pair' : 'lowercase',
    input,
    handoff,
    task ? 'result' : 'multiline',
  )
  const b = capture('second', 'uppercase', { value: handoff }, 'CAFÉ\n蓝', 'multiline')
  return {
    version: 1,
    pin: hash('source'),
    withPin: hash('editor'),
    goal: 'private demonstration',
    model: 'test',
    initial: { first_desktop_read: a.initial, second_desktop_read: b.initial },
    steps: [a.step, b.step],
    final: a.final,
    other: b.final,
    answer: b.final.text,
    binding: {
      inputSha256: hash(task ? JSON.stringify(input) : input.value),
      handoffSha256: hash(handoff),
    },
  }
}

function taskTarget(field, args, firstTask = true) {
  const s = sample(firstTask)
  const input = { ...args, [field]: s.final.text }
  const b = capture('second', 'task_render', input, s.answer, 'result')
  s.initial.second_desktop_read = b.initial
  s.steps[1] = b.step
  s.other = b.final
  s.binding.target = { field, argsSha256: inputSha256(args) }
  return s
}

async function directory(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-example-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'demo')
  await mkdir(dir)
  return dir
}

async function save(dir, s) {
  await writeFile(join(dir, 'session.json'), JSON.stringify(s))
  for (const [name, data] of [
    ['desktop', s.final],
    ['other-desktop', s.other],
  ]) {
    await writeFile(join(dir, name + '.json'), JSON.stringify(data))
    await writeFile(join(dir, name + '.txt'), data.text)
  }
}

test('desktop pipe examples retain task arguments or editor text and bind evidence independently of the prompt', async (t) => {
  const dir = await directory(t)
  for (const task of [true, false]) {
    const s = sample(task)
    await save(dir, s)
    const example = await readDesktopExample(dir)
    assert.match(example.digest, /^[a-f0-9]{64}$/)
    assert.match(example.traceSha256, /^[a-f0-9]{64}$/)
    assert.deepEqual(example, {
      pin: s.pin,
      withPin: s.withPin,
      mode: task ? 'task' : 'text',
      first: task ? 'desktop_task_pair' : 'desktop_lowercase',
      second: 'desktop_uppercase',
      input: s.steps[0].input,
      handoff: s.final.text,
      output: s.answer,
      digest: example.digest,
      traceSha256: example.traceSha256,
    })
    await save(dir, { ...s, goal: 'other prompt', model: 'other' })
    assert.deepEqual(await readDesktopExample(dir), example)
    s.steps[0].output.states[1] = hash('alternative')
    await save(dir, s)
    assert.notEqual((await readDesktopExample(dir)).digest, example.digest)
  }
})

test('an applied text operation may leave already normalized text unchanged', async (t) => {
  const dir = await directory(t)
  const s = sample(false)
  const first = s.steps[0]
  first.input.value = s.final.text
  first.output.changed = false
  first.output.states[2] = first.output.states[1]
  s.binding.inputSha256 = hash(first.input.value)
  await save(dir, s)
  const example = await readDesktopExample(dir)
  assert.equal(example.input.value, example.handoff)
  s.binding.inputSha256 = hash(JSON.stringify(first.input))
  await save(dir, s)
  await assert.rejects(readDesktopExample(dir), failure)
})

test('a result label cannot move on a single task or a multiline editor', async (t) => {
  const dir = await directory(t)
  for (const side of ['first', 'second']) {
    const s = sample()
    s.initial[side + '_desktop_read'].controls[0].label = 'changed'
    await save(dir, s)
    await assert.rejects(readDesktopExample(dir), failure)
  }
})

test('a task target keeps its unbound arguments separate from the first input and commits the exact destination', async (t) => {
  const dir = await directory(t)
  async function read(field, args, firstTask = true) {
    const s = taskTarget(field, args, firstTask)
    await save(dir, s)
    const example = await readDesktopExample(dir)
    assert.equal(example.mode, firstTask ? 'task' : 'text')
    assert.equal(example.second, 'desktop_task_render')
    assert.deepEqual(example.input, s.steps[0].input)
    assert.deepEqual(example.target, { field, args })
    assert.equal(example.handoff, s.final.text)
    return example
  }
  const only = await read('value', {})
  assert.notEqual((await read('body', {})).digest, only.digest)
  await read('body', { value: 'other', first: '北' }, false)
  const a = await read('body', { first: 'east' })
  const b = await read('body', { first: 'west' })
  assert.equal(a.traceSha256, b.traceSha256)
  assert.notEqual(a.digest, b.digest)
  // Both calls have identical arguments. Only the declared handoff changes.
  const left = await read('left', { right: a.handoff })
  const right = await read('right', { left: a.handoff })
  assert.equal(left.traceSha256, right.traceSha256)
  assert.notEqual(left.digest, right.digest)
  const changed = taskTarget('value', {})
  changed.steps[1].output.states[1] = hash('new second operation state')
  await save(dir, changed)
  assert.notEqual((await readDesktopExample(dir)).traceSha256, only.traceSha256)
})

test('task bindings cannot substitute fields, omit evidence, inject placeholders or attach to editors', async (t) => {
  const dir = await directory(t)
  async function reject(s) {
    await save(dir, s)
    await assert.rejects(readDesktopExample(dir), failure)
  }
  const editor = sample()
  editor.binding.target = { field: 'value', argsSha256: inputSha256({}) }
  await reject(editor)
  await reject(taskTarget('body', { value: '$result' }))
  await reject(taskTarget('body', { one: '1', two: '2', three: '3' }))
  for (const mutate of [
    (s) => delete s.binding.target,
    (s) => (s.binding.target.field = 'missing'),
    (s) => (s.binding.target.field = 'value'),
    (s) => (s.binding.target.argsSha256 = inputSha256(s.steps[1].input)),
    (s) => (s.steps[1].input.body = 'café'),
    (s) => (s.steps[1].input.value = 'different'),
    (s) => delete s.steps[1].output.verification,
    (s) => (s.steps[1].output.states = [hash('single')]),
    (s) => (s.steps[1].output.changed = true),
    (s) => (s.steps[1].output.document.sha256 = s.other.document.sha256 = hash('other')),
  ]) {
    const s = taskTarget('body', { value: 'café\n蓝' })
    mutate(s)
    await reject(s)
  }
})

test('reject extra actions, unavailable tools, missing evidence, partial handoffs and inconsistent readbacks', async (t) => {
  const dir = await directory(t)
  for (const mutate of [
    (s) => (s.withPin = s.pin),
    (s) => (s.pin = 'bad'),
    (s) => (s.initial.first_desktop_read.text = 'prior'),
    (s) => (s.initial.second_desktop_read.controls[0].value = 'prior'),
    (s) => (s.initial.second_desktop_read.controls[1].disabled = true),
    (s) => (s.initial.first_desktop_read.controls[1].tool = 'first_desktop_other'),
    (s) => s.steps.reverse(),
    (s) => s.steps.push(s.steps[1]),
    (s) => (s.steps[1].tool = 'first_desktop_uppercase'),
    (s) => (s.steps[0].output.applied = false),
    (s) => s.steps[1].output.states.pop(),
    (s) => s.steps[1].output.states.fill(hash('blank')),
    (s) => (s.steps[0].output.states[0] = 'not a hash'),
    (s) => delete s.steps[0].output.verification,
    (s) => (s.steps[1].output.changed = false),
    (s) => (s.steps[0].input.first = 'another'),
    (s) => (s.steps[1].input.value = 'café'),
    (s) => (s.steps[1].input.extra = 'unexpected'),
    (s) => (s.steps[1].output.controls[1].tool = 'desktop_uppercase'),
    (s) => (s.steps[0].output.text = 'stale'),
    (s) => (s.final.controls[0].value = 'stale'),
    (s) => (s.answer = 'different'),
    (s) => (s.binding.handoffSha256 = hash(s.answer)),
    (s) => (s.binding.inputSha256 = hash('another')),
    (s) => (s.steps[1].output.document.bytes = s.other.document.bytes = s.answer.length),
    (s) => (s.steps[0].output.document.sha256 = s.final.document.sha256 = hash('other')),
  ]) {
    const s = sample()
    mutate(s)
    await save(dir, s)
    await assert.rejects(readDesktopExample(dir), failure, String(mutate))
  }
})

test('read only the five bounded local files and verify both independent JSON and UTF-8 exports', async (t) => {
  const dir = await directory(t)
  const s = sample()
  for (const [name, data] of [
    ['desktop.json', JSON.stringify({ ...s.final, title: 'different' })],
    ['other-desktop.json', JSON.stringify({ ...s.other, title: 'different' })],
    ['desktop.txt', s.final.text + '\n'],
    ['other-desktop.txt', s.final.text],
    ['session.json', '{"version":1,' + JSON.stringify(s).slice(1)],
    ['session.json', JSON.stringify(s) + ' '.repeat(512 * 1024)],
  ]) {
    await save(dir, s)
    await writeFile(join(dir, name), data)
    await assert.rejects(readDesktopExample(dir), failure)
  }
  await save(dir, s)
  const alias = dir + '-alias'
  await symlink(dir, alias, 'dir')
  await assert.rejects(readDesktopExample(alias), failure)
  const path = join(dir, 'desktop.txt')
  const backup = path + '.copy'
  await rename(path, backup)
  await assert.rejects(readDesktopExample(dir), failure)
  await symlink(backup, path)
  await assert.rejects(readDesktopExample(dir), failure)
  await rm(path)
  await link(backup, path)
  await assert.rejects(readDesktopExample(dir), failure)
})

// No app is opened during composition preview. The two manifests expose
// the same operations in opposite orders so each side changes channels.
test('both demonstrations must follow the result transitions of the two pinned batches', async (t) => {
  const field = 'desktop_set_value'
  const output = 'desktop_set_stamp'
  const form = {
    kind: 'form',
    name: 'desktop_form_stamp_from_value',
    tools: [field],
    result: output,
  }
  const effect = {
    kind: 'effect',
    name: 'desktop_effect_press_mark',
    tools: [field, 'desktop_press_mark'],
  }
  const channel = (p) => p.result ?? p.tools[0]
  async function service(plans) {
    const dir = await directory(t)
    const suggestions = { plans, menus: [], approval: hash('batch') }
    const batch = plans.map((p) => {
      const op = { name: p.name, channel: channel(p) }
      return p === form ? { form: op } : { effects: { operations: [op] } }
    })
    const m = manifest.parse({
      version: 1,
      engine: VERSION,
      visible: false,
      edit: true,
      identity: { suggestions, batch },
      source: {
        type: 'desktop',
        file: join(dir, 'Sample.app'),
        digest: hash(dir),
        controls: [],
        approval: hash('preview'),
        trials: true,
        selected: effect.tools,
        suggestions,
      },
      actions: ['desktop_read', ...plans.map((p) => p.name)].map((name, i) => ({
        name,
        description: name,
        mutates: i > 0,
        inputSchema: {
          type: 'object',
          properties: i ? { value: { type: 'string' } } : {},
          required: i ? ['value'] : [],
          additionalProperties: false,
        },
      })),
    })
    await writeFile(join(dir, 'live.json'), JSON.stringify(m))
    return { dir, plans, pin: seal(m), m }
  }
  const left = await service([form, effect]),
    right = await service([effect, form])
  function recorded(side, { plans }, value, text) {
    const [first, chosen] = plans
    const row = capture(side, chosen.name.slice('desktop_'.length), { value }, text, 'result')
    for (const v of [row.initial, row.step.output, row.final]) {
      v.controls[0].label = channel(v === row.initial ? first : chosen)
      v.controls.splice(1, 0, {
        kind: 'operation',
        label: first.name,
        tool: (v === row.final ? '' : side + '_') + first.name,
      })
    }
    return row
  }
  const opts = {
    pin: left.pin,
    with: right.dir,
    withPin: right.pin,
    demo: await directory(t),
    check: await directory(t),
  }
  async function record(dir, value, mutate = () => {}) {
    const a = recorded('first', left, value, value + '!')
    const b = recorded('second', right, a.final.text, '[' + a.final.text + ']')
    mutate(a, b)
    await save(dir, {
      version: 1,
      pin: left.pin,
      withPin: right.pin,
      initial: { first_desktop_read: a.initial, second_desktop_read: b.initial },
      steps: [a.step, b.step],
      final: a.final,
      other: b.final,
      answer: b.final.text,
      binding: {
        inputSha256: hash(JSON.stringify(a.step.input)),
        handoffSha256: hash(a.final.text),
        target: { field: 'value', argsSha256: inputSha256({}) },
      },
    })
  }
  await record(opts.demo, '北')
  await record(opts.check, '南')
  const { preview } = await prepareComposition(left.dir, opts)
  assert.equal(preview.plan.first, effect.name)
  assert.equal(preview.plan.second, form.name)
  for (const alter of [
    (a) => (a.initial.controls[0].label = 'line:0'),
    (_, b) =>
      (b.final.controls[0].label = b.step.output.controls[0].label = 'desktop_set_unrelated'),
    (a) => (a.initial.controls[0].label = a.final.controls[0].label),
    (_, b) => (b.initial.controls[1].label = 'changed'),
    (a) => (a.step.output.controls[0].label = 'changed'),
    (_, b) => {
      for (const v of [b.initial, b.step.output, b.final])
        v.controls[1].tool = v.controls[1].tool.replace('mark', 'extra')
    },
  ]) {
    await record(opts.check, '南', alter)
    await assert.rejects(prepareComposition(left.dir, opts), /DESKTOP_(EXAMPLE|COMPOSE_EXAMPLES)/)
  }
  // Agreement between examples alone cannot authorize a transition.
  const forge = (a) => {
    a.initial.controls[0].label = 'line:0'
  }
  await record(opts.demo, '北', forge)
  await record(opts.check, '南', forge)
  await assert.rejects(prepareComposition(left.dir, opts), /DESKTOP_COMPOSE_EXAMPLES/)
  // A newly pinned manifest must also have matching evidence in plan order.
  left.m.identity.batch.reverse()
  await writeFile(join(left.dir, 'live.json'), JSON.stringify(left.m))
  opts.pin = left.pin = seal(left.m)
  await record(opts.demo, '北')
  await record(opts.check, '南')
  await assert.rejects(prepareComposition(left.dir, opts), /DESKTOP_COMPOSE_SOURCE/)
})
