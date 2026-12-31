import assert from 'node:assert/strict'
import { withTrial } from '../trial/app.mjs'
import { store } from './store.mjs'

export async function checkTrial(service, gateway) {
  const examples = { price_gap: { left: 'P12', right: 'P10' } }
  async function run(page, delta) {
    await page.click('#run')
    await page.waitForSelector('#status[data-state="success"],#status[data-state="error"]', {
      timeout: 125000,
    })
    assert.equal(
      await page.getAttribute('#status', 'data-state'),
      delta ? 'success' : 'error',
      await page.innerText('#status'),
    )
    if (delta) assert.equal(await page.innerText('#answer-delta'), delta)
    else assert.equal(await page.innerText('#answers'), '')
  }
  await withTrial(service, { headless: true, examples }, async (page) => {
    assert.equal(await page.locator('#task option').count(), 1)
    await run(page, '4190')
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    await page.fill('#field-left', 'P00')
    assert.equal(await page.innerText('#answers'), '')
    await run(page)
    await page.fill('#field-left', 'P10')
    await page.fill('#field-right', 'P12')
    await run(page, '-4190')
  })
  const app = await store(Number(service.args[2]))
  try {
    await withTrial(gateway, { headless: true }, async (page) => {
      assert.equal(await page.locator('#task option').count(), 3)
      for (const name of ['page_view', 'sheet_view', 'api_view']) {
        await page.selectOption('#task', name)
        assert.equal(await page.innerText('#answers'), '')
        await page.fill('#field-left', 'P07')
        await page.fill('#field-right', 'P09')
        await run(page, '0')
      }
    })
    assert.ok(app.state.requests.list > 0 && app.state.requests.table > 0)
    assert.equal(app.state.requests.other, 0)
  } finally {
    app.close()
  }
  console.log('Trial passed for the joint task, missing row, recovery and each separate task.')
}
