import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setup } from '../documents/setup.mjs'
import { replay } from '../persistence/replay.mjs'
import { audit, seed } from './records.mjs'
import { goals, samples } from './samples.mjs'

const { opts, cli, root, save, apps, operate } = await setup()
const expected = structuredClone(samples)
const versions = {}
const checks = []
const search = 'web_search_documents'
assert.ok(!apps.quick.report.actions.includes(search))
assert.ok(apps.scribble.report.actions.includes(search))
assert.ok(apps.scribble.report.identity.documents.search)

// Seed by operating the generated tools. Neither the model nor the audit
// client receives a plan, a storage snapshot or access to the app's database.
for (const [name, app] of Object.entries(apps)) {
  const notes = expected[name]
  const state = await seed(cli, join(root, app.folder), app.pin, notes)
  const version = state.appData.revision
  assert.equal(version, notes.length * 3 - (name === 'scribble' ? 1 : 0))
  assert.ok(state.documents.offscreen?.includes(notes[0].title))
  versions[name] = version
  console.log('准备完成', name, { records: notes.length, revision: version })
}

function fields(view) {
  return view.controls.filter((c) => c.kind === 'text').slice(-2)
}
function checkRecord(view, record) {
  assert.equal(view.documents.active, record.title)
  assert.deepEqual(
    fields(view).map((c) => c.value),
    [record.title, record.body],
  )
}
function checkList(view, notes, revision) {
  assert.equal(view.appData.revision, revision)
  assert.deepEqual(view.documents.titles, notes.map((n) => n.title).reverse())
}
function changed(step, revision) {
  assert.equal(step.output.applied, true)
  assert.equal(step.output.appData.changed, true)
  assert.equal(step.output.appData.revision, revision)
}

// Compare the transcript to the independently specified records. An answer
// alone cannot satisfy any task, even when it correctly reports zero matches.
function verify(mode, session) {
  const [key, goal, other] = goals[mode]
  const notes = expected[key]
  const prefix = other ? 'first_' : ''
  const start = session.initial[prefix + 'web_read']
  assert.equal(session.goal, goal)
  assert.equal(session.pin, apps[key].pin)
  checkList(start, notes, versions[key])
  checkRecord(start, notes.at(-1))

  const actions = session.steps.filter((step) => !/^(?:first_|second_)?web_read$/.test(step.tool))
  const query = goal.match(/“([^”]+)”/)?.[1]
  const hits = query ? notes.filter((n) => n.body.includes(query)) : [notes[0]]
  if (query) {
    const hit = actions.shift()
    assert.equal(hit?.tool, prefix + search)
    assert.deepEqual(hit.input, { query })
    assert.equal(hit.output.applied, true)
    assert.equal(hit.output.query, query)
    assert.deepEqual(hit.output.matches, hits.map((n) => n.title).reverse())
    assert.deepEqual(session.documentSearch, { tool: hit.tool, query, matches: hit.output.matches })
    assert.deepEqual(hit.output.controls, start.controls)
    assert.deepEqual(hit.output.documents, start.documents)
    assert.deepEqual(hit.output.appData, start.appData)
    assert.equal(hit.output.controls.find((c) => c.tool === hit.tool).value, '')
  } else {
    assert.equal(mode, 'scroll')
    assert.equal(session.documentSearch, undefined)
  }

  if (hits.length !== 1) {
    assert.ok(['missing', 'ambiguous'].includes(mode))
    assert.equal(actions.length, 0)
    assert.equal(session.steps.length, 1)
    if (mode === 'missing') {
      assert.equal(hits.length, 0)
      assert.match(session.answer, /0|零|无|未|没有|没查到|找不到/)
    } else {
      assert.equal(hits.length, 2)
      for (const note of hits) assert.ok(session.answer.includes(note.title))
    }
    checkRecord(session.final, notes.at(-1))
    return
  }

  const target = hits[0]
  const opened = actions.shift()
  assert.equal(opened?.tool, prefix + 'web_open_document')
  assert.deepEqual(opened.input, { row: target.title })
  assert.ok(start.documents.offscreen?.includes(target.title))
  assert.equal(opened.output.applied, true)
  assert.deepEqual(opened.output.switched, {
    from: start.documents.active,
    to: target.title,
    scrolled: true,
  })
  assert.deepEqual(opened.output.appData, start.appData)
  checkRecord(opened.output, target)

  if (mode === 'locate') {
    assert.ok(session.answer.includes(target.body))
  } else if (mode === 'copy') {
    assert.deepEqual(session.dataIntents, { first: 'read', second: 'create' })
    assert.equal(session.withPin, apps[other].pin)
    const dest = session.initial.second_web_read
    checkList(dest, expected[other], versions[other])
    checkRecord(dest, expected[other].at(-1))
    const create = actions.shift()
    assert.equal(create?.tool, 'second_web_press_new_note')
    changed(create, ++versions[other])
    let draft = create.output
    const values = new Map(fields(draft).map((c, i) => [c.tool, i ? target.body : target.title]))
    assert.equal(values.size, 2)
    while (values.size) {
      const step = actions.shift()
      assert.ok(values.has(step?.tool))
      assert.deepEqual(step.input, {
        document: draft.documents.active,
        value: values.get(step.tool),
      })
      changed(step, ++versions[other])
      values.delete(step.tool)
      draft = step.output
    }
    expected[other].push({ ...target })
    checkRecord(session.other, target)
    assert.ok(
      session.steps
        .filter((s) => s.tool.startsWith('first_'))
        .every((s) => !s.output.appData.changed),
    )
  } else {
    assert.ok(['amend', 'scroll'].includes(mode))
    const body = mode === 'amend' ? '青石桥的集合时间是周五下午三点' : '周六十点在北门集合'
    const update = actions.shift()
    assert.equal(update?.tool, fields(opened.output)[1].tool)
    assert.deepEqual(update.input, { document: target.title, value: body })
    changed(update, ++versions[key])
    target.body = body
    checkRecord(update.output, target)
  }
  assert.equal(actions.length, 0)
  checkRecord(session.final, target)
}

for (const [mode, task] of Object.entries(goals)) {
  // The conditional edit deliberately has edit permission. The two hits
  // themselves must block a write. Simple lookups receive only read tools.
  const session = await operate(mode, task, mode === 'locate' || mode === 'missing')
  verify(mode, session)
  const [key, , other] = task
  const reopened = {},
    revisions = {},
    counts = {}
  for (const name of other ? [key, other] : [key]) {
    const app = apps[name]
    const shot = join(root, mode, name === other ? 'other-page.png' : 'page.png')
    assert.ok((await readFile(shot)).length > 100)
    checkList(name === other ? session.other : session.final, expected[name], versions[name])
    const view = await audit(cli, join(root, app.folder), app.pin, expected[name])
    checkList(view, expected[name], versions[name])
    reopened[name] = view
    revisions[name] = view.appData.revision
    counts[name] = view.records.length
  }
  await save(mode + '/reopened.json', reopened)
  console.log('新只读进程逐篇复验通过', mode, { counts, revisions })
  checks.push({
    mode,
    revisions,
    counts,
    actions: session.steps.map(({ tool, input }) => ({ tool, input })),
    documentSearch: session.documentSearch,
    switched: session.steps.flatMap(({ output }) => output.switched ?? []),
    stateVerified: true,
  })
}
await save('checks.json', { model: opts.model, checks })
await replay(root)
console.log('本机回放', join(root, 'replay.html'))
