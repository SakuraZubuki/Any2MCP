import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, readdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { record } from '../dist/app-kit/workspace.js'
import { validateRecipe, argumentSchema } from '../dist/app-kit/recording.js'
import { infer, render } from '../dist/app-kit/infer.js'
import { timeOf, normalized, overlaps } from '../dist/app-kit/time.js'
import { collection } from '../dist/app-kit/collection.js'
import { lookup } from '../dist/app-kit/lookup.js'

const window = { from: '2031-12-31T23:00:00Z', until: '2032-03-02T00:00:00Z', rejectOverlap: true }
const fields = { label: 'text', at: 'utc', length: 'minutes' }
function sample(label, at, length, until) {
  // This program takes ISO instants, yet stores compact timestamps.
  const compact = (value) => value.replace(/[-:]/g, '')
  return {
    args: { label, at, length },
    argv: ['schedule', '--from=' + at, '--until=' + until, label],
    added: { summary: label, begin: compact(at), finish: compact(until) },
  }
}
const samples = [
  sample('Year change', '2031-12-31T23:30:13Z', '75', '2032-01-01T00:45:13Z'),
  sample('Planning', '2032-02-15T10:05:17Z', '120', '2032-02-15T12:05:17Z'),
  sample('跨月跟进', '2032-02-29T23:30:30Z', '45', '2032-03-01T00:15:30Z'),
]
const recipe = {
  app: 'Planner',
  revision: '1',
  executable: process.execPath,
  format: 'json',
  idField: 'id',
  read: ['list'],
  timeWindow: window,
  action: { id: 'book', description: 'Reserve an interval', fields },
  examples: samples.map(({ added, ...e }) => e),
  lookup: { name: 'find_booking', description: 'Read events', fields: ['label', 'at', 'length'] },
}
const fit = (rows) => infer(fields, rows, 'id', window)

test('time slots are learned independently for command and observation, including leap days', () => {
  const r = validateRecipe(recipe)
  const m = fit(samples)
  assert.deepEqual(m.argv[2], {
    field: 'length',
    prefix: '--until=',
    transform: { format: 'iso', after: 'at' },
  })
  assert.deepEqual(m.readAs, {
    at: { format: 'compact' },
    length: { format: 'compact', after: 'at' },
  })
  const next = sample('New', '2032-02-28T23:45:03Z', '40', '2032-02-29T00:25:03Z')
  assert.deepEqual(render(m, next.args), next.argv)
  const read = normalized(m, next.added)
  assert.equal(read.begin, next.args.at)
  assert.equal(read.finish, next.args.length)
  const changed = { ...next.added, finish: '20320229T002603Z' }
  assert.equal(normalized(m, changed).finish, '41')
  for (const finish of [
    '20320230T002503Z',
    '20320229T002502Z',
    next.added.begin,
    '20320229T002503+0100',
    '2032-02-29T00:25:03Z',
    null,
  ])
    assert.throws(() => normalized(m, { ...next.added, finish }), /TIME_READBACK/)
  const learned = { mapping: m, record: { recipe: r }, evidence: { trace: 'demo' } }
  const rows = new Map([
    ['1', next.added],
    ['2', sample('Other', '2032-03-02T00:00:00Z', '30', '2032-03-02T00:30:00Z').added],
  ])
  assert.equal(lookup(learned, rows, {}).total, 1)
  assert.deepEqual(lookup(learned, rows, { where: { length: '40' } }).items[0].fields, next.args)
  assert.equal(lookup(learned, rows, { where: { length: '45' } }).total, 0)
})

test('integer JSON epochs are typed, inferred per column and checked against the holdout', () => {
  const rows = samples.map(({ argv, args }) => ({
    argv,
    args,
    added: {
      summary: args.label,
      begin: Date.parse(args.at) / 1000,
      finish: Date.parse(args.at) + Number(args.length) * 60000,
    },
  }))
  const m = fit(rows)
  assert.deepEqual(m.readAs, {
    at: { format: 'unix-seconds' },
    length: { format: 'unix-milliseconds', after: 'at' },
  })
  for (const { args, added, argv } of rows) {
    assert.deepEqual(render(m, args), argv)
    assert.deepEqual(normalized(m, added), {
      summary: args.label,
      begin: args.at,
      finish: args.length,
    })
  }
  const { added } = rows.at(-1)
  for (const begin of [String(added.begin), null, false, added.begin + 0.1, 2 ** 53, 253402300800])
    assert.throws(() => normalized(m, { ...added, begin }), /TIME_READBACK/)
  for (const finish of [added.finish + 1, added.finish / 1000, added.begin * 1000])
    assert.throws(() => normalized(m, { ...added, finish }), /TIME_READBACK/)
  const change = (f) => rows.map((s, i) => ({ ...s, added: f(s.added, i) }))
  assert.throws(() => fit(change((a) => ({ ...a, begin: String(a.begin) }))), /COLUMN/)
  assert.throws(() => fit(change((a, i) => (i === 2 ? a : { ...a, copy: a.begin }))), /COLUMN/)
  assert.throws(
    () => fit(change((a, i) => (i === 2 ? { ...a, begin: a.begin + 60 } : a))),
    /HOLDOUT/,
  )
  assert.throws(
    () =>
      fit(rows.map((s) => ({ ...s, argv: [s.args.label, String(s.added.begin), s.args.length] }))),
    /ARGV/,
  )
  assert.equal(normalized(m, { begin: -60, finish: 0 }).begin, '1969-12-31T23:59:00Z')
})

