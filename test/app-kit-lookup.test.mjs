import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { digest } from '../dist/app-kit/contract.js'
import { lookup, lookupInput, projectRecord, revision } from '../dist/app-kit/lookup.js'

const recipe = {
  format: 'json',
  action: {
    fields: { owner: 'id', title: 'text', region: 'id' },
    allowed: { owner: ['ivy', 'max'], region: ['west', 'east'] },
  },
  lookup: { name: 'find_cards', description: 'Find cards', fields: ['owner', 'title'] },
}
const learned = {
  record: { recipe },
  mapping: { columns: { owner: 'assignee', title: 'heading', region: 'district' } },
  evidence: { trace: digest('training') },
}
const card = {
  assignee: 'ivy',
  heading: 'Review draft',
  district: 'west',
  metadata: { version: 2, notes: ['private', 'details'] },
}

test('the lookup schema exposes only reviewed logical names and exact typed filters', () => {
  const schema = lookupInput(recipe)
  const json = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' })
  assert.deepEqual(Object.keys(json.properties.where.properties), ['owner', 'title'])
  assert.equal(json.additionalProperties, false)
  assert.equal(json.properties.where.additionalProperties, false)
  assert.throws(() => lookupInput({ ...recipe, lookup: undefined }), /APP_KIT_LOOKUP/)
  for (const name of ['__proto__', 'prototype', 'constructor', 'region', 'assignee', 'alias']) {
    assert.equal(schema.safeParse({ [name]: 'ivy' }).success, false)
    assert.equal(schema.safeParse({ where: { [name]: 'ivy' } }).success, false)
  }
  for (const raw of [
    { where: { owner: 'other' } },
    { where: { title: 'Review*' } },
    { where: { title: ['Review draft'] } },
    { offset: -1 },
    { offset: 0.5 },
    { limit: 0 },
    { limit: 51 },
    { limit: '1' },
  ])
    assert.throws(() => lookup(learned, new Map(), raw), z.ZodError)
})

test('lookup omits invalid and unauthorized rows before matching, counting and paging', () => {
  const rows = new Map([
    ['a', { ...card, district: 'restricted' }],
    ['b', { ...card, assignee: 'other' }],
    ['c', { ...card, heading: '\nUnsafe' }],
    ['d', { ...card, heading: 'review draft' }],
    ['e', { ...card, assignee: 'max' }],
    ['g', card],
    ['f', card],
  ])
  const original = structuredClone(rows)
  assert.equal(lookup(learned, rows, {}).total, 4)
  const where = { title: 'Review draft', owner: 'ivy' }
  const page = lookup(learned, rows, { where, offset: 1, limit: 1 })
  assert.deepEqual(page, {
    items: [{ recordId: 'g', fields: where, revision: revision(learned, 'g', card) }],
    total: 2,
  })
  assert.deepEqual(lookup(learned, rows, { where, offset: 2 }), { items: [], total: 2 })
  assert.deepEqual(rows, original)
})

test('a single record must satisfy the same visibility checks as a page', () => {
  const rows = new Map([['a', card]])
  assert.deepEqual(projectRecord(learned, 'a', card), lookup(learned, rows, {}).items[0])
  for (const change of [{ heading: 'Bad!' }, { assignee: 'other' }, { district: 'other' }])
    assert.equal(projectRecord(learned, 'a', { ...card, ...change }), undefined)
  assert.throws(() => projectRecord(learned, 'a', {}), /APP_KIT_COLUMN/)
  assert.throws(() => projectRecord(learned, 'bad id', card), /APP_KIT_IDENTITY/)
  const missing = { ...learned, mapping: { columns: { ...learned.mapping.columns } } }
  delete missing.mapping.columns.title
  assert.throws(
    () => projectRecord(missing, 'a', { ...card, undefined: 'private' }),
    /APP_KIT_COLUMN/,
  )
})

test('line results keep their order even when the record hashes sort differently', () => {
  const lines = {
    ...learned,
    record: {
      recipe: {
        format: 'lines',
        action: { fields: { title: 'text' } },
        lookup: { ...recipe.lookup, fields: ['title'] },
      },
    },
    mapping: { columns: { title: 'value' } },
  }
  const rows = new Map([
    ['z', { value: 'First' }],
    ['a', { value: 'Second' }],
  ])
  assert.deepEqual(lookup(lines, rows, { limit: 1 }).items[0].fields, { title: 'First' })
})

test('page size defaults to 50 and drift outside the requested page fails the whole query', () => {
  const rows = new Map(Array.from({ length: 53 }, (_, i) => ['card' + i, card]))
  const first = lookup(learned, rows, {})
  assert.equal(first.items.length, 50)
  assert.equal(first.total, 53)
  const last = lookup(learned, rows, { offset: 50, limit: 50 })
  assert.equal(last.items.length, 3)
  assert.equal(new Set([...first.items, ...last.items].map((item) => item.recordId)).size, 53)
  for (const row of [
    {},
    Object.create(card),
    { ...card, heading: 42 },
    { ...card, district: null },
  ]) {
    rows.set('z', row)
    assert.throws(() => lookup(learned, rows, { limit: 1 }), /APP_KIT_COLUMN/)
  }
})

test('a revision binds the full row, record identity and recording trace across key reorderings', () => {
  const before = revision(learned, 'a', card)
  assert.match(before, /^[a-f0-9]{64}$/)
  const metadata = { notes: ['private', 'details'], version: 2 }
  const same = { metadata, district: 'west', heading: card.heading, assignee: 'ivy' }
  assert.equal(revision(learned, 'a', same), before)
  metadata.notes.reverse()
  assert.notEqual(revision(learned, 'a', same), before)
  assert.notEqual(revision(learned, 'b', card), before)
  const other = { ...learned, evidence: { trace: digest('different trials') } }
  assert.notEqual(revision(other, 'a', card), before)
})
