import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { desktopApproval, desktopInputSchema, inspect, locate } from '../dist/live/desktop.js'
import { choiceActions, learnChoice, proposeChoice } from '../dist/live/desktop-choice.js'
import { learnSettings, proposeSettings } from '../dist/live/desktop-settings.js'
import { learnStepper, proposeStepper } from '../dist/live/desktop-stepper.js'
import { stateProbes } from '../dist/live/desktop-state-probes.js'
import { discoveryPlan, verifyDiscovery } from '../dist/live/desktop-state-discovery.js'
import { inputSha256 } from '../dist/live/desktop-params.js'
import { describe, manifest, seal } from '../dist/live/manifest.js'
import { hash } from '../dist/live/local.js'
import { VERSION } from '../dist/version.js'

const toggle = { role: 'TOGGLE_BUTTON', kind: 'press', label: 'Outline', value: true }
const setting = { role: 'SPIN_BUTTON', kind: 'range', label: 'Scale', min: 0, max: 20, value: '10' }
const checkbox = { role: 'CHECK_BOX', kind: 'check', label: 'Grid', value: false }
const row = ['Book View', 'Page View', 'Wide View'].map((label, i) => ({
  ...toggle,
  label,
  value: i === 1,
}))
const buttons = ['Decrease', 'Increase'].map((d) => ({
  kind: 'press',
  role: 'BUTTON',
  label: d + ' Width',
}))

// Exercise the real approval and calibration functions with an in-memory
// control tree. No application, model, temporary file or bridge is involved.
async function fixture({ labels = [], fields = [], step = 0 } = {}) {
  const mode = fields.length ? 'settings' : labels.length ? 'choice' : 'stepper'
  const start = {
    title: 'Preview',
    lines: step ? ['40'] : [],
    controls: [...fields, ...labels, ...(step ? buttons : [])].map((c, i) => ({
      ...c,
      path: [i < labels.length ? 0 : 1, i],
      disabled: false,
      identifier: '',
    })),
  }
  const source = {
    type: 'desktop',
    file: resolve('Mock.app'),
    digest: hash('app'),
    controls: [],
    trials: true,
  }
  const candidates = inspect(start)
  const identity = {
    bundle: 'mock.app',
    bridgeDigest: hash('bridge'),
    initial: hash(JSON.stringify(start)),
    candidates,
  }
  const approval = desktopApproval(source, identity)
  const [propose, learn] = {
    choice: [proposeChoice, learnChoice],
    stepper: [proposeStepper, learnStepper],
    settings: [proposeSettings, learnSettings],
  }[mode]
  const proposal = propose(start, approval, candidates)
  assert.ok(proposal)
  const actions =
    mode === 'choice'
      ? choiceActions(proposal)
      : mode === 'stepper'
        ? [proposal.increase.name, proposal.decrease.name]
        : proposal.controls.map((c) => c.name)
  const selected = actions.map((name) => candidates.find((c) => c.name === name).control)
  let current = start
  const observed = []
  const app = await learn(
    {
      start,
      actions,
      locate: (v, i) => locate(v, selected[i]),
      next: async () => (current = start),
      read: async () => current,
      perform: async (v, target, value) => {
        const after = structuredClone(v)
        const index = v.controls.indexOf(target)
        if (target.role === 'BUTTON')
          after.lines = [
            String(Number(v.lines[0]) + (target.label.startsWith('Increase') ? step : -step)),
          ]
        else if (labels.length)
          after.controls.slice(0, labels.length).forEach((c, i) => {
            c.value = i === index
          })
        else after.controls[index].value = target.kind === 'range' ? String(value) : !target.value
        current = after
        observed.push(after)
        return { after, applied: true }
      },
    },
    proposal,
  )
  const first = manifest.parse({
    version: 1,
    engine: VERSION,
    visible: false,
    edit: true,
    source: { ...source, approval, selected: actions, [mode + 'Approval']: proposal.approval },
    identity: { ...identity, approval, ...app.identity },
    actions: describe(app),
  })
  return { first, observed }
}

