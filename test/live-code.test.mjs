import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { actions } from '../dist/live/code-bridge.js'
import { liveCodeTools, openCode } from '../dist/live/code.js'

const initial = {
  text: 'seed\nhead',
  lineCount: 2,
  selection: { startLine: 1, endLine: 2 },
  selectedText: 'seed\nhead',
  changed: false,
  canUndo: false,
}
const ready = {
  initial,
  evidence: actions.map((_, i) => (i === 0 ? 'verified' : i === 1 ? 'mismatch' : 'missing')),
  undo: false,
}
const toolsOf = (app) => Object.fromEntries(app.tools.map((t) => [t.name, t.run]))

test('invalid initial content never opens VS Code', async () => {
  for (const value of [undefined, 123, '', 'a\rb', 'a\0', 'a\ud800', 'a'.repeat(4097)])
    await assert.rejects(openCode(value), /CODE_INPUT/)
})
test('only empirically verified commands appear and accept strictly bounded inputs', async () => {
  const seen = []
  const app = liveCodeTools(
    ready,
    initial.text,
    async (body) => {
      seen.push(body)
      return initial
    },
    async () => assert.fail(),
  )
  const tools = toolsOf(app)
  assert.deepEqual(Object.keys(tools), [
    'code_read',
    'code_select',
    'code_select_all',
    'code_replace_selection',
    'code_uppercase',
  ])
  assert.deepEqual(
    app.tools.filter((t) => !t.mutates).map((t) => t.name),
    ['code_read'],
  )
  for (const tool of app.tools)
    assert.equal(
      z.toJSONSchema(z.strictObject(tool.inputSchema), { io: 'input' }).additionalProperties,
      false,
    )
  for (const [name, args] of [
    ['read', { path: 'x' }],
    ['uppercase', { command: 'other' }],
    ['select', { startLine: 1, endLine: 1, other: 0 }],
    ['select', { startLine: 2, endLine: 1 }],
    ['select', { startLine: 1, endLine: 3 }],
    ['select', { startLine: 0, endLine: 1 }],
    ['select', { startLine: '1', endLine: 2 }],
    ['replace_selection', { text: '\0' }],
    ['replace_selection', { text: 'a\r\nb' }],
    ['replace_selection', { text: 'a'.repeat(4097) }],
    ['replace_selection', { text: 'ok', output: 'out' }],
  ])
    await assert.rejects(tools['code_' + name](args), /CODE_(INPUT|RANGE)/)
  assert.deepEqual(seen, [])
  await tools.code_uppercase({})
  assert.deepEqual(seen, [{ op: 'command', index: 0 }])
})
test('startup rejects mismatched evidence or a different scratch buffer', async () => {
  const create = (data) =>
    liveCodeTools(
      data,
      initial.text,
      async () => initial,
      async () => assert.fail(),
    )
  for (const altered of [
    { ...ready, extra: true },
    { ...ready, evidence: ['verified'] },
    { ...ready, initial: { ...initial, selection: { startLine: 2, endLine: 1 } } },
  ])
    assert.throws(() => create(altered), /CODE_RESPONSE/)
  assert.throws(
    () =>
      create({ ...ready, initial: { ...initial, text: 'head\nseed', selectedText: 'head\nseed' } }),
    /CODE_INITIAL/,
  )
})
test('late or unrelated text and out-of-range changes cannot be treated as live results', async () => {
  for (const op of ['read', 'uppercase', 'replace_selection']) {
    let closed = false
    const selected = { ...initial, selection: { startLine: 1, endLine: 1 }, selectedText: 'seed' }
    const run = toolsOf(
      liveCodeTools(
        ready,
        initial.text,
        async (body) =>
          body.op === 'select' ? selected : { ...selected, text: 'seed\nelse', changed: true },
        async () => {
          closed = true
        },
      ),
    )
    const result = await run.code_select({ startLine: 1, endLine: 1 })
    result.selection.endLine = 2
    await assert.rejects(run.code_replace_selection({ text: 'x'.repeat(4096) }), /CODE_LENGTH/)
    await assert.rejects(
      run['code_' + op](op === 'replace_selection' ? { text: 'seed' } : {}),
      /CODE_RESPONSE/,
    )
    assert.equal(closed, true)
  }
})
test('requests are serialized, even when called without the MCP wrapper', async () => {
  let reply
  const run = toolsOf(
    liveCodeTools(
      ready,
      initial.text,
      () =>
        new Promise((resolve) => {
          reply = resolve
        }),
      async () => assert.fail(),
    ),
  )
  const reading = run.code_read({})
  await assert.rejects(run.code_select_all({}), /CODE_BUSY/)
  reply(initial)
  assert.deepEqual(await reading, { ...initial, lines: ['seed', 'head'] })
})
test(
  'one private VS Code session preserves selection, edits and native undo across calls',
  {
    skip: process.env.ANY2MCP_EDITOR_TEST !== '1',
    timeout: 90000,
  },
  async () => {
    const start = 'Header\npear\napple\npear\nTail\n'
    const app = await openCode(start)
    const run = toolsOf(app)
    try {
      assert.doesNotMatch(JSON.stringify(app.identity), /Header|Tail/)
      assert.equal((await run.code_read({})).text, start)
      await assert.rejects(run.code_undo({}), /CODE_NO_UNDO/)
      await assert.rejects(run.code_select({ startLine: 1, endLine: 7 }), /CODE_RANGE/)
      const active = await run.code_select({ startLine: 2, endLine: 4 })
      assert.equal(active.selectedText, 'pear\napple\npear')
      assert.equal((await run.code_sort_ascending({})).selectedText, 'apple\npear\npear')
      const dedup = await run.code_remove_duplicates({})
      assert.equal(dedup.text, 'Header\napple\npear\nTail\n')
      assert.deepEqual(dedup.selection, { startLine: 2, endLine: 3 })
      const caps = await run.code_uppercase({})
      assert.equal(caps.text, 'Header\nAPPLE\nPEAR\nTail\n')
      assert.deepEqual(await run.code_uppercase({}), { ...caps, changed: false })
      assert.equal((await run.code_undo({})).text, dedup.text)
      const newText = '多行文本\nnewLine\n☀'
      assert.equal(
        (await run.code_replace_selection({ text: newText })).text,
        'Header\n' + newText + '\nTail\n',
      )
      assert.equal((await run.code_read({})).selectedText, newText)
      assert.equal((await run.code_undo({})).text, dedup.text)
      assert.equal((await run.code_undo({})).selectedText, 'apple\npear\npear')
      assert.equal((await run.code_undo({})).text, start)
      await assert.rejects(run.code_undo({}), /CODE_NO_UNDO/)
      assert.equal((await run.code_select_all({})).selectedText, start)
      await run.code_select({ startLine: 6, endLine: 6 })
      await assert.rejects(run.code_reverse_lines({}), /CODE_EMPTY_SELECTION/)
      assert.equal((await run.code_replace_selection({ text: 'End' })).text, start + 'End')
    } finally {
      await app.close()
    }
    await app.close()
    await assert.rejects(run.code_read({}), /CODE_CLOSED/)
    const next = await openCode('new content')
    try {
      assert.deepEqual(next.identity, app.identity)
      assert.equal((await toolsOf(next).code_read({})).text, 'new content')
    } finally {
      await next.close()
    }
  },
)
