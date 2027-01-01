import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { prepareComposition } from '../dist/live/desktop-compose.js'
import { stateExamples, verifyStateSources } from '../dist/live/desktop-state-plan.js'
import { manifest } from '../dist/live/manifest.js'
import { VERSION } from '../dist/version.js'

const legacy = '0.60.0'
const stamp = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const doc = 'desktop_set_document'
const select = 'desktop_select_size'
const image = 'sha256:' + stamp('synthetic image')
const offsets = [0, 1, 2, 1, 0, -1, -2, -1, 0]

function action(name, value) {
  return {
    name,
    description: 'Synthetic ' + name,
    mutates: !!value,
    inputSchema: {
      type: 'object',
      properties: value ? { value } : {},
      ...(value && { required: ['value'] }),
      additionalProperties: false,
    },
  }
}

// Construct both versions independently. In particular the outer choice
// approval covers the *old* numeric approval when reproducing an old pin.
function service(engine, kind) {
  const writer = kind === 'document'
  const setting = kind === 'settings' || kind === 'digits'
  const choice = kind === 'choice' || kind === 'collision'
  const label = kind === 'digits' ? '3D Mode' : kind === 'collision' ? 'Size' : 'Width'
  const key = label.toLowerCase().replace(' ', '_')
  const tool = 'desktop_set_' + key
  const file = '/usr/bin/' + kind
  const linux = {
    name: kind,
    launcher: '/usr/share/applications/' + kind + '.desktop',
    launcherDigest: stamp(kind),
    executableDigest: stamp(file),
  }
  const source = {
    type: 'desktop',
    file,
    digest: stamp(linux),
    linux,
    image,
    controls: [],
    trials: true,
  }
  const candidates = []
  function candidate(name, title, role = 'BUTTON', type = 'press', extra = {}) {
    const control = {
      label: title,
      path: [role === 'TOGGLE_BUTTON' ? 0 : 1, candidates.length % 2],
      role,
      kind: type,
      identifier: '',
      ...extra,
    }
    candidates.push({ name, title, control })
    return { name, title }
  }
  const options = choice
    ? ['A', 'B'].map((v) =>
        candidate('desktop_press_' + v.toLowerCase() + '_size', v + ' Size', 'TOGGLE_BUTTON'),
      )
    : []
  const bounds = { min: 8, max: 32 }
  let pair
  if (writer) candidate(doc, 'Document', 'TEXT', 'multiline')
  else if (setting) candidate(tool, label, 'SPIN_BUTTON', 'range', bounds)
  else
    pair = {
      increase: candidate('desktop_press_increase_' + key, 'Increase ' + label),
      decrease: candidate('desktop_press_decrease_' + key, 'Decrease ' + label),
    }
  const bundle = 'linux.' + kind,
    bridgeDigest = stamp('bridge'),
    initial = stamp([kind, 'start'])
  const window = stamp({ digest: source.digest, file, bundle, initial, bridgeDigest, candidates })
  source.approval = window
  source.selected = candidates.map((c) => c.name)
  const identity = {
    bundle,
    bridgeDigest,
    backend: 'atspi',
    ...linux,
    image,
    initial,
    approval: window,
    candidates,
  }
  const actions = [action('desktop_read')]
  if (writer) {
    identity.trials = [
      {
        name: doc,
        sample: 'A2m Sample',
        before: initial,
        after: stamp('filled'),
        changed: true,
        revealed: [],
      },
    ]
    actions.push(action(doc, { type: 'string', maxLength: 512 }))
  } else {
    if (setting) {
      const controls = [
        {
          name: tool,
          title: label,
          tool,
          kind: 'integer',
          ...bounds,
          initial: 20,
          samples: [14, 26],
        },
      ]
      source.settingsApproval = stamp([engine, 'settings', window, controls])
      identity.settingsProposal = { approval: source.settingsApproval, controls }
      identity.settingsEvidence = {
        repeats: 2,
        trials: [
          {
            tool,
            initial: 20,
            samples: [14, 26],
            states: [initial, stamp(14), stamp(26), initial],
          },
        ],
      }
    } else {
      const numeric = { title: label, tool, initial: 20, ...pair }
      const approval = stamp([engine, 'stepper', window, numeric, offsets, 12])
      const stepper = { approval, ...numeric }
      if (choice) {
        const plan = { title: 'Size', tool: select, initial: 'A Size', options, stepper }
        source.selected = [pair.increase.name, pair.decrease.name, ...options.map((o) => o.name)]
        source.choiceApproval = stamp([engine, 'choice', window, plan])
        identity.choiceProposal = { approval: source.choiceApproval, ...plan }
        identity.choiceEvidence = {
          repeats: 2,
          states: [initial, stamp('B'), initial],
          combined: [initial, stamp('B'), stamp('B21'), stamp(21), initial],
        }
        actions.push(action(select, { type: 'string', enum: options.map((o) => o.title) }))
      } else source.stepperApproval = approval
      identity.stepperProposal = stepper
      identity.stepperEvidence = {
        repeats: 2,
        step: 1,
        ...bounds,
        states: offsets.map((n) => (n ? stamp(20 + n) : initial)),
      }
    }
    actions.push(action(tool, { type: 'integer', minimum: 8, maximum: 32 }))
  }
  const current = manifest.parse({
    version: 1,
    engine: VERSION,
    source,
    visible: false,
    edit: true,
    identity,
    actions,
  })
  return { ...current, engine }
}