function denied(first, ...changes) {
  for (const change of changes) {
    const copy = structuredClone(first)
    change(copy)
    assert.throws(() => stateProbes(copy), { message: 'DESKTOP_COMPOSE_SOURCE' }, String(change))
  }
}

test('state probes preserve every approved setting and the declared order, including a solitary switch', async () => {
  const { first } = await fixture({ fields: [toggle, setting, checkbox] })
  const saved = structuredClone(first)
  const { tools, samples } = stateProbes(first)
  assert.deepEqual(tools, ['desktop_set_outline', 'desktop_set_scale', 'desktop_set_grid'])
  assert.deepEqual(samples, [
    { desktop_set_outline: false, desktop_set_scale: 5, desktop_set_grid: true },
    { desktop_set_outline: true, desktop_set_scale: 15, desktop_set_grid: false },
  ])
  for (const item of samples) assert.deepEqual(Object.keys(item), tools)
  assert.deepEqual(first, saved)
  const single = await fixture({ fields: [checkbox] })
  assert.deepEqual(stateProbes(single.first).samples, [
    { desktop_set_grid: true },
    { desktop_set_grid: false },
  ])
  denied(
    first,
    (m) => m.identity.settingsEvidence.trials[0].states.pop(),
    (m) => (m.identity.settingsEvidence.trials[1].samples[0] = 1),
    (m) => (m.identity.settingsProposal.controls[1].initial = 19),
    (m) => (m.identity.settingsEvidence.trials[1].states[1] = m.identity.initial),
    (m) =>
      (m.identity.settingsEvidence.trials[1].states[1] =
        m.identity.settingsEvidence.trials[0].states[1]),
    (m) => (m.identity.settingsEvidence.trials[1].states[3] = hash('not restored')),
    (m) => (m.source.settingsApproval = hash('stale')),
    (m) => m.actions[2].inputSchema.properties.value.maximum++,
    (m) => m.actions.reverse(),
    (m) => m.actions.pop(),
  )
})

test('choice probes follow the calibrated cycle and use the initial value when only two choices exist', async () => {
  const { first } = await fixture({ labels: row })
  assert.deepEqual(stateProbes(first), {
    tools: ['desktop_select_view'],
    samples: [{ desktop_select_view: 'Book View' }, { desktop_select_view: 'Wide View' }],
  })
  const pair = await fixture({ labels: row.slice(0, 2) })
  assert.equal(stateProbes(pair.first).samples[1].desktop_select_view, 'Page View')
  denied(
    first,
    (m) => m.identity.choiceProposal.options.reverse(),
    (m) => (m.identity.choiceProposal.initial = 'Wide View'),
    (m) => (m.identity.choiceEvidence.states[1] = m.identity.choiceEvidence.states[2]),
    (m) => (m.identity.choiceEvidence.repeats = 1),
    (m) => m.identity.choiceEvidence.states.pop(),
    (m) => m.actions[1].inputSchema.properties.value.enum.reverse(),
    (m) => (m.source.choiceApproval = hash('different grant')),
  )
})

test('mixed samples occur in the verified trajectory, with the original numeric step and full schema', async () => {
  const { first, observed } = await fixture({ labels: row, step: 3 })
  const { samples, tools } = stateProbes(first)
  assert.deepEqual(tools, ['desktop_select_view', 'desktop_set_width'])
  assert.deepEqual(samples, [
    { desktop_select_view: 'Book View', desktop_set_width: 43 },
    { desktop_select_view: 'Page View', desktop_set_width: 37 },
  ])
  for (const s of samples)
    assert.ok(
      observed.some(
        (v) =>
          v.controls.find((c) => c.value === true)?.label === s.desktop_select_view &&
          Number(v.lines[0]) === s.desktop_set_width,
      ),
    )
  denied(
    first,
    (m) => delete m.identity.stepperProposal,
    (m) => delete m.identity.choiceEvidence.combined,
    (m) => (m.identity.choiceEvidence.combined[2] = m.identity.choiceEvidence.states[1]),
    (m) => (m.identity.choiceEvidence.combined[3] = m.identity.stepperEvidence.states[2]),
    (m) => m.identity.choiceProposal.stepper.initial++,
    (m) => m.actions[2].inputSchema.properties.value.enum.pop(),
    (m) => m.actions.splice(1, 2, m.actions[2], m.actions[1]),
  )
})