test('time inference never uses the holdout to choose a rule and never rounds seconds', () => {
  assert.throws(() => infer(fields, samples, 'id'), /ARGV/)
  const duplicate = structuredClone(samples)
  for (const s of duplicate.slice(0, -1)) s.added.alsoEnd = s.added.finish
  assert.throws(() => fit(duplicate), /COLUMN/)
  const changed = structuredClone(samples)
  changed[2].argv[2] = '--until=2032-03-01T00:16:30Z'
  assert.throws(() => fit(changed), /HOLDOUT/)
  changed[2].argv = samples[2].argv
  changed[2].added.finish = '20320301T001630Z'
  assert.throws(() => fit(changed), /HOLDOUT/)
  const r = validateRecipe(recipe)
  const m = fit(samples)
  m.readAs.at.format = 'utc-minute'
  assert.throws(() => timeOf(r, samples[0].args, m), /TIME_PRECISION/)
  assert.equal(argumentSchema(r, m).safeParse(samples[0].args).success, false)
  assert.equal(
    argumentSchema(r, m).safeParse({ ...samples[0].args, at: '2032-01-01T10:00:00Z' }).success,
    true,
  )
})

test('calendar windows reject invalid and overlapping trials and allow adjacent events', () => {
  const r = validateRecipe(recipe)
  const at = (at, length = '60') => timeOf(r, { label: 'sample', at, length })
  assert.deepEqual(at(window.from), { startAt: window.from, endAt: '2032-01-01T00:00:00Z' })
  const end = at('2032-03-01T23:00:00Z')
  assert.equal(end.endAt, window.until)
  assert.equal(overlaps(end, at('2032-03-01T22:00:00Z')), false)
  assert.equal(overlaps(end, at('2032-03-01T22:00:01Z')), true)
  assert.equal(overlaps(end, end), true)
  assert.throws(() => at('2032-03-01T23:00:01Z'), /TIME_WINDOW/)
  assert.throws(() => at('2031-12-31T22:59:59Z'), /TIME_WINDOW/)
  assert.throws(() => at(window.until), /TIME_WINDOW/)
  assert.throws(
    () => validateRecipe({ ...r, timeWindow: { ...window, from: window.until } }),
    /TIME_WINDOW/,
  )
  assert.throws(() =>
    validateRecipe({ ...r, timeWindow: { ...window, from: '2031-02-29T00:00:00Z' } }),
  )
  const bad = structuredClone(r)
  bad.examples[2].args.at = '2032-02-15T10:55:03Z'
  assert.throws(() => validateRecipe(bad), /TIME_CONFLICT/)
  const wrong = structuredClone(r)
  wrong.action.fields.at = 'text'
  assert.throws(() => validateRecipe(wrong))
})
test('a paged list must include empty days and unique stable IDs, never truncated rows', () => {
  const r = validateRecipe({ ...recipe, format: 'json-pages', pages: 3 })
  const read = (raw) => collection(r, Buffer.from(raw))
  const a = '[{"id":"x","title":"one"}]'
  const b = '[{"id":"y","title":"two"}]'
  assert.deepEqual([...read([a, '[]', b, ''].join('\r\n')).keys()], ['x', 'y'])
  assert.equal(read('[]\n[]\n[]').size, 0)
  for (const pages of [
    [a, b],
    [a, '', '[]'],
    [a, '[]', a],
    [a, '{}', b],
    [a, '[{"id":"z","id":"x"}]', b],
    [a, b, '[]', '[]'],
  ])
    assert.throws(() => read(pages.join('\n')))
  assert.throws(() => validateRecipe({ ...r, pages: undefined }), /FORMAT/)
  assert.throws(() => validateRecipe({ ...recipe, pages: 3 }), /FORMAT/)
})

test('only an owner-selected fixed configuration can be pinned and changes invalidate approval', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-schedule-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pinFile = join(root, 'public.conf')
  const path = join(root, 'recipe.json')
  const dest = join(root, 'out')
  const draft = structuredClone(recipe)
  // The host Node binary may exceed the executable size limit. This test
  // only previews a small fixture and must never launch it.
  draft.executable = join(root, 'calendar-fixture')
  await writeFile(draft.executable, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  draft.read.push(pinFile)
  await writeFile(pinFile, 'calendar=trial', { mode: 0o600 })
  await writeFile(path, JSON.stringify(draft))
  await assert.rejects(record(path, dest, { pinFile }), /APP_KIT_CONFIG_FILE/)
  for (const e of draft.examples) e.argv.push(pinFile)
  await writeFile(path, JSON.stringify(draft))
  const preview = await record(path, dest, { pinFile })
  assert.equal(preview.executed, false)
  assert.equal(preview.binary.config.path, pinFile)
  assert.ok(!JSON.stringify(preview).includes('calendar=trial'))
  const approve = { approve: preview.approval, confirmTrials: true, confirmLookup: true }
  await assert.rejects(record(path, dest, approve), /APP_KIT_APPROVAL/)
  await writeFile(pinFile, 'calendar=second')
  await assert.rejects(record(path, dest, { ...approve, pinFile }), /APP_KIT_APPROVAL/)
  assert.ok(!(await readdir(root)).includes('out'))
})
