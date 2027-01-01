import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { simulateDesktopGoals } from './live-model-peer.mjs'
import test from 'node:test'
import { call } from '../dist/client.js'
import { VERSION } from '../dist/version.js'
import { hash } from '../dist/live/local.js'
import { createLive, withLive } from '../dist/live/index.js'
import {
  inventory,
  mapWindowPlan,
  retestSuggestions,
  suggestionFor,
  approvedSuggestions,
  verifyPriorSuggestions,
  verifySuggestions,
} from '../dist/live/desktop-suggestions.js'
import { inspect } from '../dist/live/desktop.js'

const model = 'local-operator'
const endpoint = 'http://127.0.0.1:1'
const digest = '1'.repeat(64)
const temporary = async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-goals-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('multi-task previews and grants cannot authorize one another or widen a reviewed scope', async (t) => {
  const root = await temporary(t)
  const out = join(root, 'missing')
  const target = join(root, 'unopened.app')
  const preview = { out, confirmOpen: true, suggest: ['format a title'], endpoint, model }
  const trial = {
    out,
    confirmOpen: true,
    applySuggestions: 'never-read.json',
    approveSuggestions: digest,
    confirmEdit: true,
    confirmTrials: true,
  }
  for (const options of [preview, trial]) {
    for (const extra of [
      { allowTool: ['desktop_set_document'] },
      { discoverOperations: true },
      { menu: ['Edit'] },
      { menus: true },
      { discoverText: true },
      { learnTask: 'missing' },
      { suggestEffects: 'x' },
      { suggestForm: 'x' },
      { approveVisible: digest },
      { only: ['desktop_read'] },
    ])
      await assert.rejects(
        createLive('desktop', target, { ...options, ...extra }),
        /DESKTOP_SUGGEST_SCOPE/,
      )
    await assert.rejects(createLive('web', target, options), /DESKTOP_SUGGEST_SCOPE/)
  }
  for (const extra of [
    { confirmEdit: true },
    { confirmTrials: true },
    { applySuggestions: 'missing' },
    { approveSuggestions: digest },
  ])
    await assert.rejects(
      createLive('desktop', target, { ...preview, ...extra }),
      /DESKTOP_SUGGEST_SCOPE/,
    )
  for (const extra of [
    { confirmEdit: false },
    { confirmTrials: false },
    { model },
    { endpoint },
    { suggest: ['x'] },
    { applySuggestions: undefined },
    { approveSuggestions: undefined },
    { approveSuggestions: 'invalid' },
  ])
    await assert.rejects(
      createLive('desktop', target, { ...trial, ...extra }),
      /DESKTOP_SUGGEST_SCOPE/,
    )
  await assert.rejects(
    createLive('desktop', target, { ...preview, endpoint: 'http://localhost:80' }),
    /LIVE_AGENT_ENDPOINT/,
  )
  assert.deepEqual(await readdir(root), [])
})

