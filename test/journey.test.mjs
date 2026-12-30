import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { ExecutionFailure, launch } from '../dist/browser.js'
import { discoverJourney, journeyContract, runJourney } from '../dist/journey/index.js'
import { loadTools } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'
import { receipt } from '../dist/journal.js'
import { runtimeFor } from '../dist/server.js'
import { workshop } from '../examples/journey/app.mjs'

const file = 'examples/journey/examples.json'
const examples = JSON.parse(await readFile(file, 'utf8'))
const values = { title: '木版 & paper + ink', room: 'West "side"' }
const rejects = (promise, code = 'PRECONDITION_FAILED') =>
  assert.rejects(promise, (e) => {
    assert.ok(e instanceof ExecutionFailure)
    assert.ok(e.message.startsWith(code))
    assert.doesNotMatch(e.message, /Studio|Paper|木版|127\.0\.0\.1|private_/)
    return true
  })
const unchanged = (_phase, html) => html
const swap = (phase, from, to) => (stage, html) => (stage === phase ? html.replace(from, to) : html)

test(
  'all teaching previews must agree before the first real POST',
  { timeout: 60000 },
  async (t) => {
    const app = await workshop()
    t.after(app.close)
    const { state, url } = app
    for (const invalid of [
      [examples[0]],
      [...examples, ...examples, ...examples, ...examples],
      [examples[0], examples[0]],
      [...examples, { room: examples[0].room, title: examples[0].title }],
      [
        { title: 'same', room: 'same' },
        { title: 'also', room: 'also' },
      ],
      [examples[0], { title: 'short', room: 'x'.repeat(81) }],
    ])
      await rejects(discoverJourney(url, { examples: invalid }))
    for (const target of [
      url + '?query=1',
      url + '#new',
      url.replace('127.0.0.1', 'localhost'),
      url.replace('//', '//user@'),
    ])
      await rejects(discoverJourney(target, { examples }))

    const teach = () => discoverJourney(url, { examples })
    for (const fault of [
      swap('start', 'name="room"', 'name="room" type="password"'),
      swap('start', 'Room</label>', 'Secret token</label>'),
      swap('start', 'name="room"', 'name="room" autocomplete="one-time-code"'),
      swap('review', 'value="Studio B"', 'value="Changed"'),
      swap('review', 'value="Studio B"', 'value="Studio B" hidden'),
      swap('review', '<button', '<input type="hidden" name="extra" value="x"><button'),
      swap('review', 'method="post"', 'method="get"'),
      swap('review', '<button', '<button formmethod="post"'),
    ]) {
      state.transform = fault
      await rejects(teach())
    }
    assert.equal(state.posts, 0)
    state.transform = swap('receipt', 'Workshop A', 'private_wrong')
    await rejects(teach(), 'OUTCOME_UNKNOWN')
    assert.equal(state.posts, 1)
  },
)

test(
  'real browser rejects page changes, foreign destinations and ambiguous receipts',
  { timeout: 90000 },
  async (t) => {
    const app = await workshop()
    t.after(app.close)
    const { state, url } = app
    let foreignRequests = 0
    const foreign = httpServer((_req, res) => {
      foreignRequests++
      res.end('unexpected')
    })
    foreign.listen(0, '127.0.0.1')
    await once(foreign, 'listening')
    t.after(() => {
      foreign.close()
      foreign.closeAllConnections()
    })
    const sink = 'http://127.0.0.1:' + foreign.address().port + '/sink'
    state.transform = swap('review', 'action="/book"', 'action="' + sink + '"')
    await rejects(discoverJourney(url, { examples }))
    state.transform = unchanged
    const beforeLearning = state.previews
    const tool = await discoverJourney(url, { examples })
    const c = tool.contract
    assert.equal(c.match, 'title')
    assert.equal(c.demonstrations, 2)
    assert.equal(state.previews - beforeLearning, 4)
    assert.deepEqual(state.records, examples)
    assert.doesNotMatch(JSON.stringify(c), /Studio B|Paper & ink|Workshop A|<form|<html/)
    for (const invalid of [
      { action: c.preview },
      { preview: sink },
      { match: 'other' },
      { demonstrations: 1 },
      { labels: ['Password', 'Room'] },
      { inputs: [c.inputs[0], c.inputs[0]] },
    ])
      assert.equal(journeyContract.safeParse({ ...c, ...invalid }).success, false)
    const browser = await launch()
    t.after(() => browser.close())
    const replay = (input = values) => runJourney(browser, tool, input)
    for (const input of [
      { ...values, extra: 'oops' },
      { ...values, title: 'x\ny' },
      { ...values, title: '\u200b' },
      { title: 'missing room' },
    ])
      await rejects(replay(input))
    for (const fault of [
      swap('start', 'Book a room', 'Cancel a room'),
      swap('start', '/review', '/new-preview'),
      swap('start', '<main>', '<main><script>alert(1)</script>'),
      swap('start', '<main>', '<main><meta http-equiv="refresh" content="0;url=' + sink + '">'),
      swap('review', 'Confirm booking', 'Delete booking'),
      swap('review', '/book', '/elsewhere'),
      swap('review', '/book', sink),
      swap('review', 'readonly', 'disabled'),
      swap('review', '木版', 'private_drift'),
    ]) {
      state.transform = fault
      await rejects(replay())
    }
    state.transform = unchanged
    function redirect(phase) {
      return (stage, res) => {
        if (phase !== stage) return false
        res.writeHead(307, { location: sink }).end()
        return true
      }
    }
    for (const phase of ['start', 'review']) {
      state.interrupt = redirect(phase)
      await rejects(replay())
    }
    assert.equal(state.posts, 2)
    assert.equal(foreignRequests, 0)
    state.interrupt = redirect('receipt')
    await rejects(replay(), 'OUTCOME_UNKNOWN')
    assert.equal(foreignRequests, 0)
    assert.equal(state.posts, 3)
    state.interrupt = () => false
    for (const fault of [
      swap('receipt', 'Booked workshop', 'Wrong label'),
      swap('receipt', 'Reservation saved', 'Reservation failed'),
      swap('receipt', '<output', '<output hidden'),
      swap('receipt', '木版', 'private_bad'),
      swap('receipt', '</main>', '<output>duplicate</output></main>'),
    ]) {
      state.transform = fault
      const count = state.posts
      await rejects(replay(), 'OUTCOME_UNKNOWN')
      assert.equal(state.posts, count + 1)
    }
    state.transform = unchanged
    assert.deepEqual(await replay(), { confirmed: values.title })
    assert.deepEqual(state.records.at(-1), values)
  },
)

