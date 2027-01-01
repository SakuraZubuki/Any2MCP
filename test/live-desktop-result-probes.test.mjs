import assert from 'node:assert/strict'
import test from 'node:test'
import { resolve } from 'node:path'
import { desktopApproval, inspect, locate } from '../dist/live/desktop.js'
import { operationTests, proposeOperations } from '../dist/live/desktop-operations.js'
import { documentService } from './fixtures/desktop-document.mjs'
import {
  resultChoices,
  tryResults,
  verifyResultDiscovery,
} from '../dist/live/desktop-result-discovery.js'
import { inputSha256 } from '../dist/live/desktop-params.js'
import { resultProbes } from '../dist/live/desktop-result-probes.js'
import { proposeTask } from '../dist/live/desktop-task-proposal.js'
import { learnDesktopTask, learnOperations } from '../dist/live/desktop-task.js'
import { learnDesktopText } from '../dist/live/desktop-text.js'
import { chainSource, hash } from '../dist/live/local.js'
import { describe, manifest, seal } from '../dist/live/manifest.js'
import { VERSION } from '../dist/version.js'

const button = (label) => ({ label, role: 'BUTTON', kind: 'press' })
const slider = (label) => ({
  label,
  role: 'SPIN_BUTTON',
  kind: 'range',
  min: 0,
  max: 255,
  value: '0',
})
const edit = (label) => ({ label, role: 'MENU_ITEM', kind: 'menu', groups: ['Edit'] })
const field = { label: 'Document', role: 'TEXT', kind: 'multiline', value: '' }

// Produce live-shaped evidence through the actual learners. The synthetic controls,
// visible results and command semantics exist only in this in-memory test fixture.
async function fixture(controls, update, mode = 'auto', task, serve = false) {
  const editor = controls.some((c) => c.kind === 'menu')
  const start = {
    title: 'Device',
    lines: [],
    ...(editor ? { menus: ['File', 'Edit'] } : {}),
    controls: controls.map((c, i) => ({ ...c, identifier: '', disabled: false, path: [i] })),
  }
  const source = {
    type: 'desktop',
    file: resolve('Unopened.app'),
    digest: hash('package'),
    controls: [],
    trials: true,
    ...(editor ? { menus: ['Edit'] } : {}),
    ...(task ? { task } : {}),
  }
  const candidates = inspect(start)
  const identity = {
    bundle: 'device',
    bridgeDigest: hash('bridge'),
    initial: hash(JSON.stringify(start)),
    candidates,
    ...(editor ? { menus: start.menus } : {}),
  }
  source.approval = identity.approval = desktopApproval(source, identity)
  let selected = candidates.map((item) => item.name)
  if (mode === 'auto' || mode === 'proposal') {
    const key = task ? 'task' : 'operation'
    const proposal = task
      ? proposeTask(source, source.approval, candidates, task)
      : proposeOperations(source, source.approval, candidates, start)
    assert.ok(proposal)
    source[key + 'Approval'] = proposal.approval
    identity[key + 'Proposal'] = proposal
    selected = proposal.controls.map((c) => c.name)
  }
  if (editor) source[mode === 'learn' ? 'learnText' : 'discoverText'] = true
  if (mode !== 'learn') selected.sort()
  source.selected = selected
  const chosen = selected.map((name) => candidates.find((c) => c.name === name))
  let current = start
  const binding = {
    close: async () => {},
    start,
    actions: selected,
    discover: source.discoverText,
    finish: identity.operationProposal?.finish,
    locate: (v, i) => locate(v, chosen[i].control),
    next: async () => (current = start),
    read: async () => current,
    readings: (v) => (v.lines.length ? { 'line:0': v.lines[0] } : {}),
    perform: async (v, c, value) => {
      const after = structuredClone(v)
      const index = v.controls.indexOf(c)
      if (value !== undefined) {
        after.controls[index].value = String(value)
        delete after.controls[index].selected
      }
      update(after, c)
      current = after
      return { after, applied: true }
    },
  }
  const app = editor
    ? await learnDesktopText(binding)
    : task
      ? await learnDesktopTask(binding, task)
      : await learnOperations(binding, operationTests(identity.operationProposal, chosen))
  if (serve) return app
  return manifest.parse({
    version: 1,
    engine: VERSION,
    source,
    identity: { ...identity, ...app.identity },
    actions: describe(app),
    visible: false,
    edit: true,
  })
}