test('approval binds displayed labels, result, menu, ordering and the exact union of writes', async (t) => {
  const root = await temporary(t),
    file = join(root, 'report.json')
  const candidates = inspect({
    controls: ['Document', 'Result', 'Select All', 'Capitalize', 'Other'].map((label, i) => ({
      kind: i < 2 ? 'multiline' : 'menu',
      label,
      identifier: '',
      path: [i],
      disabled: false,
      ...(i < 2
        ? { value: '', role: 'TEXT' }
        : { groups: [i === 4 ? 'Tools' : 'Edit'], role: 'MENU_ITEM' }),
    })),
  })
  const [field, output, helper, command, other] = candidates
  const pool = inventory(candidates, candidates)
  const effect = { kind: 'effect', controls: [field, helper, command] }
  const form = { kind: 'form', inputs: [field], output }
  const suggest = (choices) => suggestionFor(digest, candidates, pool, ['Edit'], choices)
  for (const choices of [
    [effect, effect],
    [form],
    [{ ...effect, controls: [field, helper, other] }],
    [effect, { ...form, output: field }],
  ])
    assert.equal(suggest(choices), null)
  const suggestions = suggest([effect, form])
  const report = {
    version: 1,
    application: 'desktop',
    edit: false,
    actions: ['desktop_read'],
    identity: { approval: digest, candidates, trials: [] },
    suggestions,
  }
  await writeFile(file, JSON.stringify(report))
  const scope = await approvedSuggestions(file, suggestions.approval)
  assert.deepEqual(scope.selected, [field.name, helper.name, command.name])
  verifySuggestions(scope, candidates, pool)
  for (const extra of [
    { menus: [] },
    { approval: '0'.repeat(64) },
    { selected: [...scope.selected, output.name] },
  ])
    assert.throws(
      () => verifySuggestions({ ...scope, ...extra }, candidates, pool),
      /SUGGEST_APPROVAL/,
    )
  for (const change of [
    (r) => (r.identity.candidates[0].title = 'Other'),
    (r) => r.suggestions.menus.push('Tools'),
    (r) => r.suggestions.plans.reverse(),
    (r) => (r.suggestions.plans[1].result = field.name),
    (r) => r.suggestions.plans[0].tools.pop(),
    (r) => (r.edit = true),
  ]) {
    const r = structuredClone(report)
    change(r)
    await writeFile(file, JSON.stringify(r))
    await assert.rejects(approvedSuggestions(file, suggestions.approval), /SUGGEST_APPROVAL/)
  }
})

function reviewFixture() {
  const candidates = inspect({
    controls: [
      { kind: 'multiline', role: 'TEXT', label: 'Draft' },
      { kind: 'range', role: 'SLIDER', label: 'Size', min: 5, max: 400 },
      { kind: 'press', role: 'PUSH_BUTTON', label: 'Calculate' },
      { kind: 'text', role: 'ENTRY', label: 'Caption' },
      { kind: 'menu', role: 'MENU_ITEM', label: 'Select All', groups: ['Edit'] },
      { kind: 'menu', role: 'MENU_ITEM', label: 'Title Case', groups: ['Edit', 'Case'] },
      { kind: 'menu', role: 'MENU_ITEM', label: 'Wrap', groups: ['Format'] },
    ].map((c, i) => ({ ...c, identifier: '', path: [i], disabled: false })),
  })
  const [draft, size, button, output, helper, command, wrap] = candidates
  const pool = inventory(candidates, candidates)
  const menus = ['Edit', 'Format']
  const suggestions = suggestionFor(digest, candidates, pool, menus, [
    { kind: 'effect', controls: [draft, helper, command] },
    { kind: 'form', inputs: [draft, size], button, output },
    { kind: 'effect', controls: [draft, wrap] },
  ])
  return { candidates, pool, menus, plans: suggestions.plans }
}

function approvalFor(suggestions) {
  return {
    approval: digest,
    trials: true,
    suggestions,
    selected: [...new Set(suggestions.plans.flatMap((p) => p.tools))],
    ...(suggestions.menus.length && { menus: [...suggestions.menus] }),
  }
}

