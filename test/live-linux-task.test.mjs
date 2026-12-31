import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

async function exercise(t, target, linuxImage, lesson, cases, invalid) {
  if (linuxImage !== undefined) assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-task-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const open = { linuxImage, confirmOpen: true }
  const preview = await createLive('desktop', target, { ...open, out: join(root, 'view') })
  assert.deepEqual(preview.actions, ['desktop_read'])
  assert.equal(preview.identity.backend, 'atspi')
  assert.equal(preview.identity.image, linuxImage)
  const selected = new Set()
  for (const { steps } of lesson.training) {
    for (const step of steps) {
      const label = typeof step === 'string' ? step : step.tool
      const matches = preview.identity.candidates.filter((c) => c.title === label)
      assert.equal(matches.length, 1, label)
      assert.equal(matches[0].control.kind, typeof step === 'string' ? 'press' : 'range')
      selected.add(matches[0].name)
    }
  }
  const out = join(root, 'service')
  const learnTask = join(root, 'lesson.json')
  await writeFile(learnTask, JSON.stringify(lesson), { flag: 'wx', mode: 0o600 })
  const grant = { ...open, confirmEdit: true }
  const options = {
    ...grant,
    learnTask,
    out,
    approveVisible: preview.identity.approval,
    allowTool: [...selected],
  }
  await assert.rejects(createLive('desktop', target, options), /DESKTOP_TASK_SCOPE/)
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
  await assert.rejects(withLive(out, report.pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)
  await withLive(out, report.pin, grant, async (client) => {
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ['desktop_read', name])
    const read = () => call(client, 'desktop_read', {})
    assert.equal((await read()).text, '')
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
  return task
}

const sum = (left, right, output) => ({ input: { left, right }, output })
const guide = await readFile(new URL('../docs/installation.md', import.meta.url), 'utf8')
const samples = [...guide.matchAll(/^```json\n([\s\S]*?)\n```$/gm)]
  .map(([, block]) => JSON.parse(block))
  .filter((x) => x.name === 'add')

test('the installation example uses only the approved calculator keys', () => {
  assert.equal(samples.length, 1)
  const lesson = desktopLesson.parse(samples[0])
  const keys = [...new Set(lesson.training.flatMap((row) => row.steps))].sort()
  assert.deepEqual(keys, [...'0123456789', 'add', 'result'])
  for (const key of keys) assert.ok(guide.includes('--allow-tool desktop_press_' + key))
})

for (const program of ['mate-calc', 'galculator']) {
  test(
    'AT-SPI2 learns a reusable addition task from ' + program + ' button traces',
    {
      skip: !enabled || (process.platform !== 'linux' && calculatorImage === undefined),
      timeout: 240000,
    },
    async (t) => {
      const lesson = desktopLesson.parse(samples[0])
      const key = (s) => (s === 'add' ? '+' : s === 'result' ? '=' : s)
      for (const row of lesson.training) {
        assert.ok(row.steps.every((s) => typeof s === 'string' && /^(?:[0-9]|add|result)$/.test(s)))
        if (program === 'galculator') row.steps = row.steps.map(key)
      }
      const task = await exercise(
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
      )
      assert.equal(task.verification.relation.op, '+')
      assert.deepEqual(Object.keys(task.plan.digits), [...'0123456789'])
      assert.deepEqual(
        task.plan.steps.map((s) => s.kind),
        ['keys', 'fixed', 'keys', 'fixed'],
      )
    },
  )
}

const color = (red, green, blue, output) => ({ input: { red, green, blue }, output })
test(
  'AT-SPI2 learns three Gcolor3 range assignments and exports the independently repeated color',
  { skip: !enabled || !formsImage, timeout: 240000 },
  async (t) => {
    const lesson = {
      name: 'color',
      repeat: true,
      training: [color('13', '82', '174', '#0d52ae'), color('207', '44', '106', '#cf2c6a')].map(
        ({ input, output }) => ({
          input,
          steps: [
            { tool: 'Red:', value: input.red },
            { tool: 'Green:', value: input.green },
            { tool: 'Blue:', value: input.blue },
          ],
          output,
        }),
      ),
      heldOut: [color('23', '197', '84', '#17c554')],
    }
    const task = await exercise(
      t,
      '/usr/bin/gcolor3',
      formsImage,
      lesson,
      [color('16', '144', '230', '#1090e6'), color('221', '112', '68', '#dd7044')],
      [
        { red: '-1', green: '41', blue: '2' },
        { red: '80', green: '42', blue: '256' },
      ],
    )
    assert.deepEqual(task.verification, { repeat: true })
    assert.deepEqual(
      task.plan.steps.map((s) => s.input),
      ['red', 'green', 'blue'],
    )
  },
)