test('stepper probes require exact bounds, repeated observations and full restoration', async () => {
  const { first } = await fixture({ step: 1 })
  assert.deepEqual(stateProbes(first), {
    tools: ['desktop_set_width'],
    samples: [{ desktop_set_width: 41 }, { desktop_set_width: 39 }],
  })
  denied(
    first,
    (m) => m.identity.stepperEvidence.min--,
    (m) => m.identity.stepperEvidence.max++,
    (m) => (m.identity.stepperEvidence.step = 0),
    (m) => (m.identity.stepperEvidence.states[4] = hash('not restored')),
    (m) => (m.identity.stepperEvidence.states[3] = hash('different')),
    (m) => (m.identity.stepperEvidence.states[2] = m.identity.stepperEvidence.states[6]),
    (m) => (m.identity.stepperEvidence.states[8] = hash('not restored')),
    (m) => m.identity.stepperProposal.initial++,
    (m) => (m.identity.stepperProposal.increase.name = 'desktop_press_other'),
    (m) => (m.source.stepperApproval = hash('stale')),
    (m) => (m.actions[1].inputSchema.properties.value.type = 'number'),
  )
})

test('state probes reject missing, unrelated, ambiguous or unapproved controls before a trial', async () => {
  const { first } = await fixture({ labels: row, step: 2 })
  denied(
    first,
    (m) => (m.edit = false),
    (m) => (m.visible = true),
    (m) => (m.source.trials = false),
    (m) => (m.source.menus = ['Edit']),
    (m) => m.source.selected.reverse(),
    (m) => (m.source.file += '2'),
    (m) => (m.identity.bridgeDigest = hash('other bridge')),
    (m) => (m.identity.approval = hash('other window')),
    (m) => (m.identity.initial = hash('other state')),
    (m) => (m.identity.candidates[0].control.path = [5, 6]),
    (m) => m.identity.candidates.pop(),
    (m) => m.identity.candidates.push(m.identity.candidates[0]),
    (m) => (m.identity.settingsEvidence = {}),
    (m) => (m.actions[1].mutates = false),
    (m) => (m.actions[1].inputSchema.required = []),
    (m) => (m.actions[2].inputSchema.additionalProperties = true),
    (m) => (m.actions[1].name = m.actions[2].name),
    (m) => m.actions.push(m.actions[0]),
    (m) => m.actions.shift(),
  )
})

// A second pinned application with one blank, independently exercised document.
function editor() {
  const control = {
    kind: 'multiline',
    label: 'Document',
    path: [1],
    identifier: '',
    role: 'TEXT',
    disabled: false,
    value: '',
  }
  const name = 'desktop_set_document'
  const source = {
    type: 'desktop',
    file: resolve('Editor.app'),
    digest: hash('editor'),
    controls: [],
    selected: [name],
    trials: true,
  }
  const identity = {
    bundle: 'mock.editor',
    bridgeDigest: hash('bridge'),
    initial: hash('blank'),
    candidates: inspect({ title: 'Draft', controls: [control], lines: [] }),
  }
  const approval = desktopApproval(source, identity)
  const trials = [
    {
      name,
      sample: 'A2m Sample',
      before: identity.initial,
      after: hash('written'),
      changed: true,
      revealed: [],
    },
  ]
  return manifest.parse({
    version: 1,
    engine: VERSION,
    visible: false,
    edit: true,
    source: { ...source, approval },
    identity: { ...identity, approval, trials },
    actions: describe({
      tools: [
        { name: 'desktop_read', description: 'Read', mutates: false, inputSchema: {} },
        { name, description: 'Write', mutates: true, inputSchema: desktopInputSchema(control) },
      ],
    }),
  })
}