test('review binds the original engine, candidate order and every control relationship', () => {
  const { candidates, menus, plans } = reviewFixture()
  const engine = '0.52.0'
  function prior(items, actions) {
    const approval = hash(JSON.stringify([engine, digest, items, menus, actions]))
    return approvalFor({ approval, menus, plans: actions })
  }
  const source = prior(candidates, plans)
  const verify = (s, items = candidates, version = engine) =>
    verifyPriorSuggestions(s, items, version)
  verify(source)
  assert.throws(() => verify(source, candidates, '0.52.1'), /DESKTOP_REVIEW_PROOF/)
  assert.throws(() => verify(source, [...candidates].reverse()), /DESKTOP_REVIEW_PROOF/)
  for (const extra of [
    { approval: '2'.repeat(64) },
    { selected: [...source.selected].reverse() },
    { selected: [...source.selected, plans[1].result] },
    { menus: ['Format', 'Edit'] },
  ])
    assert.throws(() => verify({ ...source, ...extra }), /DESKTOP_REVIEW_PROOF/)

  // Even a recomputed digest cannot authorize a substituted field, moved
  // helper across menus, ambiguous identity or a noncanonical plan name.
  for (const mutate of [
    (c, p) => (p[1].result = c[0].name),
    (c, p) => (p[0].tools[1] = c[6].name),
    (c, p) => (p[1].name = 'desktop_custom'),
    (c) => (c[1].control.kind = 'press'),
    (c) => (c[1].title = 'Unrelated'),
    (c) => c.push({ ...c[3], name: 'desktop_set_other' }),
    (c) => c.push({ ...c[3], name: c[0].name }),
    (c) => (c[0].title = c[0].control.label = 'Password'),
  ]) {
    const [items, actions] = structuredClone([candidates, plans])
    mutate(items, actions)
    assert.throws(() => verify(prior(items, actions), items), /DESKTOP_REVIEW_PROOF/)
  }
})

test('a review relocates only index paths, including the separate result field', () => {
  const { candidates, plans } = reviewFixture()
  const [effect, form] = plans
  const map = (items, plan = form) => mapWindowPlan(plan, candidates, items)
  const expected = {
    status: 'available',
    relocated: false,
    titles: ['Draft', 'Size', 'Calculate'],
    resultTitle: 'Caption',
  }
  assert.deepEqual(map([...candidates].reverse()), expected)
  for (const index of [0, 1, 2, 3]) {
    const moved = structuredClone(candidates)
    moved[index].control.path = [9, 18]
    assert.deepEqual(map(moved), { ...expected, relocated: true })
    moved.splice(index, 1)
    assert.deepEqual(map(moved), { ...expected, status: 'removed' })
  }
  for (const mutate of [
    (c) => (c[3].name = 'desktop_set_renamed'),
    (c) => (c[3].title = c[3].control.label = 'Renamed'),
    (c) => (c[1].control.min = 4),
    (c) => (c[1].control.max = 401),
    (c) => (c[3].control.identifier = 'next'),
    (c) => (c[0].control.kind = 'text'),
    (c) => (c[2].control.role = 'TOGGLE_BUTTON'),
    (c) => c.push({ ...c[3], name: 'desktop_set_conflict' }),
    (c) => c.push({ ...c[1], name: c[3].name }),
  ]) {
    const updated = structuredClone(candidates)
    updated[0].control.path = [99]
    mutate(updated)
    assert.deepEqual(map(updated), { ...expected, status: 'changed' })
  }
  const updated = structuredClone(candidates)
  updated[5].control.groups = ['Format', 'Case']
  assert.deepEqual(map(updated, effect), {
    status: 'changed',
    relocated: false,
    titles: ['Draft', 'Edit › Select All', 'Edit › Case › Title Case'],
  })
  assert.throws(() => mapWindowPlan(form, [], updated), /DESKTOP_REVIEW_PROOF/)
})

test('a second button for the same operation invalidates the old keypad binding', () => {
  const keypad = (labels) =>
    inspect({
      controls: labels.map((label, i) => ({
        kind: 'press',
        role: 'PUSH_BUTTON',
        path: [i],
        label,
        identifier: '',
        disabled: false,
      })),
    })
  const labels = [...'0123456789+=']
  const old = keypad(labels)
  const [plan] = suggestionFor(
    digest,
    old,
    inventory(old, old),
    [],
    [{ kind: 'keypad', name: 'desktop_add' }],
  ).plans
  const saved = approvalFor(retestSuggestions(digest, old, [], [plan]))
  verifyPriorSuggestions(saved, old, VERSION)
  assert.deepEqual(mapWindowPlan(plan, old, keypad([...labels, '-'])), {
    status: 'available',
    relocated: false,
    titles: labels,
  })
  assert.equal(mapWindowPlan(plan, old, keypad([...labels, 'Add'])).status, 'changed')
  const wrong = { ...plan, tools: [...plan.tools].reverse() }
  assert.throws(() => retestSuggestions(digest, old, [], [wrong]), /DESKTOP_REVIEW_PROOF/)
})

