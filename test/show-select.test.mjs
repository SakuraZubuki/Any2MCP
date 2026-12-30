import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { launch } from '../dist/browser.js'
import { learned, saveTool } from '../dist/capability.js'
import { withClient } from '../dist/client.js'
import { showHeadless } from '../dist/show/index.js'
import { record } from '../dist/show/record.js'
import { relocateWidget } from '../dist/show/relocate.js'
import { verifySuite } from '../dist/verification/index.js'
import { selectors } from '../dist/widget/dom.js'
import { runWidget } from '../dist/widget/index.js'
import { withPage } from '../dist/widget/page.js'
import { demonstrate, fixture } from '../examples/show-select/app.mjs'

async function setup(t) {
  const app = await fixture(0, true)
  t.after(app.close)
  return app
}

async function recordingPage(t) {
  const {
    url,
    page: { html },
  } = await setup(t)
  const browser = await launch()
  t.after(() => browser.close())
  return { html, open: (source, work) => withPage(browser, { url, html: source }, work) }
}

const quote = ({ origin, path, contract }, field1, field2) =>
  runWidget(origin, path, contract, { field1, field2 })
const move = (html) => html.replace(/(<div>[\s\S]*?<\/div>)(\s+)(<div>[\s\S]*?<\/div>)/, '$3$2$1')

test(
  'trusted selection on each round, reordering, real stdio verification on unseen zones',
  { timeout: 60000 },
  async (t) => {
    const app = await setup(t)
    const old = learned({ name: 'shipping', ...(await showHeadless(app.url, demonstrate)) })
    assert.equal(app.requests.length, 4)
    assert.equal(old.contract.training, 2)
    assert.equal(old.contract.heldOut, 1)
    assert.deepEqual(old.contract.route.fields, [0, 1])
    assert.ok(old.contract.recorded)
    assert.deepEqual(await quote(old, '1501', 'South'), { result: '1200' })
    await assert.rejects(quote(old, '1501', 'south'), /WIDGET_NO_RESULT/)
    await assert.rejects(quote(old, '1501', 'Other'), /WIDGET_NO_RESULT/)
    await assert.rejects(quote(old, '0', 'South'), /WIDGET_NO_RESULT/)
    const original = app.page.html
    app.page.html = move(original)
    await assert.rejects(quote(old, '1501', 'South'), /WIDGET_CHANGED/)
    const count = app.requests.length
    const revised = await relocateWidget(old)
    assert.equal(app.requests.length, count + 1)
    assert.deepEqual(revised.contract.route.fields, [1, 0])
    assert.deepEqual(revised.contract.inputs, old.contract.inputs)
    assert.deepEqual(revised.contract.recorded.fields, [...old.contract.recorded.fields].reverse())
    assert.doesNotMatch(
      JSON.stringify([old, revised]),
      /East|West|North|South|配送区域|重量|请选择区域|待计算|"1250"|"501"|"720"/,
    )
    const directory = await mkdtemp(join(tmpdir(), 'any2mcp-shipping-'))
    t.after(() => rm(directory, { force: true, recursive: true }))
    await saveTool(directory, revised)
    await withClient(
      directory,
      { allowOrigin: [app.origin], allowWrite: [], only: ['shipping'] },
      async (client) => {
        assert.doesNotMatch(
          JSON.stringify(await client.listTools()),
          /East|West|North|South|重量|配送区域/,
        )
        const cases = [
          ['1501', 'South', '1200'],
          ['1000', 'East', '240'],
          ['1001', 'West', '540'],
        ].map(([field1, field2, result], i) => ({
          name: 'fee' + i,
          tool: 'shipping',
          input: { field1, field2 },
          expected: { result },
        }))
        const report = await verifySuite(client, { version: 1, cases })
        assert.equal(report.summary.passed, 3)
        assert.equal(report.ok, true)
      },
    )
    assert.ok(
      app.requests.every(
        (r) => r.path === '/shipping' && r.method === 'GET' && r.cookie === undefined,
      ),
    )
  },
)

test('reject missing labels, text input, sensitive or ambiguous menus and nonempty defaults before capture', async (t) => {
  const { html, open } = await recordingPage(t)
  const probe = (body) => open(body, (p) => p.evaluate(record, { sel: selectors, probe: true }))
  assert.ok((await probe(html)).ready)
  for (const source of [
    html.replace('for="zone"', 'for="unused"'),
    html.replace('配送区域', '账号'),
    html.replace('>East<', '>E-mail<'),
    html.replace('value="East"', 'value="password"'),
    html.replace('value="East"', 'value="east zone"'),
    html.replace('value="East"', 'value="west"'),
    html.replace('>East<', '>WEST<'),
    html.replace('value="East"', 'value="East" label="North"'),
    html.replace('value="East"', 'value="East" hidden'),
    html.replace('value="East"', 'value="East" disabled'),
    html.replace('value="East"', 'value="East" selected'),
    html.replace('disabled selected', 'disabled'),
    html.replace('id="zone" required', 'id="zone"'),
    html.replace('<select', '<select multiple'),
    html.replace('<select', '<select size="2"'),
    html.replace('<select', '<select style="display:none"'),
    html
      .replace('<option value="East">', '<optgroup label="Zone"><option value="East">')
      .replace('East</option>', 'East</option></optgroup>'),
    html.replace('type="number"', 'type="text"'),
    html.replace('<input', '<input value="7"'),
    html.replace(/<input[^>]+>/, ''),
  ]) {
    assert.notEqual(source, html)
    assert.deepEqual(await probe(source), { error: 'SHOW_SURFACE' })
  }
})

