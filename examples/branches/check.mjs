import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { using } from '../walkthrough/support.mjs'

async function layout(page) {
  for (const width of [320, 390, 768, 1060, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow ' + width,
    )
  }
}

export const during = (app) => async (page) => {
  assert.equal(app.info.demo, true)
  assert.ok(await page.isDisabled('#learn'))
  assert.ok((await app.train({ confirmed: false })).error)
  assert.deepEqual((await readdir(app.root)).sort(), ['inventory.csv', 'orders.ods'])
  await page.click('#add')
  await page.click('#add')
  assert.equal(await page.locator('.entry').count(), 6)
  assert.ok(await page.isDisabled('#add'))
  assert.equal(await page.inputValue('#r4c0'), 'LOT-C')
  await page.click('#remove')
  await page.click('#remove')
  assert.ok(await page.isDisabled('#remove'))
  assert.equal(await page.inputValue('#r3c1'), 'WO-04')
  await page.check('#consent')
  await page.fill('#r1c0', 'LOT-A')
  await page.click('#learn')
  await page.waitForSelector('#status[data-state=error]')
  assert.match(await page.innerText('#status'), /不能重复/)
  await page.fill('#r1c0', 'LOT-B')
  await page.locator('#r1c0').blur()
  await layout(page)
  const image = async (name) => {
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: join(app.root, name + '.png'), fullPage: true })
  }
  await image('before')
  await page.click('#learn')
  await page.waitForSelector('#ready:not([hidden]),#status[data-state=error]', { timeout: 360000 })
  assert.ok(await page.isVisible('#ready'), await page.innerText('#status'))
  assert.equal(await page.innerText('#pass'), '4 组验证通过')
  assert.equal(await page.innerText('#task'), 'material_balance')
  const diagram = await page.innerText('.flow')
  for (const text of [
    'inventory.csv',
    'orders.ods',
    'lot → onHand',
    'order → requested',
    'onHand − requested',
    '→ balance',
    'difference',
  ])
    assert.ok(diagram.includes(text), text)
  assert.doesNotMatch(diagram, /undefined|null/)
  assert.ok((await page.innerText('#pin')).includes(app.published.report.pin))
  const trial = async (a, b, expected) => {
    await page.fill('#key0', a)
    await page.fill('#key1', b)
    await page.click('#run')
    await page.waitForSelector('#answer:not([hidden]),#callStatus[data-state=error]', {
      timeout: 90000,
    })
    assert.equal(await page.isVisible('#answer'), !!expected, await page.innerText('#callStatus'))
    assert.deepEqual(await page.locator('#answer strong').allTextContents(), expected ?? [])
  }
  await trial('LOT-E', 'WO-05', ['108', '21', '87'])
  await layout(page)
  await image('after')
  await trial('LOT-A', 'missing')
  await trial('LOT-F', 'WO-06', ['22', '136', '-114'])
  await page.click('#review')
  assert.ok(await page.isDisabled('#name'))
  assert.ok(await page.isDisabled('#learn'))
}

export async function after(app) {
  const { name, report } = app.published
  const config = JSON.parse(await readFile(join(app.root, 'bundle/mcp.json'), 'utf8')).mcpServers
    .any2mcp
  assert.deepEqual(config, JSON.parse(JSON.stringify(app.published.config)))
  assert.doesNotMatch(JSON.stringify(report), /LOT-[A-Z]|WO-0\d/)
  assert.equal(report.discovery.graph.steps.length, 3)
  assert.equal(report.verification.passed, 4)
  await using(config, async ({ client, call }) => {
    const list = await client.listTools()
    assert.deepEqual(
      list.tools.map((t) => t.name),
      [name],
    )
    for (const [lot, order, onHand, requested, balance] of [
      ['LOT-H', 'WO-02', '53', '57', '-4'],
      ['LOT-G', 'WO-07', '99', '45', '54'],
      ['LOT-B', 'WO-08', '46', '26', '20'],
    ])
      assert.deepEqual(await call(name, { lot, order }), { onHand, requested, balance })
  })
  const summary = {
    name,
    pin: report.pin,
    examples: 4,
    steps: 3,
    window: 2,
    afterRestart: 3,
    missingRefused: true,
  }
  await writeFile(join(app.root, 'checks.json'), JSON.stringify(summary, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  console.log(summary)
}