test('only retained services may read a superset of their remaining menu paths', async (t) => {
  const { candidates, pool, menus, plans } = reviewFixture()
  const file = join(await temporary(t), 'report.json')
  const retainedFrom = 'a'.repeat(64)
  for (const keep of [[plans[1]], [plans[2]], [plans[2], plans[0]]]) {
    const suggestions = retestSuggestions(digest, candidates, menus, keep)
    assert.equal(
      suggestions.approval,
      hash(JSON.stringify([VERSION, digest, candidates, menus, keep])),
    )
    const source = approvalFor(suggestions)
    const retained = { ...source, retainedFrom }
    verifySuggestions(retained, candidates, pool)
    verifyPriorSuggestions(retained, candidates, VERSION)
    assert.throws(() => verifySuggestions(source, candidates, pool), /DESKTOP_SUGGEST_APPROVAL/)
    assert.throws(() => verifyPriorSuggestions(source, candidates, VERSION), /DESKTOP_REVIEW_PROOF/)
    for (const extra of [
      { retainedFrom: 'unverified' },
      { menus: ['Format'] },
      { menus: [...menus].reverse() },
      { selected: [...retained.selected, candidates[3].name] },
    ])
      assert.throws(
        () => verifySuggestions({ ...retained, ...extra }, candidates, pool),
        /DESKTOP_SUGGEST_APPROVAL/,
      )
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        application: 'desktop',
        edit: false,
        actions: ['desktop_read'],
        identity: { approval: digest, candidates, trials: [] },
        suggestions,
        retainedFrom,
      }),
    )
    await assert.rejects(
      approvedSuggestions(file, suggestions.approval),
      /DESKTOP_SUGGEST_APPROVAL/,
    )
  }
  assert.throws(
    () => retestSuggestions(digest, candidates, ['Edit'], [plans[2]]),
    /DESKTOP_REVIEW_PROOF/,
  )
  const formOnly = approvalFor(retestSuggestions(digest, candidates, [], [plans[1]]))
  verifySuggestions(formOnly, candidates, pool)
  verifyPriorSuggestions(formOnly, candidates, VERSION)
})

const image = process.env.ANY2MCP_ATSPI_IMAGE
const forms = process.env.ANY2MCP_ATSPI_FORMS_IMAGE
const port = process.env.ANY2MCP_ATSPI_MODEL_PORT
const hsv = ['Hue:', 'Saturation:', 'Value:']
const rgb = ['Red:', 'Green:', 'Blue:']
const upper = 'Edit › Change Case › All Upper Case'
const lower = 'Edit › Change Case › All Lower Case'
const scenarios = [
  {
    app: 'gcolor3',
    linuxImage: forms,
    kind: 'form',
    goals: [
      '将色相、饱和度、明度三个数转换成十六进制颜色代码',
      '将红、绿、蓝三个颜色分量转换成十六进制颜色代码',
    ],
    expected: [hsv, rgb],
    result: 'Color Name:',
    calls: [
      [{ hue: '210', saturation: '60', value: '80' }, '#528fcc'],
      [{ red: '13', green: '82', blue: '174' }, '#0d52ae'],
      [{ hue: '300', saturation: '60', value: '100' }, '#ff66ff'],
    ],
  },
  {
    app: 'pluma',
    linuxImage: image,
    kind: 'effect',
    goals: ['把整篇文档的英文字母全部转为大写', '把整篇文档的英文字母全部转为小写'],
    expected: [upper, lower].map((title) => ['Document', 'Edit › Select All', title]),
    calls: [
      [{ value: 'Lake 秋' }, 'LAKE 秋'],
      [{ value: 'BIRD 南' }, 'bird 南'],
      [{ value: 'seed 3' }, 'SEED 3'],
    ],
  },
  {
    app: 'galculator',
    linuxImage: image,
    kind: 'keypad',
    goals: ['计算两个整数的乘积', '计算两个整数的和'],
    expected: ['*', '+'].map((op) => [...'0123456789', op, '=']),
    calls: [
      [{ left: '23', right: '17' }, '391'],
      [{ left: '28', right: '47' }, '75'],
      [{ left: '21', right: '19' }, '399'],
    ],
  },
]

