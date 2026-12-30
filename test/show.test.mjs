import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { launch } from '../dist/browser.js'
import { learned } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'
import { showHeadless } from '../dist/show/index.js'
import { record } from '../dist/show/record.js'
import { selectors } from '../dist/widget/dom.js'
import { withPage } from '../dist/widget/page.js'
import { runWidget } from '../dist/widget/index.js'
import { fixture } from '../examples/show/app.mjs'
import { demonstrate, showDemo } from '../examples/show/demo.mjs'

async function appFor(t) {
  const app = await fixture()
  t.after(app.close)
  return app
}
async function browserFor(t) {
  const browser = await launch(true)
  t.after(() => browser.close())
  return browser
}

test('explicit approval and an exact loopback URL are both required before the first GET', async (t) => {
  const app = await appFor(t)
  const tools = await mkdtemp(join(tmpdir(), 'any2mcp-show-cli-'))
  t.after(() => rm(tools, { recursive: true, force: true }))
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      'dist/cli.js',
      'show-widget',
      app.url,
      '--name',
      'stock',
      '--tools',
      tools,
    ]),
    /confirm-widget/,
  )
  for (const url of [
    app.url + '?n=22',
    app.url + '#stock',
    app.origin + '/../stock',
    app.url.replace('127.0.0.1', 'localhost'),
    app.url.replace('http:', 'https:'),
    app.url.replace('http://', 'http://user@'),
    'http://127.0.0.1:80/stock',
    'file:///demo',
  ]) {
    await assert.rejects(showHeadless(url, demonstrate), /SHOW_TARGET/)
  }
  assert.deepEqual(app.requests, [])
  assert.deepEqual(await readdir(tools), [])
})

test(
  'the real MCP client can use the demonstrated route on a fourth, new input',
  { timeout: 30000 },
  async () => {
    assert.deepEqual(await showDemo(), {
      name: 'available',
      route: { fields: [0, 1], button: 1, output: 1 },
      training: 2,
      heldOut: 1,
      result: { result: '49 件' },
      documentReads: 5,
    })
  },
)

test(
  'only the demonstrated action runs and the catalog omits values and labels',
  { timeout: 30000 },
  async (t) => {
    const app = await appFor(t)
    app.page.html = app.page.html.replace(
      'sum.onclick = () => {',
      "sum.onclick = () => { throw new Error('unselected');",
    )
    const spec = await showHeadless(app.url, demonstrate)
    const tool = learned({ name: 'stock', ...spec })
    assert.deepEqual(authorizedTools([tool], { allowOrigin: [], allowWrite: [] }), [])
    assert.equal(tool.contract.provider, 'widget')
    assert.deepEqual(
      tool.contract.inputs.map((i) => i.name),
      ['field1', 'field2'],
    )
    assert.doesNotMatch(
      JSON.stringify(tool),
      /库存数量|预留|data-any2mcp|expected|onclick|28 件|75 件|51 件|"37"|"91"|"58"/,
    )
    assert.equal(app.requests.length, 4)
    app.page.html = app.page.html.replace('库存盘点', '新的盘点')
    await assert.rejects(
      runWidget(spec.origin, spec.path, spec.contract, { field1: '5', field2: '2' }),
      /WIDGET_CHANGED/,
    )
  },
)

test('initial preflight refuses sensitive, hidden, prepopulated, unlabelled and occluded surfaces', async (t) => {
  const {
    url,
    page: { html },
  } = await appFor(t)
  const browser = await browserFor(t)
  const preflight = (body) =>
    withPage(browser, { url, html: body }, (p) =>
      p.evaluate(record, { sel: selectors, probe: true }),
    )
  assert.deepEqual(await preflight(html), { ready: true })
  for (const candidate of [
    html.replace('库存数量', '验证码'),
    html.replace('库存数量', 'Password'),
    html.replace('type="number"', 'type="text"'),
    html.replace('<input', '<input value="79"'),
    html.replace('<input', '<input name="token"'),
    html.replace('<input', '<input hidden'),
    html.replace('<label>', '<label style="opacity:0">'),
    html.replace('<output>', '<output aria-hidden="true">'),
    html.replace('<output>', '<output style="left:-9000px;position:absolute">'),
    html.replace('<main>', '<main><input type="hidden">'),
    html.replace('<main>', '<main><div style="position:fixed;inset:0;background:white"></div>'),
    html.replace('合计', '327 件'),
    html.replace('<label>', '<div>').replace('</label>', '</div>'),
  ]) {
    assert.deepEqual(await preflight(candidate), { error: 'SHOW_SURFACE' })
  }
})