function pair(kind, engine = VERSION) {
  const first = service(engine, kind),
    second = service(engine, 'document')
  return { first, second, pin: stamp(first), withPin: stamp(second) }
}

// Standard agent recordings use prefixed tools only on the combined client.
function record({ first, pin, withPin }, number) {
  const {
    choiceProposal: choice,
    settingsProposal: settings,
    stepperProposal: stepper,
  } = first.identity
  const numeric = stepper ?? settings.controls[0]
  const field = { kind: 'range', label: numeric.title, tool: numeric.tool, value: '20' }
  const panel = (controls) => ({
    title: 'Panel',
    text: settings ? '' : controls.map((c) => c.value).join('\n'),
    controls,
  })
  const start = panel(
    choice
      ? [{ kind: 'choice', label: choice.title, tool: choice.tool, value: choice.initial }, field]
      : [field],
  )
  const blank = {
    title: 'Draft',
    text: '',
    controls: [{ kind: 'multiline', label: 'Document', tool: doc, value: '' }],
  }
  const alias = (prefix, v) => ({
    ...v,
    controls: v.controls.map((c) => ({ ...c, tool: prefix + '_' + c.tool })),
  })
  const initial = {
    first_desktop_read: alias('first', start),
    second_desktop_read: alias('second', blank),
  }
  const steps = []
  let final = start
  if (choice && number === 21) {
    final = panel([{ ...start.controls[0], value: 'B Size' }, field])
    steps.push({
      tool: 'first_' + choice.tool,
      input: { value: 'B Size' },
      output: { ...alias('first', final), applied: true },
    })
  }
  final = panel([...final.controls.slice(0, -1), { ...field, value: String(number) }])
  steps.push({
    tool: 'first_' + numeric.tool,
    input: { value: number },
    output: { ...alias('first', final), applied: true },
  })
  const value = final.text || String(number)
  const other = { ...blank, title: '* Draft', controls: [{ ...blank.controls[0], value }] }
  steps.push({
    tool: 'second_' + doc,
    input: { value },
    output: { ...alias('second', other), applied: true },
  })
  return { version: 1, pin, withPin, initial, steps, final, other, answer: value }
}

async function recordings(t, current, a = current, b = a) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-state-plan-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  async function files(name, values) {
    const dir = join(root, name)
    await mkdir(dir)
    for (const [key, value] of Object.entries(values))
      await writeFile(join(dir, key + '.json'), JSON.stringify(value))
    return dir
  }
  function save(name, session) {
    return files(name, { session, desktop: session.final, 'other-desktop': session.other })
  }
  const demo = await save('demo', record(a, 21)),
    check = await save('check', record(b, 22))
  const { pin, withPin, first, second } = current
  const read = () => stateExamples({ pin, withPin, demo, check }, first)
  return {
    read,
    preview: async () =>
      prepareComposition(await files('source', { live: first }), {
        pin,
        with: await files('target', { live: second }),
        withPin,
        demo,
        check,
        linuxImage: image,
      }),
  }
}

test('offline state previews bind current pins and reproduce 0.60 and 0.61 pins', async (t) => {
  for (const kind of ['choice', 'stepper', 'settings']) {
    const current = pair(kind)
    for (const engine of [
      VERSION,
      legacy,
      '0.61.0',
      '0.62.0',
      '0.63.0',
      '0.64.0',
      '0.65.0',
      '0.66.0',
      '0.67.0',
      '0.68.0',
      '0.69.0',
      '0.70.0',
      '0.71.0',
      '0.72.0',
      '0.73.0',
      '0.74.0',
      '0.75.0',
    ]) {
      const previous = pair(kind, engine)
      const { read, preview } = await recordings(t, current, previous)
      const { state } = await read()
      const { source, preview: report } = await preview()
      assert.deepEqual(report.pins, [current.pin, current.withPin])
      assert.deepEqual(source.plan.state, state)
      assert.deepEqual(
        state.prior,
        engine !== VERSION ? { engine, pin: previous.pin, withPin: previous.withPin } : undefined,
      )
      assert.deepEqual(
        report.inputSchema.properties,
        verifyStateSources(state, current.first, current.second, doc),
      )
      if (engine === VERSION) continue
      // Recomputing an older approval must not erase invalid current grants.
      for (const change of [
        (m) => (m.source[kind + 'Approval'] = stamp('other grant')),
        (m) => (m.identity[kind + 'Proposal'].approval = stamp('stale proposal')),
      ]) {
        const first = structuredClone(current.first)
        change(first)
        assert.throws(
          () => verifyStateSources(state, first, current.second, doc),
          /DESKTOP_COMPOSE_EXAMPLES/,
        )
      }
    }
  }
})

