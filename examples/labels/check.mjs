import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { using } from '../walkthrough/support.mjs'
import { data } from './store.mjs'
function expected(mode, [, raw, label]) {
  return mode === 'editor' ? label : mode === 'vim' ? raw.toUpperCase() : raw
}
async function layout(page) {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 850 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow at ' + width,
    )
  }
}
export const during = (app) => async (page) => {
  const { mode, values } = app.info
  await page.click('#add')
  assert.equal(await page.locator('#rows .entry').count(), 5)
  await page.click('#remove')
  assert.equal(await page.inputValue('#key-3'), 'D40')
  await page.fill('#key-1', 'A10')
  await page.click('#generate')
  await page.waitForSelector('#status[data-state=error]')
  await page.fill('#key-1', 'B20')
  await page.locator('#key-1').blur()
  await layout(page)
  const shot = (name) => page.screenshot({ path: join(app.root, name + '.png'), fullPage: true })
  await shot('before')
  await page.click('#generate')
  await page.waitForSelector('#ready:not([hidden]),#status[data-state=error]', { timeout: 360000 })
  assert.ok(await page.isVisible('#ready'), await page.innerText('#status'))
  assert.equal(await page.innerText('#count'), '4 组验证通过')
  assert.equal(await page.innerText('#pin'), app.published.report.pin)
  assert.doesNotMatch(await page.innerText('#proof'), /undefined|null/)
  const trial = async (row, success = true) => {
    await page.fill('#key', row[0])
    await page.click('#run')
    await page.waitForSelector('#answer:not([hidden]),#callStatus[data-state=error]', {
      timeout: 360000,
    })
    assert.equal(
      await page.textContent('#answer'),
      success ? expected(mode, row) : '',
      await page.innerText('#callStatus'),
    )
    assert.equal(await page.isVisible('#answer'), success)
  }
  const state = app.server?.state
  const prior = state?.counts.prior
  await trial(data[4])
  await shot('after')
  if (state) {
    assert.ok(prior > 0)
    state.changed = true
    await trial(data[4], false)
    assert.match(await page.innerText('#callStatus'), /不一致/)
    state.changed = false
    state.missing = true
    await trial(data[4], false)
    state.missing = false
    assert.equal(state.counts.prior, prior)
    assert.equal(state.counts.unexpected, 0)
  }
  await trial(data[5])
  await layout(page)
  assert.equal(values.name, app.published.name)
}
export async function after(app) {
  const { name, input, output, report } = app.published
  const { mode } = app.info
  const task = JSON.parse(await readFile(join(app.root, 'task.json'), 'utf8')).mcpServers
    .any2mcp_labels
  await using(task, async ({ client, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [name],
    )
    for (const row of data.slice(6))
      assert.deepEqual(await call(name, { [input]: row[0] }), { [output]: expected(mode, row) })
  })
  const summary = {
    name,
    mode,
    pin: report.pin,
    routes: app.info.sources.length,
    examples: 4,
    window: 2,
    afterRestart: 3,
    ...(app.server
      ? { mismatchRefused: true, missingRefused: true, requests: app.server.state.counts }
      : {}),
  }
  await writeFile(join(app.root, 'checks.json'), JSON.stringify(summary, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  })
  console.log(summary)
}