async function fill(p, a = '24', b = '3') {
  await p.locator('input').first().fill(a)
  await p.locator('input').last().fill(b)
}
const action = (p) => p.locator('button').last().click()
const select = (p) => p.locator('output').last().click()
async function firstRound(p) {
  await fill(p)
  await action(p)
  await select(p)
  await p.locator('[data-any2mcp-show="2"]').waitFor()
}

test('capture rejects forged actions, order changes, duplicate samples and hidden results', async (t) => {
  const {
    url,
    page: { html },
  } = await appFor(t)
  const browser = await browserFor(t)
  async function collect(driver, body = html) {
    return withPage(browser, { url, html: body }, async (p) => {
      const capture = p.evaluate(record, { sel: selectors, probe: false })
      await p.locator('[data-any2mcp-show="1"]').waitFor()
      await driver(p)
      return capture
    })
  }
  for (const [driver, error] of [
    [action, 'SHOW_ORDER'],
    [select, 'SHOW_ORDER'],
    [
      async (p) => {
        await fill(p)
        await p
          .locator('button')
          .last()
          .evaluate((b) => b.click())
      },
      'SHOW_ORDER',
    ],
    [
      async (p) => {
        await fill(p)
        await action(p)
        await p.locator('output').first().click()
      },
      'SHOW_RESULT',
    ],
    [
      async (p) => {
        await fill(p)
        await action(p)
        await p.locator('input').first().fill('31')
      },
      'SHOW_ORDER',
    ],
    [
      async (p) => {
        await fill(p, '12345')
        await action(p)
      },
      'SHOW_NUMBERS',
    ],
    [
      async (p) => {
        await fill(p)
        await action(p)
        await p
          .locator('output')
          .first()
          .evaluate((el) => (el.hidden = true))
        await select(p)
      },
      'SHOW_ORDER',
    ],
    [
      async (p) => {
        await firstRound(p)
        await fill(p)
        await action(p)
      },
      'SHOW_REPEAT',
    ],
    [
      async (p) => {
        await firstRound(p)
        await fill(p, '30', '8')
        await p.locator('button').first().click()
      },
      'SHOW_ROUTE',
    ],
    [
      async (p) => {
        await firstRound(p)
        await fill(p, '30', '8')
        await action(p)
        await p.locator('output').first().click()
      },
      'SHOW_ROUTE',
    ],
  ]) {
    assert.deepEqual(await collect(driver), { error })
  }
  await assert.rejects(
    collect(
      demonstrate,
      html.replace(
        'difference.onclick = () => {',
        "difference.onclick = () => {try {fetch('/forbidden')} catch {}",
      ),
    ),
    /WIDGET_DENIED/,
  )
})

test(
  'a state-dependent third example fails independent replay without saving a tool',
  { timeout: 30000 },
  async (t) => {
    const app = await appFor(t)
    app.page.html = app.page.html
      .replace('difference.onclick = () => {', 'let count = 0; difference.onclick = () => {')
      .replace(
        'Number(stock.value) - Number(held.value)',
        'Number(stock.value) - Number(held.value) + (++count === 3 ? 1 : 0)',
      )
    await assert.rejects(showHeadless(app.url, demonstrate), /SHOW_HOLDOUT_FAILED/)
    assert.equal(app.requests.length, 4)
  },
)
