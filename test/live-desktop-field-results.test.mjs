import test from 'node:test'
import assert from 'node:assert/strict'
import { VERSION } from '../dist/version.js'
import { hash } from '../dist/live/local.js'
import { describe } from '../dist/live/manifest.js'
import { desktopApproval, inspect, locate } from '../dist/live/desktop.js'
import { learnDesktopBatch } from '../dist/live/desktop-batch.js'
import { effectName, learnDesktopEffects } from '../dist/live/desktop-effects.js'
import { learnDesktopForm } from '../dist/live/desktop-form.js'
import { retestSuggestions } from '../dist/live/desktop-suggestions.js'
import { keypadPlans } from '../dist/live/desktop-operations.js'
import { fieldProbes } from '../dist/live/desktop-field-results.js'

const level = 'desktop_set_level'
const badge = 'desktop_set_badge'
const form = {
  kind: 'form',
  result: badge,
  tools: [level, 'desktop_set_scale', 'desktop_press_compute'],
  name: 'desktop_form_badge_from_level_scale_compute',
}
const effect = {
  kind: 'effect',
  tools: ['desktop_set_note', 'desktop_menu_edit_select', 'desktop_menu_edit_upper'],
  name: effectName('desktop_menu_edit_upper'),
}

// Generate real calibration records against an in-memory window. The extractor
// gets just the serialized manifest; no host, examples or application path exists.
async function learn(mode, tie = false) {
  const batch = mode === 'batch' || mode === 'keypad'
  const menus = batch ? ['Edit'] : undefined
  const start = {
    title: 'Synthetic',
    lines: [],
    controls: [
      ...['Level', 'Scale'].map((label, i) => ({
        kind: 'range',
        role: 'SPIN_BUTTON',
        min: 0,
        max: 20,
        value: i ? '0' : '5',
        label,
      })),
      { kind: 'text', role: 'ENTRY', value: '', label: 'Badge' },
      ...['Lower', 'Fixed', 'Raise', 'Compute', ...'0123456789+='].map((label) => ({
        kind: 'press',
        role: 'BUTTON',
        label,
      })),
      { kind: 'multiline', role: 'TEXT', value: '', label: 'Note' },
      ...(batch
        ? ['Upper', 'Select'].map((label) => ({
            kind: 'menu',
            role: 'MENU_ITEM',
            groups: menus,
            label,
          }))
        : []),
    ].map((c, i) => ({ ...c, identifier: '', path: [i], disabled: false })),
  }
  const candidates = inspect(start)
  const { name, tools } = keypadPlans(candidates)[0]
  const plans = mode === 'keypad' ? [effect, { kind: 'keypad', name, tools }] : [form, effect]
  const selected = batch
    ? plans.flatMap((p) => p.tools)
    : mode === 'form'
      ? form.tools
      : [level, 'desktop_press_raise', 'desktop_press_lower', 'desktop_press_fixed'].sort()
  const find = (v, name) => locate(v, candidates.find((c) => c.name === name).control)
  let current = start
  const b = {
    start,
    actions: selected,
    locate: (v, i) => find(v, selected[i]),
    read: async () => current,
    next: async () => (current = structuredClone(start)),
    close: async () => {},
    readings: (v) => ({
      [badge]: v.controls[2].value,
      [level]: v.controls[0].value,
      desktop_set_note: find(v, 'desktop_set_note').value,
      'line:0': v.lines[0] ?? '',
    }),
    perform: async (before, c, value) => {
      current = structuredClone(before)
      const [n, scale, result] = current.controls
      const note = find(current, 'desktop_set_note')
      if (value !== undefined) current.controls[c.path[0]].value = String(value)
      else if (c.label === 'Compute') {
        const sum = Number(n.value) + Number(scale.value)
        result.value = 'private ' + (tie && sum === 20 ? 16 : sum)
      } else if (c.label === 'Select') note.selected = note.value
      else if (c.label === 'Upper' && note.selected) {
        note.value = note.value.toUpperCase()
        delete note.selected
      } else if (c.label === 'Fixed') n.value = '1'
      else if (['Raise', 'Lower'].includes(c.label))
        n.value = String(Number(n.value) + (c.label === 'Raise' ? 1 : -1))
      else if (c.kind === 'press') {
        const line = (before.lines[0] ?? '') + c.label
        current.lines = [
          line.endsWith('=')
            ? String(
                line
                  .slice(0, -1)
                  .split('+')
                  .reduce((a, t) => a + Number(t), 0),
              )
            : line,
        ]
      }
      return { after: current, applied: true }
    },
  }
  const source = {
    type: 'desktop',
    file: '/missing/Offline.app',
    digest: hash('source'),
    controls: [],
    trials: true,
    selected,
    menus,
  }
  const identity = {
    bundle: 'org.test',
    bridgeDigest: hash('bridge'),
    initial: hash(JSON.stringify(start)),
    candidates,
    menus,
  }
  source.approval = identity.approval = desktopApproval(source, identity)
  if (batch)
    source.suggestions = identity.suggestions = retestSuggestions(
      identity.approval,
      candidates,
      menus,
      plans,
    )
  else if (mode === 'form') source.formResult = badge
  else source.discoverEffects = true
  const app = batch
    ? await learnDesktopBatch(b, plans, candidates)
    : mode === 'form'
      ? await learnDesktopForm(b, badge)
      : await learnDesktopEffects(b)
  const m = {
    version: 1,
    engine: VERSION,
    visible: false,
    edit: true,
    source,
    identity: { ...identity, ...app.identity },
    actions: describe(app),
  }
  await app.close()
  return JSON.parse(JSON.stringify(m))
}

