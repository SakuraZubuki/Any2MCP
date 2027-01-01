import assert from 'node:assert/strict'
import test from 'node:test'
import { infer, render } from '../dist/app-kit/infer.js'

const fields = { title: 'text', project: 'id', owner: 'id' }
function row(title, project, owner) {
  return {
    args: { title, project, owner },
    argv: ['append', '--person=' + owner, 'project:' + project, '--', title],
    added: { recordId: owner, heading: title, team: project, assignee: owner, metadata: [title] },
  }
}
const samples = () => [
  row('整理笔记', 'atlas', 'mei'),
  row('Make a plan', 'orchid', 'ann'),
  row('Check draft', 'canyon', 'bob'),
]
const fit = (rows) => infer(fields, rows, 'recordId')

test('App Kit learns whole argv slots and top-level columns, preserving Unicode and token boundaries', () => {
  const rows = samples()
  const original = structuredClone(rows)
  const mapping = fit(rows)
  assert.deepEqual(mapping, {
    argv: [
      'append',
      { field: 'owner', prefix: '--person=' },
      { field: 'project', prefix: 'project:' },
      '--',
      { field: 'title', prefix: '' },
    ],
    columns: { title: 'heading', project: 'team', owner: 'assignee' },
  })
  assert.deepEqual(rows, original)
  const next = { owner: 'bo', title: '第 3 次排练', project: 'studio' }
  assert.deepEqual(render(mapping, next), [
    'append',
    '--person=bo',
    'project:studio',
    '--',
    '第 3 次排练',
  ])
  assert.throws(() => render(mapping, { ...next, extra: 'more' }), /APP_KIT_INPUT/)
  assert.throws(() => render(mapping, { title: 'missing' }), /APP_KIT_INPUT/)
  const many = Array.from({ length: 12 }, (_, i) => row('Note ' + i, 'team' + (i % 2), 'user' + i))
  assert.deepEqual(fit(many), mapping)
  for (const rows of [many.slice(0, 2), [...many, ...samples().slice(0, 1)]])
    assert.throws(() => fit(rows), /APP_KIT_EXAMPLES/)
})

test('only a unique complete binding may explain every changing token', () => {
  for (const change of [
    (s) => s.argv.push(s.args.owner),
    (s) => s.argv.push('extra-' + s.args.title),
    (s) => (s.argv[1] = '--person=' + s.args.owner + ':end'),
    (s) => (s.argv[1] = '~' + s.args.owner),
    (s) => (s.argv[2] = 'x:y:' + s.args.project),
    (s) => (s.argv[2] = 'fixed'),
    (s) => (s.argv[2] = '--person=' + s.args.owner),
    (s) => (s.argv[4] = s.args.title.slice(1)),
  ]) {
    const rows = samples()
    rows.forEach(change)
    assert.throws(() => fit(rows), /APP_KIT_(ARGV|NO_UNIQUE_BINDING)/)
  }
  const uneven = samples()
  uneven[1].argv.push('extra')
  assert.throws(() => fit(uneven), /APP_KIT_ARGV/)
  const repeated = samples()
  repeated[2] = { ...repeated[0], args: { owner: 'mei', project: 'atlas', title: '整理笔记' } }
  assert.throws(() => fit(repeated), /APP_KIT_REPEATED_DEMO/)
})

test('the final sample cannot decide between correlated fields, prefixes or duplicate columns', () => {
  const last = samples().at(-1)
  for (const title of [(name) => name, (name) => '--person=' + name, () => 'unchanged']) {
    const rows = [row(title('mei'), 'a', 'mei'), row(title('ann'), 'b', 'ann'), last]
    assert.throws(() => fit(rows), /APP_KIT_(ARGV|NO_UNIQUE_BINDING)/)
  }
  const duplicate = samples()
  for (const s of duplicate.slice(0, -1)) s.added.alsoTitle = s.args.title
  assert.throws(() => fit(duplicate), /APP_KIT_COLUMN/)
})

test('record IDs, inherited properties, unsafe keys and nested values cannot witness an argument', () => {
  for (const change of [
    (s) => delete s.added.assignee,
    (s) => (s.added.assignee = [s.args.owner]),
    (s) => (s.added.assignee = { value: s.args.owner }),
    (s) =>
      (s.added = Object.assign(Object.create({ assignee: s.args.owner }), {
        heading: s.args.title,
        team: s.args.project,
      })),
    ...['constructor', 'prototype', '__proto__', 'profile.name'].map((key) => (s) => {
      delete s.added.assignee
      s.added = { ...s.added, [key]: s.args.owner }
    }),
  ]) {
    const rows = samples()
    rows.forEach(change)
    assert.throws(() => fit(rows), /APP_KIT_COLUMN/)
  }
})

test('the holdout checks the exact argument vector and observed record independently', () => {
  for (const change of [
    (s) => (s.argv[0] = 'other'),
    (s) => s.argv.pop(),
    (s) => (s.argv[1] = '--user=' + s.args.owner),
    (s) => (s.args.owner = 'changed'),
    (s) => (s.added.heading = 'different'),
    (s) => delete s.added.team,
    (s) => (s.args.extra = 'more'),
  ]) {
    const rows = samples()
    change(rows.at(-1))
    assert.throws(() => fit(rows), /APP_KIT_HOLDOUT/)
  }
})