test('stale, synthetic or script-replaced choices are not new user demonstrations', async (t) => {
  const { html, open } = await recordingPage(t)
  for (const action of ['stale', 'synthetic', 'replaced', 'changed-caption', 'same-zone']) {
    const result = await open(html, async (page) => {
      const captured = page.evaluate(record, { sel: selectors, probe: false })
      await page.locator('[data-any2mcp-show="1"]').waitFor()
      const weight = page.locator('input'),
        zone = page.locator('select'),
        compute = page.locator('button')
      await weight.fill('500')
      if (action === 'synthetic') {
        await zone.selectOption({ value: 'East' })
        return captured
      }
      await zone.press('e')
      if (action === 'replaced') await zone.evaluate((el) => (el.value = 'West'))
      if (action === 'changed-caption')
        await zone.evaluate((el) => (el.options[4].textContent = 'Elsewhere'))
      await compute.click()
      if (action === 'stale' || action === 'same-zone') {
        await page.locator('output').click()
        await page.locator('[data-any2mcp-show="2"]').waitFor()
        await weight.fill('501')
        if (action === 'same-zone') {
          await zone.press('w')
          await weight.focus()
          await zone.press('e')
        }
        await compute.click()
      }
      return captured
    })
    assert.deepEqual(
      result,
      { error: action === 'same-zone' ? 'SHOW_REPEAT' : 'SHOW_ORDER' },
      action,
    )
  }
})

test(
  'the third answer must reproduce without earlier menu history',
  { timeout: 30000 },
  async (t) => {
    const app = await setup(t)
    app.page.html = app.page.html.replace(
      'fee.value = String(',
      "fee.value = String(Number(zone.value==='North' && fee.value==='360') + ",
    )
    await assert.rejects(showHeadless(app.url, demonstrate), /SHOW_HOLDOUT_FAILED/)
    assert.equal(app.requests.length, 4)
  },
)

test(
  'option values, titles, availability and order stay pinned across revisions and runtime edits',
  { timeout: 60000 },
  async (t) => {
    const app = await setup(t)
    app.page.html = app.page.html.replace(
      '</script>',
      `
    grams.oninput = () => {
      if (grams.value==='600') zone.options[4].textContent='Other'
    }
    zone.onchange = () => {
      if (grams.value==='601') zone.options[4].disabled=true
    }
    document.querySelector('button').addEventListener('click', () => {
      if (['600','601'].includes(grams.value)) throw Error('premature click')
      if (grams.value==='602') zone.options[1].value='New'
      if (grams.value==='603') zone.value='East'
    })
  </script>`,
    )
    const tool = learned({ name: 'shipping', ...(await showHeadless(app.url, demonstrate)) })
    for (const grams of ['600', '601', '602', '603'])
      await assert.rejects(quote(tool, grams, 'West'), /WIDGET_CHANGED/)
    const next = move(app.page.html)
    for (const [page, error] of [
      [next.replace('>South<', '>Other<'), /SHOW_IDENTITY_CHANGED/],
      [next.replace('value="South"', 'value="Other"'), /SHOW_IDENTITY_CHANGED/],
      [next.replace('value="South"', 'value="South" disabled'), /SHOW_SURFACE/],
      [
        next.replace(
          /(<option value="East">East<\/option>)(\s+)(<option value="West">West<\/option>)/,
          '$3$2$1',
        ),
        /SHOW_IDENTITY_CHANGED/,
      ],
      [next.replace('配送区域', '重量（克）'), /SHOW_IDENTITY_MISSING/],
    ]) {
      assert.notEqual(page, next)
      app.page.html = page
      await assert.rejects(relocateWidget(tool), error)
    }
  },
)

test(
  'two menus bind their own public codes even when captions differ from values',
  { timeout: 30000 },
  async (t) => {
    const app = await setup(t)
    app.page.html = app.page.html
      .replace(
        '<button type="button">',
        `<label>运输方式<select required id="method">
      <option value="" disabled selected>请选择方式</option>
      <option value="Ground">Road</option>
      <option value="Express">Air</option>
    </select></label><button type="button">`,
      )
      .replace(
        'rate[zone.value]',
        "rate[zone.value] + (document.querySelector('#method').value === 'Express' ? 80 : 0)",
      )
    const { origin, path, contract } = await showHeadless(app.url, async (page) => {
      for (const [i, [weight, region, method]] of [
        ['500', 'e', 'r'],
        ['501', 'w', 'a'],
        ['1250', 'n', 'r'],
      ].entries()) {
        await page.locator('[data-any2mcp-show="' + (i + 1) + '"]').waitFor()
        await page.locator('input').fill(weight)
        await page.locator('#zone').press(region)
        await page.locator('#method').press(method)
        await page.locator('button').click()
        await page.locator('output').click()
      }
    })
    assert.deepEqual(contract.route.fields, [0, 1, 2])
    const calculate = (field3) =>
      runWidget(origin, path, contract, { field1: '501', field2: 'South', field3 })
    assert.deepEqual(await calculate('Express'), { result: '680' })
    await assert.rejects(calculate('Air'), /WIDGET_NO_RESULT/)
    assert.doesNotMatch(JSON.stringify(contract), /Express|Air|Ground|Road|运输方式/)
  },
)