test(
  'CLI consent, write grants and journal protect a real MCP journey across restarts',
  { timeout: 70000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-journey-test-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const dir = join(root, 'tools')
    const app = await workshop()
    t.after(app.close)
    const { state } = app
    const teach = (...extra) =>
      promisify(execFile)(
        process.execPath,
        [
          'dist/cli.js',
          'teach-journey',
          app.url,
          '--name',
          'book_room',
          '--examples',
          file,
          '--tools',
          dir,
          ...extra,
        ],
        { timeout: 30000 },
      )
    await assert.rejects(teach())
    assert.equal(state.posts, 0)
    await teach('--confirm-write')
    await assert.rejects(teach('--confirm-write'))
    assert.equal(state.posts, 2)
    const [tool] = await loadTools(dir)
    assert.equal(tool.contract.provider, 'journey')
    assert.equal(tool.contract.match, 'title')
    assert.doesNotMatch(JSON.stringify(tool), /Studio B|Paper & ink|Workshop A/)
    const grants = {
      allowOrigin: [app.origin],
      allowWrite: ['book_room'],
      writeJournal: join(root, 'journal'),
    }
    await assert.rejects(runtimeFor(dir, { ...grants, allowWrite: [] }))
    await assert.rejects(runtimeFor(dir, { ...grants, allowOrigin: [] }))
    const run = (input) =>
      withClient(dir, grants, async (client) => {
        const [publicTool] = (await client.listTools()).tools
        assert.equal(publicTool.annotations.readOnlyHint, false)
        assert.equal(publicTool.annotations.destructiveHint, true)
        assert.ok(publicTool.inputSchema.required.includes('requestId'))
        return call(client, 'book_room', input)
      })
    const args = { ...values, requestId: randomUUID() }
    assert.deepEqual(await run(args), { confirmed: values.title, delivery: 'submitted' })
    assert.equal((await run(args)).delivery, 'prior_confirmation')
    assert.equal(state.posts, 3)
    const stopped = { ...args, requestId: randomUUID() }
    state.transform = swap('review', 'Confirm booking', 'Changed')
    await assert.rejects(run(stopped), /PRECONDITION_FAILED/)
    assert.equal((await receipt(grants.writeJournal, stopped.requestId)).status, 'stopped')
    state.transform = unchanged
    await assert.rejects(run(stopped), /REQUEST_STOPPED/)
    assert.equal(state.posts, 3)
    const lost = { ...args, title: 'Missing confirmation', requestId: randomUUID() }
    state.interrupt = (stage, res) => {
      if (stage !== 'receipt') return false
      res.destroy()
      return true
    }
    await assert.rejects(run(lost), /OUTCOME_UNKNOWN/)
    assert.equal((await receipt(grants.writeJournal, lost.requestId)).status, 'unresolved')
    await assert.rejects(run(lost), /OUTCOME_UNKNOWN/)
    assert.equal(state.posts, 4)
    assert.deepEqual(state.records.at(-1), { title: lost.title, room: lost.room })
  },
)
