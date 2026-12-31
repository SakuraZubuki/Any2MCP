import assert from 'node:assert/strict'
import { readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { using } from '../walkthrough/support.mjs'

const expected = ({ width, height }) => String(Number(width) * Number(height))
async function screenshot(page, root, name) {
  for (const width of [320, 390, 768, 930, 1280]) {
    await page.setViewportSize({ width, height: 880 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow ' + width,
    )
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: join(root, name + '.png'), fullPage: true })
}
async function wait(page, selector, status) {
  await page.waitForSelector(selector + ', #' + status + '.error', { timeout: 140000 })
  assert.equal(
    await page.isVisible('#' + status + '.error'),
    false,
    await page.innerText('#' + status),
  )
}

export const during = (app) => async (page) => {
  const rows = app.records
  assert.equal(await page.locator('#gallery img').count(), 8)
  assert.equal(await page.textContent('#digest'), app.info.sourceDigest)
  assert.deepEqual(await page.locator('#readers code').allTextContents(), app.info.readers)
  await page.evaluate(async () =>
    Promise.all([...document.querySelectorAll('img[src]')].map((img) => img.decode())),
  )
  assert.deepEqual(
    await page
      .locator('#gallery img')
      .evaluateAll((list) => list.map((img) => [img.naturalWidth, img.naturalHeight])),
    rows.map((r) => [Number(r.width), Number(r.height)]),
  )
  assert.equal(await page.isEnabled('#learn'), false)
  await page.click('#add')
  assert.equal(await page.locator('#rows .row').count(), 5)
  await page.click('#remove')
  assert.equal(await page.locator('#rows .row').count(), 4)
  const inputs = page.locator('.answer')
  for (const [i, row] of rows.slice(0, 4).entries()) {
    await page.locator('#gallery button').nth(i).click()
    assert.equal(await page.textContent('#picked'), row.image)
    assert.equal(await page.textContent('#pixels'), expected(row))
    await inputs.nth(i).fill(expected(row))
  }
  assert.equal(await page.isEnabled('#learn'), false)
  await page.check('#agree')
  await screenshot(page, app.root, 'before')
  await inputs.nth(3).fill(rows[3].width)
  await page.click('#learn')
  await page.waitForSelector('#status.error', { timeout: 140000 })
  assert.match(await page.innerText('#status'), /验收未通过/)
  assert.ok(!(await readdir(app.root)).includes('bundle'))
  await inputs.nth(3).fill(expected(rows[3]))
  await page.click('#learn')
  await wait(page, '#ready:not([hidden])', 'status')
  assert.equal(app.published.field, 'pixels')
  assert.equal(await page.textContent('#pin'), app.published.pin)
  assert.equal(await page.inputValue('#target'), rows[4].image)
  await page.click('#run')
  await wait(page, '#answer:not([hidden])', 'runStatus')
  assert.equal(await page.textContent('#output'), expected(rows[4]))
  await screenshot(page, app.root, 'after')
  await page.locator('#gallery button').nth(5).click()
  assert.equal(await page.inputValue('#target'), rows[5].image)
  assert.equal(await page.textContent('#output'), '')
  await page.click('#run')
  await wait(page, '#answer:not([hidden])', 'runStatus')
  assert.equal(await page.textContent('#output'), expected(rows[5]))
  assert.ok((await app.ask({ image: 'missing' })).error)
  assert.ok(!(await readdir(app.root)).some((v) => v.startsWith('.lesson-')))
}

export async function after(app) {
  const { root, records, info, published } = app
  const { pin, report, name } = published
  const config = JSON.parse(await readFile(join(root, 'bundle/mcp.json'), 'utf8')).mcpServers
    .any2mcp
  assert.deepEqual(config, published.config)
  assert.equal(report.sourceDigest, info.sourceDigest)
  assert.equal(report.training, 3)
  assert.equal(report.heldOut, 1)
  assert.deepEqual(report.fields, [{ alias: 'amount', field: 'pixels' }])
  const permissions = config.args.filter((arg) => arg.startsWith('--allow-'))
  assert.deepEqual(
    permissions.sort(),
    ['--allow-images', ...info.readers.map(() => '--allow-reader')].sort(),
  )
  await using(config, async ({ client, call, request }) => {
    const list = await client.listTools()
    assert.deepEqual(
      list.tools.map((tool) => tool.name),
      [name],
    )
    assert.equal(list.tools[0].annotations?.readOnlyHint, true)
    for (const row of records.slice(6)) {
      assert.deepEqual(await call(name, { image: row.image }), { amount: expected(row) })
    }
    for (const args of [{ image: 'missing' }, { image: 'label1', path: 'label1.png' }])
      assert.equal((await request(name, args)).isError, true)
    // Swap two synthetic images. They still form a valid collection, but the
    // image identifiers now refer to different content.
    const first = join(root, records[6].file)
    const second = join(root, records[7].file)
    const saved = join(root, '.check-original.png')
    async function swap() {
      await rename(first, saved)
      await rename(second, first)
      await rename(saved, second)
    }
    await swap()
    try {
      assert.ok((await app.ask({ image: records[7].image })).error)
      assert.equal((await request(name, { image: records[7].image })).isError, true)
      assert.equal((await request(name, { image: records[0].image })).isError, true)
    } finally {
      await swap()
    }
    assert.deepEqual(await call(name, { image: records[7].image }), {
      amount: expected(records[7]),
    })
  })
  const summary = {
    name,
    pin,
    sourceDigest: info.sourceDigest,
    readers: info.readers,
    fields: report.fields,
    images: records.length,
    training: report.training,
    heldOut: report.heldOut,
    badHoldoutRefused: true,
    window: 2,
    afterRestart: 2,
    missingRefused: true,
    unexpectedFieldRefused: true,
    changedImageRefused: true,
    restored: true,
  }
  await writeFile(join(root, 'checks.json'), JSON.stringify(summary, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  console.log(summary)
}
