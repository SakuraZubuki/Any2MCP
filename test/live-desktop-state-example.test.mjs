import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readStateExample } from '../dist/live/desktop-state-example.js'
import { stateExamples } from '../dist/live/desktop-state-plan.js'
import { traceSha256 } from '../dist/live/desktop-example.js'
import { documentView, stateView } from '../dist/live/desktop-state.js'

const stamp = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const failure = { message: 'DESKTOP_EXAMPLE' }
const select = { kind: 'choice', label: 'Color', tool: 'desktop_select_color', value: '深蓝' }
const range = { kind: 'range', label: 'Size', tool: 'desktop_set_size', value: '12' }
const check = { kind: 'check', label: 'Grid', tool: 'desktop_set_grid', value: true }
const document = { kind: 'multiline', label: 'Draft', tool: 'desktop_set_draft', value: '' }
const alias = (side, view) => ({
  ...view,
  controls: view.controls.map((c) => ({ ...c, tool: side + '_' + c.tool })),
})

// Assemble ordinary two-window records independently of changeState.
function sample({
  fields = [select, range],
  changes = [
    [0, '浅绿'],
    [1, 14],
  ],
  empty = false,
  transfer,
} = {}) {
  const state = (controls) => ({
    title: 'Panel',
    text: empty ? '' : controls.map((c) => c.value).join('\n'),
    controls,
  })
  const first = state(fields)
  const blank = { title: 'Draft', text: '', controls: [document] }
  const initial = {
    first_desktop_read: alias('first', first),
    second_desktop_read: alias('second', blank),
  }
  let final = first
  const steps = changes.map(([index, value]) => {
    const c = final.controls[index]
    const rendered =
      typeof value === 'number' ? String(value) + (c.value.match(/\.0+$/)?.[0] ?? '') : value
    final = state(final.controls.with(index, { ...c, value: rendered }))
    return {
      tool: 'first_' + c.tool,
      input: { value },
      output: { ...alias('first', final), applied: true },
    }
  })
  const value = transfer ?? (empty ? String(final.controls[changes[0][0]].value) : final.text)
  const other = { ...blank, title: '*Draft', controls: [{ ...document, value }] }
  steps.push({
    tool: 'second_' + document.tool,
    input: { value },
    output: { ...alias('second', other), applied: true },
  })
  return {
    version: 1,
    pin: stamp('panel'),
    withPin: stamp('writer'),
    model: 'local',
    goal: 'private goal',
    answer: 'free text',
    initial,
    steps,
    final,
    other,
  }
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-state-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const write = (name, value) => writeFile(join(dir, name + '.json'), JSON.stringify(value))
  const read = () => readStateExample(dir)
  const parse = async (record) => {
    await write('session', record)
    await write('desktop', record.final)
    await write('other-desktop', record.other)
    return read()
  }
  return { dir, read, write, parse }
}

test('state examples bind the ordered writes, complete views and independent final observations', async (t) => {
  const { parse } = await fixture(t)
  const s = sample()
  const a = await parse(s)
  const start = { title: 'Panel', text: '深蓝\n12', controls: [select, range] }
  const middle = { ...start, text: '浅绿\n12', controls: [{ ...select, value: '浅绿' }, range] }
  const blank = { title: 'Draft', text: '', controls: [document] }
  assert.match(a.digest, /^[a-f0-9]{64}$/)
  assert.deepEqual(a, {
    pin: s.pin,
    withPin: s.withPin,
    start,
    blank,
    final: s.final,
    writes: [select.tool, range.tool],
    second: document.tool,
    handoff: '浅绿\n14',
    output: '浅绿\n14',
    digest: a.digest,
    traceSha256: traceSha256(
      { states: [start, middle, s.final, s.final].map((v) => stamp(stateView.parse(v))) },
      { states: [blank, s.other].map((v) => stamp(documentView.parse(v))) },
    ),
  })
  assert.deepEqual(
    await parse({ ...s, model: 'other', goal: 'unrelated', answer: 'different claim' }),
    a,
  )
  const reordered = JSON.parse(
    JSON.stringify(s, (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).reverse())
        : v,
    ),
  )
  assert.deepEqual(await parse(reordered), a)
  const reversed = await parse(
    sample({
      changes: [
        [1, 14],
        [0, '浅绿'],
      ],
    }),
  )
  assert.deepEqual(reversed.final, a.final)
  assert.notEqual(reversed.traceSha256, a.traceSha256)
  assert.notEqual(reversed.digest, a.digest)
  const one = await parse(sample({ changes: [[1, 9]] }))
  assert.deepEqual(one.writes, [range.tool])
  assert.equal(one.handoff, '深蓝\n9')
  const fields = Array.from({ length: 8 }, (_, i) => ({
    ...range,
    label: 'Size ' + i,
    tool: range.tool + i,
  }))
  const changes = fields.map((_, i) => [i, i])
  assert.equal((await parse(sample({ fields, changes }))).writes.length, 8)
})

test('state inference uses the complete demonstrated order and preserves skipped values in either example position', async (t) => {
  const a = await fixture(t)
  const b = await fixture(t)
  const { pin, withPin } = await a.parse(sample())
  await b.parse(sample({ changes: [[1, 9]] }))
  const forward = await stateExamples({ pin, withPin, demo: a.dir, check: b.dir })
  const reverse = await stateExamples({ pin, withPin, demo: b.dir, check: a.dir })
  assert.deepEqual(forward.state.fields, [
    { tool: select.tool, parameter: 'color' },
    { tool: range.tool, parameter: 'size' },
  ])
  assert.deepEqual(forward.demo.input, { color: '浅绿', size: 14 })
  assert.deepEqual(forward.held.input, { color: '深蓝', size: 9 })
  assert.deepEqual(reverse, { state: forward.state, demo: forward.held, held: forward.demo })
})