test('automatic composition binds the ordered fields, both locations and the checked document without opening either program', async () => {
  const { first } = await fixture({ fields: [toggle, setting, checkbox] })
  const second = editor()
  const refs = {
    first: { directory: resolve('source'), pin: seal(first) },
    second: { directory: resolve('sink'), pin: seal(second) },
  }
  const preview = discoveryPlan(refs, first, second)
  const { plan, approval, samples } = preview
  assert.deepEqual(preview.binding.labels, ['Outline', 'Scale', 'Grid'])
  assert.deepEqual(preview.inputSchema.required, ['outline', 'scale', 'grid'])
  assert.equal(plan.state.projection, 'labels')
  assert.deepEqual(
    samples.map((s) => s.input),
    [
      { outline: false, scale: 5, grid: true },
      { outline: true, scale: 15, grid: false },
    ],
  )
  assert.deepEqual(discoveryPlan(refs, first, second), preview)
  for (const key of ['first', 'second']) {
    const moved = structuredClone(refs)
    moved[key].directory += '_other'
    assert.notEqual(discoveryPlan(moved, first, second).approval, approval)
    moved[key].pin = hash('changed')
    assert.throws(() => discoveryPlan(moved, first, second), /COMPOSE_SOURCE/)
  }
  for (const change of [
    (m) => (m.identity.trials[0].sample = 'Existing'),
    (m) => m.identity.trials[0].revealed.push('Publish'),
    (m) => (m.identity.trials[0].after = m.identity.initial),
    (m) => (m.identity.candidates[0].control.label = 'Search'),
    (m) => m.identity.candidates.push(m.identity.candidates[0]),
    (m) => m.actions[1].inputSchema.properties.value.maxLength++,
    (m) => m.actions.push(m.actions[1]),
    (m) => (m.source.menus = ['Edit']),
    (m) => (m.edit = false),
  ]) {
    const modified = structuredClone(second)
    change(modified)
    const fresh = { ...refs, second: { ...refs.second, pin: seal(modified) } }
    assert.throws(() => discoveryPlan(fresh, first, modified), /COMPOSE_SOURCE/, String(change))
  }

  // Even a resealed chain must match the original trial order, approval and traces.
  const [demo, check] = samples.map(({ input }, index) => {
    const args = inputSha256(input),
      output = hash('out' + index),
      trace = hash('steps' + index)
    return {
      inputSha256: args,
      outputSha256: output,
      handoffSha256: output,
      traceSha256: trace,
      digest: hash(JSON.stringify([approval, args, output, trace])),
    }
  })
  const state = {
    fields: plan.state.fields,
    start: hash('start'),
    blank: hash('blank'),
    discovery: { approval, projection: 'labels' },
  }
  const chain = { ...refs, plan: { ...plan, state }, demo, check }
  verifyDiscovery(chain, first, second)
  for (const change of [
    (s) => (s.plan.state.discovery.approval = hash('new')),
    (s) => (s.plan.state.discovery.projection = 'text'),
    (s) => s.plan.state.fields.reverse(),
    (s) => (s.plan.second = 'desktop_set_other'),
    (s) => (s.demo = s.check),
    (s) => (s.check.handoffSha256 = s.demo.handoffSha256),
    (s) => (s.check.traceSha256 = hash('different')),
  ]) {
    const forged = structuredClone(chain)
    change(forged)
    assert.throws(() => verifyDiscovery(forged, first, second), /COMPOSE_PROOF/, String(change))
  }
})