for (const scenario of scenarios)
  for (const actual of [false, true]) {
    const { app, linuxImage, goals, kind, expected, calls } = scenario
    test(
      'AT-SPI2 learns two ' +
        app +
        ' goals in one service (' +
        (actual ? 'local model' : 'simulation') +
        ')',
      {
        skip: process.env.ANY2MCP_ATSPI_TEST !== '1' || !linuxImage || (actual && !port),
        timeout: 480000,
      },
      async (t) => {
        assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
        const root = await temporary(t)
        const preview = join(root, 'view'),
          out = join(root, 'service')
        const mock = actual ? undefined : await simulateDesktopGoals(t, scenario)
        const endpoint = mock?.endpoint ?? 'http://127.0.0.1:' + port
        const open = { linuxImage, confirmOpen: true }
        const target = '/usr/bin/' + app
        const r = await createLive('desktop', target, {
          ...open,
          model,
          endpoint,
          suggest: goals,
          out: preview,
        })
        assert.deepEqual(r.actions, ['desktop_read'])
        assert.equal(r.edit, false)
        const { plans, approval, menus } = r.suggestions
        assert.deepEqual(menus, kind === 'effect' ? ['Edit'] : [])
        const title = (name) => r.identity.candidates.find((c) => c.name === name)?.title
        assert.deepEqual(
          plans.map((p) => p.kind),
          [kind, kind],
        )
        assert.deepEqual(
          plans.map((p) => p.tools.map(title)),
          expected,
        )
        for (const p of plans) assert.equal(title(p.result), scenario.result)
        if (mock) {
          assert.doesNotMatch(
            JSON.stringify(mock.requests),
            /"value"|desktop_|#ffffff|sha256:|\/usr\/bin/,
          )
          assert.equal(mock.requests.length, kind === 'keypad' ? 2 : 4)
        }
        const grant = { ...open, confirmEdit: true }
        const options = {
          ...grant,
          out,
          confirmTrials: true,
          applySuggestions: join(preview, 'report.json'),
          approveSuggestions: approval,
        }
        await assert.rejects(
          createLive('desktop', target, { ...options, approveSuggestions: r.identity.approval }),
          /SUGGEST_APPROVAL/,
        )
        const service = await createLive('desktop', target, options)
        assert.deepEqual(service.identity.suggestions, r.suggestions)
        assert.deepEqual(
          service.actions.slice().sort(),
          ['desktop_read', ...plans.map((p) => p.name)].sort(),
        )
        for (const d of [preview, out])
          for (const file of ['live.json', 'report.json', 'mcp.json']) {
            const data = await readFile(join(d, file), 'utf8')
            for (const s of [model, endpoint, ...goals]) assert.ok(!data.includes(s))
            if (d === preview && file !== 'report.json') assert.ok(!data.includes('suggestions'))
          }
        await rm(preview, { recursive: true })
        await withLive(out, service.pin, grant, async (client) => {
          await assert.rejects(call(client, plans[0].tools[0], {}), /not found/)
          for (const [i, [args, text]] of calls.entries()) {
            const result = await call(client, plans[i % 2].name, args)
            assert.equal(result.text, text)
            assert.equal((await call(client, 'desktop_read', {})).text, text)
            const { contents } = await client.readResource({ uri: result.document.uri })
            assert.equal(Buffer.from(contents[0].blob, 'base64').toString(), text)
          }
        })
        if (mock) assert.equal(mock.requests.length, kind === 'keypad' ? 2 : 4)
      },
    )
  }

