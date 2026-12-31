import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { desktopLesson } from '../dist/live/local.js'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'

const enabled = process.env.ANY2MCP_ATSPI_TEST === '1'
const calculatorImage = process.env.ANY2MCP_ATSPI_IMAGE
const formsImage = process.env.ANY2MCP_ATSPI_FORMS_IMAGE
const uri = 'live://session/export/txt'

async function exercise(t, target, linuxImage, lesson, cases, invalid, discovery) {
  if (linuxImage !== undefined) assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-task-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const open = { linuxImage, confirmOpen: true }
  const menu = discovery?.menu
  const preview = await createLive('desktop', target, { ...open, menu, out: join(root, 'view') })
  assert.deepEqual(preview.actions, ['desktop_read'])
  assert.equal(preview.identity.backend, 'atspi')
  assert.equal(preview.identity.image, linuxImage)
  const titles = new Map()
  function select(label, kind) {
    const matches = preview.identity.candidates.filter((c) => c.title === label)
    assert.equal(matches.length, 1, label)
    if (kind) assert.equal(matches[0].control.kind, kind)
    titles.set(matches[0].name, label)
  }
  if (discovery) {
    for (const row of [...lesson.training, ...lesson.heldOut])
      assert.deepEqual(Object.keys(row).sort(), ['input', 'output'])
    for (const label of discovery.titles) select(label)
  } else {
    for (const step of lesson.training.flatMap((row) => row.steps))
      if (typeof step === 'string') select(step, 'press')
      else select(step.tool, 'range')
  }
  const out = join(root, 'service')
  const file = join(root, 'lesson.json')
  await writeFile(file, JSON.stringify(lesson), { flag: 'wx', mode: 0o600 })
  const grant = { ...open, confirmEdit: true }
  const options = {
    ...grant,
    menu,
    [discovery ? 'discoverTask' : 'learnTask']: file,
    out,
    approveVisible: preview.identity.approval,
    allowTool: [...titles.keys()],
  }
  await assert.rejects(createLive('desktop', target, options), /DESKTOP_TASK_SCOPE/)
  if (discovery)
    await assert.rejects(
      createLive('desktop', target, { ...options, learnTask: file, confirmTrials: true }),
      /DESKTOP_TASK_SCOPE/,
    )
  const report = await createLive('desktop', target, { ...options, confirmTrials: true })
  const name = 'desktop_task_' + lesson.name
  const task = report.identity.task
  assert.deepEqual(report.actions, ['desktop_read', name])
  assert.equal(report.identity.approval, preview.identity.approval)
  assert.equal(task.name, name)
  assert.equal(task.proofs.length, lesson.training.length + lesson.heldOut.length)
  for (const [a, b] of task.proofs) {
    assert.deepEqual(a, b)
    assert.ok(a.matches.includes(task.channel))
  }
  if (discovery) {
    const { attempts, selected } = task.search
    assert.ok(attempts.length > 1)
    assert.deepEqual(attempts[selected].plan, task.plan)
    assert.equal(attempts[selected].trials.length, lesson.training.length)
    for (const { plan, trials } of attempts) {
      assert.ok(trials.length > 0 && trials.length <= lesson.training.length)
      for (const step of plan.steps) if (step.kind !== 'keys') assert.ok(titles.has(step.tool))
      for (const tool of Object.values(plan.digits)) assert.ok(titles.has(tool))
    }
  }
  await assert.rejects(withLive(out, report.pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)
  await withLive(out, report.pin, grant, async (client) => {
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ['desktop_read', name])
    const read = () => call(client, 'desktop_read', {})
    assert.equal((await read()).text, '')
    if (discovery?.idle) await delay(discovery.idle)
    await assert.rejects(client.readResource({ uri }), /DESKTOP_TASK_MISSING/)
    await assert.rejects(call(client, options.allowTool[0], {}), /not found/)
    for (const [i, { input, output }] of cases.entries()) {
      const result = await call(client, name, input)
      assert.equal(result.applied, true)
      assert.equal(result.verification, lesson.repeat ? 'repeat' : 'integer')
      assert.equal(result.text, output)
      const state = await read()
      assert.equal(state.text, output)
      assert.deepEqual(state.controls.map((c) => c.tool).filter(Boolean), [name])
      assert.deepEqual(state.document, {
        uri,
        bytes: Buffer.byteLength(output),
        sha256: createHash('sha256').update(output).digest('hex'),
      })
      if (!i) {
        for (const args of invalid) await assert.rejects(call(client, name, args))
        assert.deepEqual(await read(), state)
      }
      const { contents } = await client.readResource({ uri })
      assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), Buffer.from(output))
    }
  })
  return { task, titles }
}

