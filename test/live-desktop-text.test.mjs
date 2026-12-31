import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { learnDesktopText } from '../dist/live/desktop-text.js'
import { readBack } from '../dist/live/cli.js'
import { control, getDesktopSource } from '../dist/live/desktop-host.js'
import { inspect, locate } from '../dist/live/desktop.js'
import { hash } from '../dist/live/local.js'

const field = {
  role: 'TEXT',
  path: [0],
  identifier: '',
  label: 'Draft',
  kind: 'multiline',
  value: '',
  disabled: false,
}
const menu = {
  role: 'MENU_ITEM',
  path: [1, 2],
  identifier: '',
  label: 'Something',
  kind: 'menu',
  groups: ['Edit'],
  disabled: false,
}

// Deliberately opaque menu names. Only observed effects distinguish operations.
function fixture() {
  const start = {
    title: 'Draft',
    lines: [],
    controls: [field, menu, { ...menu, path: [1, 3], label: 'Another' }],
  }
  const candidates = inspect(start)
  let view = start
  const bridge = {
    start,
    actions: candidates.map((t) => t.name),
    dispatches: 0,
    locate: (v, i) => locate(v, candidates[i].control),
    next: async () => (view = start),
    read: async () => structuredClone(view),
    close: async () => {
      bridge.closed = true
    },
    convert: (s) => s.toUpperCase(),
    select: (s) => s,
    perform: async (before, target, value) => {
      bridge.dispatches++
      const current = before.controls[0].value
      const text = value ?? (target.label === menu.label ? current : bridge.convert(current))
      const selection = target.label === menu.label ? { selected: bridge.select(text) } : {}
      view = {
        ...start,
        controls: [{ ...field, value: text, ...selection }, ...start.controls.slice(1)],
      }
      return { after: view, applied: true }
    },
  }
  return bridge
}

test('a selection is dynamic evidence and must be part of the observed document', () => {
  const selected = { ...field, value: 'Blue lake', selected: 'lake' }
  assert.equal(control.safeParse(selected).success, true)
  assert.equal(
    locate({ controls: [selected] }, inspect({ controls: [field] })[0].control),
    selected,
  )
  for (const c of [
    { ...selected, selected: 'red' },
    { ...menu, selected: 'text' },
    { ...selected, kind: 'text' },
  ])
    assert.equal(control.safeParse(c).success, false)
})

test('learning a document operation requires approved steps, a blank editor and matching selection', async () => {
  for (const opts of [
    {},
    {
      confirmEdit: true,
      approveVisible: '1'.repeat(64),
      allowTool: ['desktop_set_draft', 'desktop_menu_edit_something'],
      confirmTrials: true,
    },
  ])
    await assert.rejects(
      getDesktopSource('/usr/bin/unknown', { learnText: true, ...opts }),
      /DESKTOP_TEXT_SCOPE/,
    )
  const occupied = fixture()
  occupied.start.controls[0] = { ...field, value: 'unrelated draft' }
  await assert.rejects(learnDesktopText(occupied), /DESKTOP_TEXT_SCOPE/)
  assert.equal(occupied.dispatches, 0)
  const partial = fixture()
  partial.select = (s) => s.slice(0, 2)
  await assert.rejects(learnDesktopText(partial), /DESKTOP_TEXT_SELECTION/)
  assert.equal(partial.dispatches, 2)
  const unstable = fixture()
  unstable.convert = (s) => (unstable.dispatches <= 3 ? s.toUpperCase() : s.toLowerCase())
  await assert.rejects(learnDesktopText(unstable), /DESKTOP_TEXT_UNVERIFIED/)
})

test('only the learned operation is public and a changed output invalidates the session and its resource', async () => {
  const bridge = fixture()
  const app = await learnDesktopText(bridge)
  assert.deepEqual(
    app.tools.map((t) => t.name),
    ['desktop_read', 'desktop_uppercase'],
  )
  const [a, b] = app.identity.trials
  assert.notEqual(a.sample, b.sample)
  assert.equal(bridge.dispatches, 6)
  const fresh = fixture()
  const live = await learnDesktopText(fresh, app.identity)
  assert.equal(fresh.dispatches, 0)
  const edit = live.tools[1].run
  const file = live.exports[0].read
  for (const args of [
    { value: '' },
    { value: '\udcff' },
    { value: 'A', path: [] },
    { value: 'X'.repeat(513) },
  ])
    await assert.rejects(edit(args), /DESKTOP_INPUT/)
  assert.equal(fresh.dispatches, 0)
  const actual = await edit({ value: '北门 aB 45' })
  assert.equal(file().toString(), '北门 AB 45')
  assert.equal(actual.states.length, 4)
  fresh.convert = () => 'unexpected'
  await assert.rejects(edit({ value: 'fresh' }), /DESKTOP_TEXT_RESULT/)
  assert.ok(fresh.closed)
  assert.throws(file, /DESKTOP_TEXT_MISSING/)
  await assert.rejects(live.tools[0].run({}), /DESKTOP_SESSION/)
  const bad = structuredClone(app.identity)
  bad.trials[0].states[1] = bad.trials[0].states[0]
  await assert.rejects(learnDesktopText(fixture(), bad), /DESKTOP_TEXT_PROOF/)
})

test('a text deliverable must agree with the independent control, digest and MCP resource', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const text = 'MAY\n蓝色',
    uri = 'live://session/export/txt'
  const snapshot = {
    title: 'Output',
    text,
    controls: [{ ...field, value: text }],
    document: { uri, sha256: hash(text), bytes: Buffer.byteLength(text) },
  }
  const check = (view, content = text) =>
    readBack(dir, {
      kind: 'desktop',
      textResult: true,
      client: {
        callTool: async () => ({ structuredContent: view, content: [] }),
        readResource: async () => ({
          contents: [
            { uri, mimeType: 'text/plain', blob: Buffer.from(content).toString('base64') },
          ],
        }),
      },
    })
  await assert.rejects(check({ ...snapshot, document: undefined }), /LIVE_READBACK/)
  await assert.rejects(check({ ...snapshot, controls: [field] }), /LIVE_READBACK/)
  await assert.rejects(
    check({ ...snapshot, document: { ...snapshot.document, bytes: text.length } }),
    /LIVE_READBACK/,
  )
  await assert.rejects(check(snapshot, 'wrong'), /LIVE_READBACK/)
  assert.deepEqual(await readdir(dir), [])
  await check(snapshot)
  assert.equal(await readFile(join(dir, 'desktop.txt'), 'utf8'), text)
})