test('field probes need a dedicated review, fresh app and explicit trial permission', async (t) => {
  const root = await temporary(t)
  const view = { out: join(root, 'none'), confirmOpen: true, discoverFields: true }
  const probe = { ...view, approveFields: digest, confirmTrials: true, confirmEdit: true }
  const app = join(root, 'absent.app')
  for (const stage of [view, probe]) {
    await assert.rejects(createLive('web', app, stage), /DESKTOP_FIELDS_SCOPE/)
    for (const extra of [
      { model },
      { endpoint },
      { readOnly: true },
      { discoverOperations: true },
      { suggest: ['a task'] },
      { applySuggestions: 'does-not-exist', approveSuggestions: digest },
      { allowTool: ['desktop_set_value'] },
      { only: ['desktop_read'] },
      { menu: ['Edit'] },
      { discoverForm: 'result' },
      { approveVisible: digest },
      { learnText: true },
    ])
      await assert.rejects(
        createLive('desktop', app, { ...stage, ...extra }),
        /DESKTOP_FIELDS_SCOPE/,
      )
  }
  for (const options of [
    { ...view, confirmEdit: true },
    { ...view, confirmTrials: true },
    { ...probe, discoverFields: false },
    { ...probe, confirmTrials: false },
    { ...probe, confirmEdit: false },
    { ...probe, approveFields: 'x' },
  ])
    await assert.rejects(createLive('desktop', app, options), /DESKTOP_FIELDS_SCOPE/)
  assert.deepEqual(await readdir(root), [])
})

