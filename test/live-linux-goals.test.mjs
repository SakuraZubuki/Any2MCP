import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'
import {
  inventory,
  suggestionFor,
  approvedSuggestions,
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

async function simulated(t, scenario) {
  const requests = []
  const server = createServer(async (req, res) => {
    const message = await json(req)
    const data = JSON.parse(message.messages.at(-1).content)
    requests.push(data)
    const i = scenario.goals.indexOf(data.goal)
    const id = (items, label) => items?.find((c) => c.label === label)?.id
    const labels = scenario.expected[i]
    let choice
    if (data.menus) {
      const route =
        scenario.kind === 'keypad'
          ? data.keypad.find((c) => c.label.startsWith(i ? 'Add' : 'Multiply'))?.id
          : scenario.kind === 'form'
            ? 'form'
            : id(data.menus, 'Edit')
      choice = { route }
    } else if (data.inputs) {
      choice = {
        fit: 'supported',
        input1: id(data.inputs, labels[0]),
        input2: id(data.inputs, labels[1]),
        input3: id(data.inputs, labels[2]),
        output: id(data.outputs, scenario.result),
        button: 'none',
      }
    } else {
      choice = {
        field: id(data.fields, labels[0]),
        helper: id(data.commands, labels[1]),
        command: id(data.commands, labels[2]),
      }
    }
    res.end(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(choice) } }],
      }),
    )
  })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { endpoint: 'http://127.0.0.1:' + server.address().port, requests }
}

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
        const mock = actual ? undefined : await simulated(t, scenario)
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