const sample = (input, value) => ({ input, outputSha256: hash(value) })
const baseline = sample({ level: '6', scale: '10' }, 'private 16')
const joint = sample({ level: '15', scale: '5' }, 'private 20')

test('offline forms use baseline and joint challenge, or a witnessed contrast when they agree', async () => {
  const first = await learn('form')
  const copy = structuredClone(first)
  assert.deepEqual(await fieldProbes(first), [
    { mode: 'task', tool: 'desktop_form_badge', samples: [baseline, joint] },
  ])
  assert.deepEqual(first, copy)
  assert.deepEqual((await fieldProbes(await learn('form', true)))[0].samples, [
    sample({ level: '11', scale: '10' }, 'private 21'),
    sample(joint.input, 'private 16'),
  ])
})

test('offline effects keep only the two verified commands, even with interleaved failed probes', async () => {
  const m = await learn('effects')
  const probes = await fieldProbes(m)
  assert.deepEqual(
    probes,
    ['lower', 'raise'].map((cmd, i) => ({
      mode: 'task',
      tool: effectName('desktop_press_' + cmd),
      samples: ['6', '15'].map((value) => sample({ value }, String(Number(value) + (i ? 1 : -1)))),
    })),
  )
  const unchanged = structuredClone(m)
  for (const trial of unchanged.identity.effects.trials)
    trial.states[1] = unchanged.identity.initial
  await assert.rejects(fieldProbes(unchanged), /DESKTOP_COMPOSE_SOURCE/)
  m.identity.effects.trials[0].states[0] = hash('other')
  await assert.rejects(fieldProbes(m), /DESKTOP_COMPOSE_SOURCE/)
})

test('batch uses each approved channel and trial in action order, without output text or intermediate actions', async () => {
  const m = await learn('batch')
  const probes = await fieldProbes(m)
  assert.deepEqual(
    probes.map((p) => p.tool),
    [form.name, effect.name],
  )
  assert.deepEqual(probes[0].samples, [baseline, joint])
  assert.deepEqual(
    probes[1].samples,
    ['blue River\ncopper Hill\nSilver Leaf', 'pine Street\nLake view\nmoon Garden'].map((value) =>
      sample({ value }, value.toUpperCase()),
    ),
  )
  for (const alter of [
    (x) => x.source.selected.pop(),
    (x) => (x.source.suggestions.approval = hash('other')),
    (x) => x.identity.candidates.reverse(),
    (x) => x.actions.reverse(),
    (x) => x.actions[1].inputSchema.required.pop(),
    (x) => (x.actions[2].mutates = false),
    (x) => (x.actions[2].description = 'not the same contract'),
    (x) => x.identity.batch[0].form.trials.pop(),
    (x) =>
      x.identity.batch[0].form.trials.forEach((t) => {
        if (t.input.level === '15') t.input.level = '16'
      }),
    (x) => x.identity.batch[1].effects.trials[1].path.pop(),
    (x) => x.identity.batch[1].effects.operations[0].verification.challenges.reverse(),
  ]) {
    const altered = structuredClone(m)
    alter(altered)
    await assert.rejects(fieldProbes(altered), /DESKTOP_COMPOSE_SOURCE/, String(alter))
  }
})

test('a reviewed keypad in a batch is checked against its own sealed lesson', async () => {
  const m = await learn('keypad')
  assert.deepEqual((await fieldProbes(m))[1], {
    mode: 'task',
    tool: 'desktop_add',
    samples: [sample({ left: '128', right: '4' }, '132'), sample({ left: '48', right: '6' }, '54')],
  })
  m.identity.batch[1].operations[0].proofs[3][1].output = hash('other')
  await assert.rejects(fieldProbes(m), /DESKTOP_COMPOSE_SOURCE/)
})