async function denied(first, ...mutations) {
  for (const change of mutations) {
    const copy = structuredClone(first)
    change(copy)
    assert.notDeepEqual(copy, first, String(change))
    await assert.rejects(resultProbes(copy), { message: 'DESKTOP_COMPOSE_SOURCE' }, String(change))
  }
}

const keypad = (serve = false) =>
  fixture(
    [...'0123456789+*='].map(button),
    (v, c) => {
      // Deliberately swapped button behavior. An operation comes from observations.
      const sequence = (v.lines[0] ?? '') + c.label
      const m = /^(\d+)([+*])(\d+)=$/.exec(sequence)
      v.lines = [m ? String(m[2] === '+' ? m[1] * m[3] : Number(m[1]) + Number(m[3])) : sequence]
    },
    'auto',
    undefined,
    serve,
  )
test('offline calculator extraction verifies actual winning plans, repeated runs and held-out results', async () => {
  const first = await keypad()
  const before = structuredClone(first)
  assert.deepEqual(
    await resultProbes(first),
    [
      ['desktop_add', '132', '54'],
      ['desktop_multiply', '512', '288'],
    ].map(([tool, a, b]) => ({
      mode: 'task',
      tool,
      samples: [
        { input: { left: '128', right: '4' }, outputSha256: hash(a) },
        { input: { left: '48', right: '6' }, outputSha256: hash(b) },
      ],
    })),
  )
  assert.deepEqual(first, before)
  await denied(
    first,
    (m) => (m.source.operationApproval = hash('new')),
    (m) => m.source.selected.reverse(),
    (m) => m.identity.operationProposal.controls.shift(),
    (m) => m.identity.operations.reverse(),
    (m) => (m.identity.operations[1].plan.steps[1].tool = 'desktop_press_equals'),
    (m) => m.identity.operations[1].search.attempts.pop(),
    (m) => (m.identity.operations[0].proofs[0][1].states[1] = hash('other')),
    (m) => m.identity.operations[1].proofs.at(-1).forEach((t) => (t.output = hash('stale'))),
    (m) => m.actions.pop(),
    (m) => m.actions.reverse(),
    (m) => m.actions[1].inputSchema.required.pop(),
    (m) => (m.actions[0].mutates = true),
    (m) => (m.actions[1].description = 'another operation'),
  )
})

test('RGB uses the verified training and holdout, never candidate order or a guessed conversion', async () => {
  const first = await fixture(['Blue', 'Green', 'Red'].map(slider), (v) => {
    v.lines = [
      '#' +
        v.controls
          .map((c) => Number(c.value).toString(16).padStart(2, '0'))
          .reverse()
          .join(''),
    ]
  })
  assert.deepEqual(await resultProbes(first), [
    {
      mode: 'task',
      tool: 'desktop_rgb_to_hex',
      samples: [
        { input: { red: '13', green: '82', blue: '174' }, outputSha256: hash('#0d52ae') },
        { input: { red: '23', green: '197', blue: '84' }, outputSha256: hash('#17c554') },
      ],
    },
  ])
  await denied(
    first,
    (m) => (m.identity.operations[0].verification.rgb = false),
    (m) => (m.identity.operations[0].channel = 'line:1'),
    (m) => (m.identity.candidates[0].control.max = 256),
    (m) => m.identity.operations.push(m.identity.operations[0]),
    (m) => (m.identity.batch = []),
    (m) => (m.source.approval = hash('different')),
    (m) => (m.source.trials = false),
    (m) => (m.edit = false),
    (m) => (m.source.file += '.changed'),
  )
})

function editor(mode, serve = false) {
  return fixture(
    [
      field,
      edit('Select All'),
      edit('Uppercase'),
      ...(mode === 'learn' ? [] : [edit('Duplicate Line')]),
    ],
    (view, c) => {
      const doc = view.controls[0]
      if (c.label === 'Select All') doc.selected = doc.value
      if (c.label === 'Uppercase' && doc.selected) {
        doc.value = doc.value.toUpperCase()
        delete doc.selected
      }
      if (c.label === 'Duplicate Line') doc.value += '\n' + doc.value.split('\n').at(-1)
    },
    mode,
    undefined,
    serve,
  )
}