const sum = (left, right, output) => ({ input: { left, right }, output })
const guide = await readFile(new URL('../docs/installation.md', import.meta.url), 'utf8')
const examples = [...guide.matchAll(/^```json\n([\s\S]*?)\n```$/gm)].map(([, block]) =>
  JSON.parse(block),
)
const samples = examples.filter((x) => x.name === 'add')

test('the installation example uses only the approved calculator keys', () => {
  assert.equal(samples.length, 1)
  const lesson = desktopLesson.parse(samples[0])
  const keys = [...new Set(lesson.training.flatMap((row) => row.steps))].sort()
  assert.deepEqual(keys, [...'0123456789', 'add', 'result'])
  for (const key of keys) assert.ok(guide.includes('--allow-tool desktop_press_' + key))
})

const skip = !enabled || (process.platform !== 'linux' && calculatorImage === undefined)
for (const [program, discover] of [
  ['mate-calc', false],
  ['galculator', false],
  ['mate-calc', true],
]) {
  test(
    discover
      ? 'AT-SPI2 discovers mate-calc addition from answers with a competing subtraction key'
      : 'AT-SPI2 learns a reusable addition task from ' + program + ' button traces',
    { skip, timeout: 300000 },
    async (t) => {
      const lesson = desktopLesson.parse(samples[0])
      const key = (s) => (s === 'add' ? '+' : s === 'result' ? '=' : s)
      for (const row of lesson.training) {
        assert.ok(row.steps.every((s) => typeof s === 'string' && /^(?:[0-9]|add|result)$/.test(s)))
        if (discover) delete row.steps
        else if (program === 'galculator') row.steps = row.steps.map(key)
      }
      const { task, titles } = await exercise(
        t,
        '/usr/bin/' + program,
        calculatorImage,
        lesson,
        [sum('28', '47', '75'), sum('123', '9', '132')],
        [
          { left: '1234567', right: '1' },
          { left: '01', right: '2' },
          { left: '1', right: '3+4' },
          { left: '2', right: '3', extra: '4' },
        ],
        discover && { titles: ['subtract', ...'76108', 'result', ...'95234', 'add'] },
      )
      assert.equal(task.verification.relation.op, '+')
      assert.deepEqual(Object.keys(task.plan.digits), [...'0123456789'])
      assert.deepEqual(
        task.plan.steps.map((s) => s.kind),
        ['keys', 'fixed', 'keys', 'fixed'],
      )
      if (discover) {
        const fixed = (plan) =>
          plan.steps.filter((s) => s.kind === 'fixed').map((s) => titles.get(s.tool))
        assert.deepEqual(fixed(task.plan), ['add', 'result'])
        assert.ok(task.search.attempts.some(({ plan }) => fixed(plan).includes('subtract')))
      }
    },
  )
}

for (const discover of [false, true]) {
  test(
    discover
      ? 'AT-SPI2 discovers Gcolor3 assignments with unrelated parameter names'
      : 'AT-SPI2 learns three Gcolor3 range assignments and exports the independently repeated color',
    { skip: !enabled || !formsImage, timeout: 300000 },
    async (t) => {
      // Neither the input order nor the approval order gives away the RGB mapping.
      const rgb = (red, green, blue) =>
        discover ? { alpha: green, beta: blue, gamma: red } : { red, green, blue }
      const color = (red, green, blue, output) => ({ input: rgb(red, green, blue), output })
      const lesson = {
        name: 'color',
        repeat: true,
        training: [color('13', '82', '174', '#0d52ae'), color('207', '44', '106', '#cf2c6a')],
        heldOut: [color('23', '197', '84', '#17c554')],
      }
      if (!discover) {
        for (const row of lesson.training) {
          row.steps = [
            { tool: 'Red:', value: row.input.red },
            { tool: 'Green:', value: row.input.green },
            { tool: 'Blue:', value: row.input.blue },
          ]
        }
      }
      const { task, titles } = await exercise(
        t,
        '/usr/bin/gcolor3',
        formsImage,
        lesson,
        [color('16', '144', '230', '#1090e6'), color('221', '112', '68', '#dd7044')],
        [rgb('-1', '41', '2'), rgb('80', '42', '256')],
        discover && { titles: ['Blue:', 'Red:', 'Green:'] },
      )
      assert.deepEqual(task.verification, { repeat: true })
      if (discover) {
        assert.deepEqual(
          Object.fromEntries(task.plan.steps.map((s) => [s.input, titles.get(s.tool)])),
          { alpha: 'Green:', beta: 'Blue:', gamma: 'Red:' },
        )
      } else {
        assert.deepEqual(
          task.plan.steps.map((s) => s.input),
          ['red', 'green', 'blue'],
        )
      }
    },
  )
}