test('state inference rejects reversed or pieced-together writes and different initial windows', async (t) => {
  const a = await fixture(t)
  const b = await fixture(t)
  const full = sample()
  const preserve = sample({ changes: [[1, 9]] })
  const reversed = sample({
    changes: [
      [1, 9],
      [0, '薄荷'],
    ],
  })
  const otherBlank = sample({ changes: [[1, 9]] })
  otherBlank.initial.second_desktop_read.title = 'Different draft'
  for (const [first, second] of [
    [full, reversed],
    [sample({ changes: [[0, '薄荷']] }), preserve],
    [full, sample({ fields: [{ ...select, value: '浅蓝' }, range], changes: [[1, 9]] })],
    [full, otherBlank],
  ]) {
    // Each recording is valid by itself. Only the pair must fail.
    const { pin, withPin } = await a.parse(first)
    await b.parse(second)
    await assert.rejects(stateExamples({ pin, withPin, demo: a.dir, check: b.dir }), {
      message: 'DESKTOP_COMPOSE_EXAMPLES',
    })
  }
})

test('without projected text only one written field may be copied in its exact native rendering', async (t) => {
  const { parse } = await fixture(t)
  const record = (changes, transfer) =>
    sample({
      fields: [
        { ...range, value: '12.00' },
        check,
        { ...check, label: 'Marks', tool: 'desktop_set_marks', value: false },
      ],
      empty: true,
      changes,
      transfer,
    })
  assert.equal((await parse(record([[0, -5]]))).handoff, '-5.00')
  // An unwritten field with the same value is outside the approved source.
  assert.equal((await parse(record([[1, false]]))).handoff, 'false')
  for (const s of [
    record([[0, -5]], '-5'),
    record([[1, false]], 'true'),
    record(
      [
        [0, -5],
        [1, false],
      ],
      'false',
    ),
    record([[0, 12]]),
    record([[1, 'false']]),
    record([[0, -5]], '-5.00\ntrue\nfalse'),
    sample({ transfer: '浅绿' }),
    sample({ transfer: '浅绿\n12' }),
    sample({ transfer: '浅绿\n14\n' }),
    sample({ changes: [[1, '14']] }),
    sample({ changes: [[0, '深蓝']] }),
    sample({
      changes: [
        [0, '浅绿'],
        [0, '蓝'],
      ],
    }),
  ])
    await assert.rejects(parse(s), failure)
})

test('state examples fail closed on extra calls or fields, wrong aliases and invalid transitions', async (t) => {
  const { parse } = await fixture(t)
  for (const change of [
    (s) => (s.pin = s.withPin),
    (s) => (s.binding = {}),
    (s) => (s.initial.first_desktop_read.controls[0].tool = select.tool),
    (s) => (s.initial.second_desktop_read.controls[0].value = 'not empty'),
    (s) => s.initial.second_desktop_read.controls.push(document),
    (s) => (s.initial.second_desktop_read.controls[0].kind = 'text'),
    (s) => s.steps.splice(0, 2),
    (s) => s.steps.reverse(),
    (s) => (s.steps[0].tool = 'first_desktop_read'),
    (s) => (s.steps[0].tool = 'second_' + select.tool),
    (s) => (s.steps[0].input.extra = true),
    (s) => (s.steps[0].input.value = '蓝'),
    (s) => (s.steps[0].output.applied = false),
    (s) => (s.steps[0].output.title = 'changed'),
    (s) => (s.steps[0].output.controls[1].tool = 'second_' + range.tool),
    (s) => (s.steps[0].output.controls[1].selected = 'something'),
    (s) => {
      s.steps[0].output.text = '浅绿\n11'
      s.steps[0].output.controls[1].value = '11'
    },
    (s) => (s.steps[1].output.text = 'invented'),
    (s) => (s.steps[2].tool = 'second_desktop_set_note'),
    (s) => (s.steps[2].input.value = '14'),
    (s) => delete s.steps[2].output.applied,
    (s) => (s.steps[2].output.extra = true),
    (s) => (s.steps[2].output.title = 'unexpected'),
    (s) => s.steps.push(s.steps[2]),
    (s) => (s.final.controls[0].tool = 'first_' + select.tool),
    (s) => (s.final.title = 'different'),
    (s) => (s.other.controls[0].value = 'partial'),
    (s) => (s.other.controls[0].label = s.steps[2].output.controls[0].label = 'Another document'),
  ]) {
    const s = sample()
    change(s)
    await assert.rejects(parse(s), failure, String(change))
  }
})

test('both JSON readbacks must independently match and be local regular files', async (t) => {
  const { dir, parse, read, write } = await fixture(t)
  const s = sample()
  for (const [name, source] of [
    ['desktop', s.final],
    ['other-desktop', s.other],
  ]) {
    await parse(s)
    await write(name, { ...source, title: 'mismatch' })
    await assert.rejects(read(), failure)
    const file = join(dir, name + '.json')
    await rm(file)
    await assert.rejects(read(), failure)
    await write('copy', source)
    await symlink(join(dir, 'copy.json'), file)
    await assert.rejects(read(), failure)
    await rm(file)
  }
})