test('learned, discovered and automatic text operations use successful routes alone', async () => {
  for (const mode of ['learn', 'discover', 'auto']) {
    const first = await editor(mode)
    const probes = await resultProbes(first)
    assert.deepEqual(
      probes.map((p) => p.tool),
      first.actions.slice(1).map((a) => a.name),
    )
    assert.equal(probes.length, mode === 'learn' ? 1 : 2)
    for (const { mode: kind, tool, samples } of probes) {
      assert.equal(kind, 'text')
      assert.equal(samples.length, 2)
      for (const {
        input: { value },
        outputSha256,
      } of samples) {
        const expected =
          tool === 'desktop_uppercase'
            ? value.toUpperCase()
            : value + '\n' + value.split('\n').at(-1)
        assert.equal(outputSha256, hash(expected))
      }
    }
    await denied(
      first,
      (m) => m.source.selected.reverse(),
      (m) => (m.source.menus = ['File']),
      (m) => (m.identity.menus = ['File']),
      (m) => (m.identity.initial = hash('other')),
      (m) => (m.actions[1].inputSchema.properties.value.type = 'number'),
      (m) => (m.actions[1].name = 'desktop_something'),
      (m) =>
        ((m.identity.trials ?? m.identity.discovery.attempts.at(-1).trials)[0].observed = 'wrong'),
    )
  }
})

test('a reviewed text service retains only the independently retested path', async () => {
  const first = await editor('learn')
  const { trials, textOperation, ...window } = first.identity
  const expected = await resultProbes(first)
  const tools = first.source.selected
  delete first.source.learnText
  Object.assign(first.source, {
    retainedFrom: hash('earlier'),
    discoverText: true,
    selected: [...tools].sort(),
  })
  first.identity = {
    ...window,
    textOperations: [textOperation],
    discovery: { attempts: [{ outcome: 'uppercase', tools, trials }] },
  }
  assert.deepEqual(await resultProbes(first), expected)
  await denied(
    first,
    (m) => delete m.source.retainedFrom,
    (m) => m.identity.discovery.attempts[0].tools.reverse(),
  )
})

test('explicit traces and example-based tasks require two distinct transferable outputs', async () => {
  const make = (mode, map) =>
    fixture([slider('Scale')], (v) => (v.lines = [map(v.controls[0].value)]), mode, {
      name: 'scale_label',
      repeat: true,
      training: ['2', '5'].map((scale) => ({
        input: { scale },
        output: map(scale),
        ...(mode === 'learn' ? { steps: [{ tool: 'Scale', value: scale }] } : {}),
      })),
      heldOut: [{ input: { scale: '8' }, output: map('8') }],
      ...(mode === 'learn' ? {} : { discover: true }),
    })
  for (const mode of ['learn', 'discover', 'proposal']) {
    const first = await make(mode, (n) => (n === '5' ? 'five' : 'other'))
    assert.deepEqual(await resultProbes(first), [
      {
        mode: 'task',
        tool: 'desktop_task_scale_label',
        samples: [
          { input: { scale: '5' }, outputSha256: hash('five') },
          { input: { scale: '8' }, outputSha256: hash('other') },
        ],
      },
    ])
    await denied(
      first,
      (m) => (m.source.task.heldOut[0].output = 'changed'),
      (m) => (m.source.task.training[1].input.scale = '800'),
      (m) => m.identity.task.proofs[0].pop(),
      (m) => (m.identity.task.name = 'desktop_task_other'),
      (m) =>
        m.identity.task.proofs.forEach((pair) => pair.forEach((t) => (t.matches = ['line:9999']))),
    )
  }
  const long = await make('learn', (n) => (n === '8' ? 'x'.repeat(513) : 'x' + n))
  await assert.rejects(resultProbes(long), /DESKTOP_COMPOSE_SOURCE/)
})