test(
  'AT-SPI2 discovers Pluma title case among competing Edit menu commands',
  { skip, timeout: 300000 },
  async (t) => {
    const title = 'Edit › Change Case › Title Case'
    const upper = 'Edit › Change Case › All Upper Case'
    const select = 'Edit › Select All'
    const phrase = (words, output) => ({ input: { words }, output })
    const lesson = {
      name: 'headings',
      repeat: true,
      training: [phrase('blue moon', 'Blue Moon'), phrase('river bank', 'River Bank')],
      heldOut: [phrase('summer bay', 'Summer Bay')],
    }
    const { task, titles } = await exercise(
      t,
      '/usr/bin/pluma',
      calculatorImage,
      lesson,
      [phrase('new day', 'New Day'), phrase('south river park', 'South River Park')],
      [{ words: '' }, { words: 'a'.repeat(513) }],
      { menu: ['Edit'], titles: [upper, title, 'Document', select] },
    )
    assert.deepEqual(task.verification, { repeat: true })
    const path = (plan) => plan.steps.map((s) => titles.get(s.tool))
    assert.deepEqual(path(task.plan), ['Document', select, title])
    assert.ok(task.search.attempts.some(({ plan }) => path(plan).includes(upper)))
  },
)

test(
  'AT-SPI2 discovers a Gucharmap field and command from the installation example',
  {
    skip: !enabled || !formsImage,
    timeout: 180000,
  },
  async (t) => {
    const lesson = examples.find((x) => x.name === 'preview_size')
    assert.ok(lesson?.repeat)
    const points = (value, output) => ({ input: { points: value }, output })
    const { task, titles } = await exercise(
      t,
      '/usr/bin/gucharmap',
      formsImage,
      lesson,
      [points('32', '38.0'), points('45', '53.0')],
      [{ points: '4' }, { points: '401' }],
      { menu: ['View'], titles: ['View › Zoom Out', 'Font Size', 'View › Zoom In'] },
    )
    assert.deepEqual(
      task.plan.steps.map((s) => titles.get(s.tool)),
      ['Font Size', 'View › Zoom In'],
    )
    assert.equal(titles.get(task.channel), 'Font Size')
  },
)

test(
  'a client can leave Geany idle before running a discovered line join',
  {
    skip: !enabled || !formsImage,
    timeout: 180000,
  },
  async (t) => {
    const row = (lines, output) => ({ input: { lines }, output })
    const join = 'Edit › Format › Join Lines'
    const lesson = {
      name: 'join_lines',
      repeat: true,
      training: [row('Blue\nRose\nSun', 'Blue Rose Sun'), row('Ginkgo\nTree 27', 'Ginkgo Tree 27')],
      heldOut: [row('Summer\nlight', 'Summer light')],
    }
    // Geany 2.0 changes its status line on edits after an idle period.
    // The trial must still agree with the complete, original window evidence.
    const { task, titles } = await exercise(
      t,
      '/usr/bin/geany',
      formsImage,
      lesson,
      [row('north\nlake\nstation', 'north lake station'), row('甲\n乙\n丙', '甲 乙 丙')],
      [{ lines: '' }],
      { menu: ['Edit'], titles: ['Edit › Select All', join, 'Document'], idle: 2400 },
    )
    assert.deepEqual(
      task.plan.steps.map((s) => titles.get(s.tool)),
      ['Document', join],
    )
  },
)
