import assert from 'node:assert/strict'
import test from 'node:test'
import { launch } from '../dist/browser.js'
import { teachingPage } from '../dist/trace/page.js'

const f = (name, choices) => ({ name, min: 1, max: 4096, ...(choices ? { choices } : {}) })
const tools = [
  { name: 'lookup', provider: 'dataset', inputs: [f('key')], outputs: [f('zone')] },
  {
    name: 'format',
    provider: 'peer',
    inputs: [f('zone'), f('left'), f('style', ['brief', 'long'])],
    outputs: [f('line')],
  },
]
const workflow = {
  version: 1,
  inputs: { left: { type: 'string' }, right: { type: 'string' } },
  steps: [
    { id: 'step1', tool: 'lookup', args: { key: 'input.right' } },
    {
      id: 'step2',
      tool: 'format',
      args: { zone: 'step1.zone', left: 'input.left', style: { constant: 'brief' } },
    },
  ],
  outputs: { answer: 'step2.line', area: 'step1.zone' },
}
async function desk(t, handler, width = 1360) {
  const browser = await launch(true)
  const page = await browser.newPage({
    offline: true,
    acceptDownloads: false,
    serviceWorkers: 'block',
    viewport: { width, height: 860 },
  })
  const errors = [],
    calls = [],
    traffic = []
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
    assert.deepEqual(traffic, [])
  })
  page.setDefaultTimeout(3500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (request) => traffic.push(request.url()))
  await page.route('**/*', (route) => route.abort())
  await page.exposeFunction('teach', async (method, args) => {
    calls.push([method, args])
    return handler(method, args)
  })
  await page.setContent(teachingPage())
  const idle = () => page.waitForSelector('#workspace:not([aria-busy])')
  const click = async (id) => {
    await page.click(id)
    await idle()
  }
  await idle()
  return { page, calls, click }
}

test('Chinese teaching desk connects fields by click, lets users correct reused bindings, previews before publish, retries a holdout and runs the pinned task', async (t) => {
  let recorded = 0,
    publish = 0
  const pin = 'c'.repeat(64)
  const { page, calls, click } = await desk(t, (method, args) => {
    switch (method) {
      case 'a2m_catalog':
        return { tools, pin: 'private-catalog-pin' }
      case 'a2m_begin':
        return { example: recorded + 1 }
      case 'a2m_step':
        return args.tool === 'lookup'
          ? { step: 1, output: { zone: 'Z' + args.input.key } }
          : { step: 2, output: { line: 'Hall ' + args.input.zone } }
      case 'a2m_finish':
        return { recorded: ++recorded }
      case 'a2m_preview':
        return { workflow, evidence: { unrelated: 'do-not-display' } }
      case 'a2m_publish':
        if (!publish++) throw new Error('GENERATE_HOLDOUT_FAILED')
        return {
          name: 'hall_name',
          pin,
          mode: 'workflow',
          config: 'hall_name/mcp.json',
          verification: { passed: 3 },
        }
      case 'a2m_run':
        return { name: args.name, output: { answer: 'Hall Z4', area: 'Z4' } }
      default:
        throw new Error('unexpected')
    }
  })
  assert.equal(await page.locator('#preview').count(), 0)
  await page.fill('#search', 'peer')
  assert.equal(await page.locator('[data-tool]').count(), 1)
  await page.fill('#search', '')
  await page.fill('#input-key-0', 'left')
  await page.fill('#input-value-0', '1')
  await click('#add-input')
  await page.fill('#input-key-1', 'right')
  await page.fill('#input-value-1', '1')
  await click('#begin')
  await page.selectOption('#tool', 'lookup')
  await click('[data-ref="input.left"]')
  assert.equal(await page.inputValue('#arg-key'), 'input.left')
  await click('#step')
  await page.selectOption('#tool', 'format')
  assert.equal(await page.inputValue('#arg-zone'), 'step1.zone')
  await page.selectOption('#arg-style', 'fixed.brief')
  await click('#step')
  await page.fill('#output-key-0', 'answer')
  await click('#add-output')
  await click('[data-ref="step1.zone"]')
  await page.fill('#output-key-1', 'area')
  await click('#finish')
  assert.equal(await page.locator('#preview').count(), 0)
  assert.equal(await page.inputValue('#input-value-0'), '')
  assert.equal(await page.inputValue('#input-key-1'), 'right')
  await page.fill('#input-value-0', 'other')
  await page.fill('#input-value-1', '2')
  await click('#begin')
  assert.equal(await page.isDisabled('#tool'), true)
  assert.equal(await page.inputValue('#arg-key'), 'input.left')
  assert.equal(await page.isEnabled('#arg-key'), true)
  await click('[data-ref="input.right"]')
  await click('#step')
  assert.deepEqual(calls.at(-1), ['a2m_step', { tool: 'lookup', input: { key: '2' } }])
  assert.equal(await page.inputValue('#arg-zone'), 'step1.zone')
  assert.equal(await page.inputValue('#arg-style'), 'fixed.brief')
  await click('#step')
  assert.deepEqual(calls.at(-1), [
    'a2m_step',
    { tool: 'format', input: { zone: 'Z2', left: 'other', style: 'brief' } },
  ])
  assert.equal(await page.inputValue('#output-key-0'), 'answer')
  await click('#finish')
  assert.deepEqual(calls.at(-1), ['a2m_finish', { output: { answer: 'Hall Z2', area: 'Z2' } }])
  assert.equal(await page.locator('#publish').count(), 0)
  await click('#preview')
  const flow = await page.textContent('#preview-flow')
  for (const label of ['input.right', 'step1.zone', 'brief', 'answer'])
    assert.ok(flow.includes(label))
  await page.fill('#name', 'hall_name')
  for (const [field, value] of [
    ['in-left', 'else'],
    ['in-right', '3'],
    ['out-answer', 'wrong'],
    ['out-area', 'Z3'],
  ])
    await page.fill('#holdout-' + field, value)
  await click('#publish')
  assert.match(await page.textContent('#status'), /独立验证未通过/)
  assert.equal(await page.inputValue('#holdout-in-right'), '3')
  await page.fill('#holdout-out-answer', 'Hall Z3')
  await click('#publish')
  assert.deepEqual(calls.at(-1), [
    'a2m_publish',
    {
      name: 'hall_name',
      holdout: { input: { left: 'else', right: '3' }, output: { answer: 'Hall Z3', area: 'Z3' } },
    },
  ])
  assert.match(await page.textContent('body'), /hall_name\/mcp.json/)
  assert.doesNotMatch(
    await page.textContent('body'),
    /private-catalog-pin|do-not-display|cccccccccccccc/,
  )
  await page.fill('#run-in-left', 'another')
  await page.fill('#run-in-right', '4')
  await click('#run')
  assert.deepEqual(calls.at(-1), [
    'a2m_run',
    { name: 'hall_name', pin, input: { left: 'another', right: '4' } },
  ])
  assert.match(await page.textContent('#run-result'), /Hall Z4/)
  await click('#new')
  assert.equal(await page.inputValue('#input-key-0'), '')
})