test('offline discovery binds one producer route, both services, and both calibration witnesses', async () => {
  const first = await editor('auto'),
    second = documentService()
  const refs = {
    first: { directory: resolve('verbs'), pin: seal(first) },
    second: { directory: resolve('paper'), pin: seal(second) },
  }
  const choices = await resultChoices(refs, first, second)
  assert.equal(choices.length, 2)
  const [{ approval, plan, samples }, other] = choices
  assert.notEqual(approval, other.approval)
  assert.equal(plan.second, 'desktop_set_document')
  for (const key of ['first', 'second']) {
    const moved = structuredClone(refs)
    moved[key].directory += '_other'
    assert.notEqual((await resultChoices(moved, first, second))[0].approval, approval)
    moved[key].pin = hash('changed')
    await assert.rejects(resultChoices(moved, first, second), /COMPOSE_SOURCE/)
  }
  for (const mutate of [
    (m) => m.actions.push(m.actions[1]),
    (m) => (m.identity.trials[0].revealed = ['button']),
    (m) => (m.identity.trials[0].before = hash('other')),
    (m) => (m.source.selected = []),
    (m) => m.actions[1].inputSchema.properties.value.maxLength++,
    (m) => (m.source.menus = ['Edit']),
  ]) {
    const bad = structuredClone(second)
    mutate(bad)
    const changed = { ...refs, second: { ...refs.second, pin: seal(bad) } }
    await assert.rejects(resultChoices(changed, first, bad), /COMPOSE_SOURCE/)
  }
  const blank = hash('blank')
  const [demo, check] = samples.map(({ input, outputSha256 }, i) => {
    const args = inputSha256(input),
      trace = hash('trace' + i)
    return {
      inputSha256: args,
      outputSha256,
      handoffSha256: outputSha256,
      traceSha256: trace,
      digest: hash(JSON.stringify([approval, blank, args, outputSha256, trace])),
    }
  })
  const source = { ...refs, plan: { ...plan, document: { approval, blank } }, demo, check }
  await verifyResultDiscovery(source, first, second)
  for (const mutate of [
    (s) => (s.plan.document.approval = other.approval),
    (s) => (s.plan.document.blank = hash('shift')),
    (s) => (s.plan.first = other.plan.first),
    (s) => (s.plan.mode = 'task'),
    (s) => (s.demo = s.check),
    (s) => (s.demo.handoffSha256 = hash('other')),
    (s) => (s.check.traceSha256 = hash('changed')),
    (s) => (s.check.digest = s.demo.digest),
  ]) {
    const bad = structuredClone(source)
    mutate(bad)
    await assert.rejects(verifyResultDiscovery(bad, first, second), /COMPOSE_PROOF/)
  }
})

test('discovery binds an independently learned editor transformation and rejects unchanged calibrations', async () => {
  const first = await keypad(),
    second = await editor('auto')
  const refs = {
    first: { directory: resolve('calculator'), pin: seal(first) },
    second: { directory: resolve('editor'), pin: seal(second) },
  }
  const choices = await resultChoices(refs, first, second)
  assert.equal(choices.length, 4)
  assert.equal(new Set(choices.map((c) => c.approval)).size, 4)
  const select = (op) => choices.find((c) => c.plan.first === 'desktop_add' && c.plan.second === op)
  const open = async () => ({ first: await keypad(true), second: await editor('auto', true) })
  const idle = select('desktop_uppercase')
  await assert.rejects(tryResults(idle, open), /COMPOSE_REPLAY/)
  const choice = select('desktop_duplicate_last_line')
  const { transform, trials } = await tryResults(choice, open)
  assert.deepEqual(transform, { approval: choice.approval })
  assert.deepEqual(
    trials.map(({ handoff, output }) => [handoff, output]),
    [
      ['132', '132\n132'],
      ['54', '54\n54'],
    ],
  )
  const [demo, check] = trials.map(({ input, handoff, output, digest, traceSha256 }) => ({
    inputSha256: inputSha256(input),
    handoffSha256: hash(handoff),
    outputSha256: hash(output),
    digest,
    traceSha256,
  }))
  const s = chainSource.parse({
    type: 'chain',
    ...refs,
    plan: { ...choice.plan, transform },
    demo,
    check,
  })
  await verifyResultDiscovery(s, first, second)
  for (const change of [
    (t) => (t.plan.transform.approval = idle.approval),
    (t) => (t.plan.second = idle.plan.second),
    (t) => (t.demo.handoffSha256 = t.demo.outputSha256),
    (t) => (t.check.outputSha256 = t.demo.outputSha256),
    (t) => (t.check.outputSha256 = hash('new text')),
    (t) => (t.demo.traceSha256 = t.check.traceSha256),
  ]) {
    const changed = structuredClone(s)
    change(changed)
    await assert.rejects(verifyResultDiscovery(changed, first, second), /COMPOSE_PROOF/)
  }
  for (const extra of [
    { document: { blank: hash('view'), approval: choice.approval } },
    { target: { field: 'value', parameters: {} } },
    { mode: 'state' },
  ]) {
    assert.equal(chainSource.safeParse({ ...s, plan: { ...s.plan, ...extra } }).success, false)
  }
  for (const mutate of [
    (m) => m.actions.reverse(),
    (m) => (m.actions[1].inputSchema.properties.value.type = 'number'),
    (m) => m.identity.discovery.attempts.pop(),
    (m) => m.source.selected.reverse(),
    (m) => (m.source.trials = false),
  ]) {
    const bad = structuredClone(second)
    mutate(bad)
    await assert.rejects(
      resultChoices({ ...refs, second: { ...refs.second, pin: seal(bad) } }, first, bad),
      /COMPOSE_SOURCE/,
    )
  }
})
