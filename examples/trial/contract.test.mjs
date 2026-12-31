import test from 'node:test'
import assert from 'node:assert/strict'
import { trialCatalog, trialWindow } from './app.mjs'

const schema = (properties) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
})
const item = {
  name: 'lookup',
  inputSchema: schema({
    line: { type: 'string', minLength: 1, maxLength: 80 },
    mode: { type: 'string', enum: ['raw', 'title'] },
  }),
  outputSchema: schema({ answer: { type: 'string' } }),
  annotations: { readOnlyHint: true, destructiveHint: false },
}
const page = { tools: [item] }
const tools = trialCatalog(page)
test('refuse paged, duplicate or untrusted read contracts and optional fields', () => {
  assert.throws(() => trialCatalog({ ...page, nextCursor: 'more' }), /TRIAL_CATALOG/u)
  assert.throws(() => trialCatalog({ tools: [item, item] }), /TRIAL_CATALOG/u)
  for (const annotations of [
    undefined,
    { readOnlyHint: true },
    { readOnlyHint: true, destructiveHint: true },
    { destructiveHint: false, readOnlyHint: false },
  ]) {
    assert.throws(() => trialCatalog({ tools: [{ ...item, annotations }] }), /TRIAL_READ_ONLY/u)
  }
  for (const inputSchema of [
    schema({ n: { type: 'number' } }),
    { ...item.inputSchema, required: ['mode'] },
  ]) {
    assert.throws(() => trialCatalog({ tools: [{ ...item, inputSchema }] }), /TRIAL_SCHEMA/u)
  }
})

test('window switches CRLF explicitly, suppresses invalid calls and never renders tool output as HTML', async () => {
  let calls = 0
  const reply = '<img src="invalid" alt="markup">'
  const session = {
    listTools: async () => page,
    async callTool({ name, arguments: args }) {
      assert.equal(name, item.name)
      assert.equal(args.mode, 'title')
      assert.equal(args.line, 'A\nB')
      calls++
      return { structuredContent: { answer: reply } }
    },
  }
  const connect = (_, run) => run(session, page)
  await trialWindow(
    tools,
    connect,
    { headless: true, examples: { lookup: { line: 'A\r\nB', mode: 'title' } } },
    async (browser) => {
      for (const [name, args] of [
        ['other', { line: 'x', mode: 'raw' }],
        ['lookup', { line: 'x', mode: 'no' }],
        ['lookup', { line: 'x', mode: 'raw', other: true }],
      ]) {
        assert.deepEqual(
          await browser.evaluate(([n, a]) => window.executeRead(n, a), [name, args]),
          { error: 'INPUT' },
        )
      }
      assert.equal(calls, 0)
      assert.equal(JSON.parse(await browser.textContent('#arguments')).line, 'A\r\nB')
      await browser.selectOption('#lines-line', 'lf')
      assert.equal(JSON.parse(await browser.textContent('#arguments')).line, 'A\nB')
      await browser.click('#run')
      await browser.waitForSelector('#status[data-state=success]', { timeout: 5000 })
      assert.equal(await browser.textContent('#answer-answer'), reply)
      assert.equal(await browser.locator('#answers img').count(), 0)
      assert.equal(calls, 1)
      await browser.selectOption('#field-mode', 'raw')
      assert.equal(await browser.textContent('#answers'), '')
    },
  )
})

test('reject an overlapping call and withhold a stale delivery when the listing changes', async () => {
  let calls = 0,
    changed = false
  let finish
  const gate = new Promise((r) => {
    finish = r
  })
  const session = {
    listTools: async () => (changed ? { tools: [] } : page),
    async callTool() {
      calls++
      await gate
      changed = true
      return { structuredContent: { answer: 'private candidate' } }
    },
  }
  await trialWindow(
    tools,
    (_, run) => run(session, page),
    { headless: true, examples: { lookup: { line: 'one', mode: 'raw' } } },
    async (browser) => {
      await browser.click('#run')
      try {
        await browser.waitForSelector('#status[data-state=pending]')
        assert.ok(await browser.locator('#run').isDisabled())
        const extra = await browser.evaluate(() =>
          window.executeRead('lookup', { line: 'two', mode: 'raw' }),
        )
        assert.deepEqual(extra, { error: 'BUSY' })
      } finally {
        finish()
      }
      await browser.waitForSelector('#status[data-state=error]', { timeout: 5000 })
      assert.equal(await browser.textContent('#answers'), '')
      assert.ok(!(await browser.textContent('body')).includes('private candidate'))
      assert.deepEqual(
        await browser.evaluate(() => window.executeRead('lookup', { line: 'two', mode: 'raw' })),
        { error: 'CHANGED' },
      )
      assert.equal(calls, 1)
    },
  )
})