test('small screens display markup as text, mask backend errors and separate current discard from confirmed reset', async (t) => {
  const raw = '<b data-literal="sample">example</b>' + 'W'.repeat(500)
  let first = true
  const { page, calls, click } = await desk(
    t,
    (method, args) => {
      if (method === 'a2m_catalog')
        return { tools: [{ ...tools[0], provider: '<i data-literal="sample">local</i>' }] }
      if (method === 'a2m_begin') return { example: 1 }
      if (method === 'a2m_discard') return { recorded: 0 }
      if (method === 'a2m_step') {
        if (first) {
          first = false
          throw new Error('private service content')
        }
        return { step: 1, output: { zone: args.input.key } }
      }
      throw new Error('unexpected')
    },
    360,
  )
  await page.fill('#input-key-0', 'key')
  await page.fill('#input-value-0', raw)
  await click('#begin')
  await click('#step')
  assert.doesNotMatch(await page.textContent('body'), /private service content/)
  assert.equal(await page.inputValue('#arg-key'), 'input.key')
  await click('#step')
  assert.equal(await page.locator('[data-literal]').count(), 0)
  assert.equal(await page.textContent('[data-ref="step1.zone"] .value'), raw)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await click('#discard')
  assert.deepEqual(calls.at(-1), ['a2m_discard', {}])
  assert.ok(!(await page.textContent('body')).includes(raw))
  const before = calls.length
  await click('#clear')
  await click('#cancel-clear')
  assert.equal(calls.length, before)
  await click('#clear')
  await click('#confirm-clear')
  assert.deepEqual(calls.at(-1), ['a2m_discard', { all: true }])
})

test('catalog retry, field limits and local validation prevent sending duplicate or invalid rows', async (t) => {
  let first = true
  const { page, calls, click } = await desk(t, (method) => {
    if (first) {
      first = false
      throw new Error('TRACE_UNAVAILABLE')
    }
    if (method === 'a2m_catalog') return { tools }
    throw new Error('unexpected')
  })
  await click('#retry')
  await page.fill('#input-key-0', 'token')
  await click('#begin')
  assert.match(await page.textContent('#status'), /敏感字段/)
  await page.fill('#input-key-0', 'code')
  await click('#add-input')
  await page.fill('#input-key-1', 'code')
  await click('#begin')
  assert.match(await page.textContent('#status'), /重复/)
  for (let i = 2; i < 8; i++) await click('#add-input')
  assert.equal(await page.locator('#add-input').count(), 0)
  assert.equal(await page.locator('[id^=input-key-]').count(), 8)
  assert.deepEqual(calls, [
    ['a2m_catalog', {}],
    ['a2m_catalog', {}],
  ])
})