// The same discovery path must work with different toolkits, captions,
// ranges, field order, and a different set of auxiliary displays.
for (const { app, linuxImage, fields, alpha, channel, sample, passive } of [
  {
    app: 'gcolor3',
    linuxImage: forms,
    fields: hsv,
    alpha: 'Opacity:',
    channel: 'Color Name:',
    sample: { hue: '210', saturation: '60', value: '80' },
  },
  {
    app: 'color-picker',
    linuxImage: process.env.ANY2MCP_ATSPI_QT_IMAGE,
    fields: ['Hue:', 'Sat:', 'Val:'],
    alpha: 'Alpha channel:',
    channel: 'HTML:',
    sample: { hue: '210', sat: '153', val: '204' },
    passive: [{ title: 'Text', count: 2 }],
  },
  {
    app: 'kcolorchooser',
    linuxImage: process.env.ANY2MCP_ATSPI_DIALOGS_IMAGE,
    fields: ['Hue:', 'Sat:', 'Val:'],
    channel: 'HTML:',
    sample: { hue: '210', sat: '153', val: '204' },
  },
])
  test(
    'AT-SPI2 discovers both ' + app + ' field groups without a model or demonstrations',
    {
      skip: process.env.ANY2MCP_ATSPI_TEST !== '1' || !linuxImage,
      timeout: 360000,
    },
    async (t) => {
      assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
      const root = await temporary(t)
      const target = '/usr/bin/' + app
      const open = { confirmOpen: true, linuxImage }
      const grant = { ...open, confirmEdit: true }
      const trial = { ...grant, confirmTrials: true }
      const preview = join(root, 'preview'),
        probe = join(root, 'probe'),
        out = join(root, 'service')
      const view = await createLive('desktop', target, {
        ...open,
        auto: true,
        out: preview,
      })
      assert.deepEqual(view.discovery, { mode: 'fields', menus: [] })
      assert.deepEqual(view.actions, ['desktop_read'])
      assert.equal(view.edit, false)
      assert.equal(view.fieldEvidence, undefined)
      assert.equal(view.suggestions, undefined)
      const { approval, inputs, outputs } = view.fieldProposal
      const writable = [...rgb, ...fields, ...(alpha ? [alpha] : [])]
      assert.deepEqual(inputs.map((c) => c.title).sort(), writable.sort())
      assert.deepEqual(outputs.map((c) => c.title).sort(), [...writable, channel].sort())
      if (app === 'kcolorchooser') {
        // The host dialog also contains confirmation, screen-picking,
        // and custom-palette buttons. None can participate in discovery.
        assert.deepEqual(
          view.identity.candidates.map((c) => c.title).sort(),
          [...writable, channel].sort(),
        )
      }
      assert.deepEqual(view.fieldProposal.passive, passive)
      for (const c of inputs) assert.equal(new Set(c.samples).size, 3)
      const run = { ...trial, discoverFields: true, out: probe }
      await assert.rejects(
        createLive('desktop', target, { ...run, approveFields: view.identity.approval }),
        /DESKTOP_FIELDS_APPROVAL/,
      )
      const report = await createLive('desktop', target, { ...run, approveFields: approval })
      assert.deepEqual(report.identity, view.identity)
      assert.deepEqual(report.actions, ['desktop_read'])
      assert.deepEqual(report.fieldProposal, view.fieldProposal)
      assert.equal(report.edit, false)
      const { trials, repeats } = report.fieldEvidence
      assert.equal(repeats, 2)
      assert.equal(trials.length, inputs.length * 3)
      assert.doesNotMatch(JSON.stringify(report.fieldEvidence), /#[0-9a-f]{6}/i)
      for (const input of inputs) {
        const rows = trials.filter((t) => t.tool === input.name)
        assert.equal(rows.length, 3)
        assert.ok(rows.every((t) => input.samples.includes(t.input) && t.before !== t.after))
        if (input.title === alpha) assert.ok(rows.every((t) => !t.changed.length))
      }
      const { plans } = report.suggestions
      assert.equal(plans.length, 2)
      const title = (name) => outputs.find((c) => c.name === name).title
      const toolFor = (fields) =>
        plans.find(
          (p) =>
            p.tools.length === fields.length && p.tools.every((n) => fields.includes(title(n))),
        ).name
      const rgbTool = toolFor(rgb),
        hsvTool = toolFor(fields)
      assert.notEqual(rgbTool, hsvTool)
      for (const p of plans) {
        assert.equal(p.kind, 'form')
        assert.equal(title(p.result), channel)
      }
      const apply = { ...trial, out, applySuggestions: join(probe, 'report.json') }
      await assert.rejects(
        createLive('desktop', target, { ...apply, approveSuggestions: approval }),
        /DESKTOP_SUGGEST_APPROVAL/,
      )
      const service = await createLive('desktop', target, {
        ...apply,
        approveSuggestions: report.suggestions.approval,
      })
      assert.deepEqual(service.actions.slice().sort(), ['desktop_read', rgbTool, hsvTool].sort())
      for (const dir of [preview, probe]) await rm(dir, { recursive: true })
      await withLive(out, service.pin, grant, async (client) => {
        const unused = alpha ? inputs.find((c) => c.title === alpha).name : 'desktop_press_ok'
        await assert.rejects(call(client, unused, { value: 33 }), /not found/)
        if (passive)
          await assert.rejects(call(client, 'desktop_set_text', { value: 'x' }), /not found/)
        for (const [name, params, expected] of [
          [rgbTool, { red: '13', green: '82', blue: '174' }, '#0d52ae'],
          [hsvTool, sample, '#528fcc'],
          [rgbTool, { red: '29', green: '170', blue: '99' }, '#1daa63'],
          [rgbTool, { red: '128', green: '128', blue: '0' }, '#808000'],
        ]) {
          const result = await call(client, name, params)
          assert.equal(result.text, expected)
          assert.equal((await call(client, 'desktop_read', {})).text, expected)
          const { contents } = await client.readResource({ uri: result.document.uri })
          assert.equal(Buffer.from(contents[0].blob, 'base64').toString(), expected)
        }
      })
    },
  )
