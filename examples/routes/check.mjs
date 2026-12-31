import assert from 'node:assert/strict'
import { join } from 'node:path'
import { access, writeFile, readFile } from 'node:fs/promises'
import { answers } from './venue.mjs'
import { using } from '../walkthrough/support.mjs'
export async function check(app, show) {
  const { root } = app
  const verified = []
  await show(app, async (page) => {
    const shot = async (name) => {
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 870 })
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          'overflow at ' + width,
        )
      }
      const height = await page.evaluate(() => document.documentElement.scrollHeight)
      await page.setViewportSize({ width: 1280, height })
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({ path: join(root, name + '.png') })
    }
    await shot('start')
    await page.click('#find')
    await page.waitForSelector('#challenge:not([hidden]),#status[data-error=true]')
    assert.match(await page.innerText('#ambiguity'), /2 条流程/)
    assert.match(await page.innerText('#prompt'), /T50/)
    assert.ok(!(await page.innerText('#challenge')).includes('星空厅'))
    await assert.rejects(access(join(root, 'bundle')), { code: 'ENOENT' })
    await shot('question')
    await page.click('#supply')
    assert.equal(await page.inputValue('#key-2'), 'T50')
    assert.equal(await page.inputValue('#value-2'), '')
    assert.equal(await page.inputValue('#key-3'), 'T38')
    assert.equal(await page.inputValue('#key-4'), 'T49')
    await page.fill('#value-2', '星空厅')
    await page.click('#find')
    await page.waitForSelector('#done:not([hidden]),#status[data-error=true]', { timeout: 180000 })
    assert.ok(await page.isVisible('#done'), await page.innerText('#status'))
    assert.deepEqual(await page.locator('#path b').allTextContents(), [
      'tickets.csv',
      'sections.tsv',
      'halls.json',
    ])
    assert.equal(await page.innerText('#total'), '5 组验证通过')
    const run = async (key, value) => {
      await page.fill('#key', key)
      await page.click('#run')
      await page.waitForSelector('#answer:not([hidden]),#feedback[data-error=true]', {
        timeout: 60000,
      })
      assert.equal(await page.textContent('#answer'), value)
      if (value) verified.push(key)
    }
    await run(...answers[1])
    await shot('result')
    await run('T00', '')
    await run(...answers[2])
  })
  const cfg = JSON.parse(await readFile(join(root, 'bundle/mcp.json'), 'utf8')).mcpServers.any2mcp
  assert.ok(!cfg.args.includes(join(root, 'alternate.tsv')))
  await using(cfg, async ({ client, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['locate_hall'],
    )
    for (const [ticket, hall] of answers.slice(3)) {
      assert.deepEqual(await call('locate_hall', { ticket }), { hall })
      verified.push(ticket)
    }
  })
  const report = {
    candidates: 2,
    added: 'T50',
    discarded: 'alternate.tsv',
    pin: app.published.report.pin,
    verified,
  }
  await writeFile(join(root, 'checks.json'), JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  console.log(report)
}