test('old demonstrations do not authorize drift on either side or a mixed version pair', async (t) => {
  const current = pair('choice'),
    old = pair('choice', legacy)
  const { state } = await (await recordings(t, current, old)).read()
  const divergent = structuredClone(current.first)
  divergent.identity.choiceProposal.stepper.approval = stamp('different nested stepper')
  assert.throws(
    () => verifyStateSources(state, divergent, current.second, doc),
    /DESKTOP_COMPOSE_EXAMPLES/,
  )
  for (const key of ['first', 'second']) {
    for (const change of [
      (m) => (m.source.file += '_other'),
      (m) => (m.source.image = 'sha256:' + stamp('other')),
      (m) => (m.source.trials = false),
      (m) => (m.identity.bridgeDigest = stamp('new bridge')),
      (m) => (m.actions[1].description += ' changed'),
      (m) => (m.actions[1].inputSchema.properties.value = { type: 'boolean' }),
      (m) => (m.identity.candidates[0].control.path = [9]),
      (m) => {
        if (m.identity.choiceEvidence) m.identity.choiceEvidence.states[1] = stamp('drift')
        else m.identity.trials[0].after = stamp('drift')
      },
    ]) {
      const changed = structuredClone(current)
      change(changed[key])
      assert.throws(
        () => verifyStateSources(state, changed.first, changed.second, doc),
        /DESKTOP_COMPOSE_(SOURCE|EXAMPLES)/,
      )
    }
  }
  for (const mixed of [
    { ...old, pin: current.pin },
    { ...old, withPin: current.withPin },
  ]) {
    const { preview } = await recordings(t, current, mixed)
    await assert.rejects(preview, /DESKTOP_COMPOSE_EXAMPLES/)
  }
  const { read } = await recordings(t, current, current, old)
  await assert.rejects(read, /DESKTOP_COMPOSE_EXAMPLES/)
})

test('current approvals require the original window and a single read action on each side', async (t) => {
  const current = pair('choice')
  const { state } = await (await recordings(t, current)).read()
  for (const key of ['first', 'second']) {
    for (const change of [
      (m) => (m.identity.approval = stamp('other window')),
      (m) => (m.source.approval = stamp('different scope')),
      (m) => (m.actions[0].name = 'desktop_inspect'),
      (m) => m.actions.push(action('desktop_read')),
      (m) => m.actions.push(action('desktop_set_extra', { type: 'integer' })),
    ]) {
      const changed = structuredClone(current)
      change(changed[key])
      assert.throws(
        () => verifyStateSources(state, changed.first, changed.second, doc),
        /DESKTOP_COMPOSE_SOURCE/,
        String(change),
      )
    }
  }
})

test('document trial must show a single unchanged scope with the approved blank as its starting point', async (t) => {
  const current = pair('stepper')
  const { state } = await (await recordings(t, current)).read()
  for (const change of [
    (m) => (m.source.menus = ['Edit']),
    (m) => m.source.selected.push('desktop_menu_select_all'),
    (m) => (m.identity.trials[0].changed = false),
    (m) => (m.identity.trials[0].after = m.identity.initial),
    (m) => (m.identity.trials[0].before = stamp('another window')),
    (m) => (m.identity.trials[0].revealed = ['Send']),
    (m) => (m.identity.candidates[0].control.kind = 'text'),
    (m) => m.identity.trials.push(m.identity.trials[0]),
  ]) {
    const second = structuredClone(current.second)
    change(second)
    assert.throws(
      () => verifyStateSources(state, current.first, second, doc),
      /DESKTOP_COMPOSE_SOURCE/,
      String(change),
    )
  }
})

test('state field aliases keep the verb when a leading digit or shared suffix would lose input', async (t) => {
  for (const [kind, values] of [
    ['digits', { set_3d_mode: 21 }],
    ['collision', { select_size: 'B Size', set_size: 21 }],
  ]) {
    const current = pair(kind)
    const { read } = await recordings(t, current)
    const { demo, state } = await read()
    assert.deepEqual(demo.input, values)
    assert.deepEqual(
      Object.keys(verifyStateSources(state, current.first, current.second, doc)),
      Object.keys(values),
    )
  }
})
