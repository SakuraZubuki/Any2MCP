import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { using } from '../walkthrough/support.mjs'

async function screen(page, app, name) {
  for (const width of [320, 390, 768, 1050, 1280]) {
    await page.setViewportSize({ width, height: 890 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow ' + width,
    )
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: join(app.root, name + '.png'), fullPage: true })
}

export const during = (app) => async (page) => {
  const unpublished = async () => {
    const files = await readdir(app.root)
    assert.ok(!files.includes('bundle') && !files.includes('blocked'))
    assert.ok(!files.some((f) => f.startsWith('.observation-')))
  }
  const read = async (file) => JSON.parse(await readFile(join(app.root, file), 'utf8'))
  const click = async (button, ok, error) => {
    await page.click('#' + button)
    await page.waitForSelector(ok + ',#' + error + '.error', { timeout: 360000 })
    assert.ok(await page.isVisible(ok), await page.textContent('#' + error))
  }
  assert.ok(await page.isDisabled('#compare'))
  assert.ok((await app.train({ step: 'compare', approved: false })).error)
  assert.ok((await app.train({ step: 'view', source: 1 })).error)
  assert.ok((await app.ask({ original: 'OLD-05', replacement: 'NEW-05' })).error)
  assert.ok(!(await readdir(app.root)).includes('catalog'))
  await page.check('#agree')
  await screen(page, app, 'before')
  await click('compare', '#observe:not([hidden])', 'firstStatus')
  assert.equal(await page.locator('.case:visible').count(), 2)
  assert.equal(await page.innerText('#count'), '2 种 · 尚未发布')
  assert.doesNotMatch(await page.innerText('#observe'), /136|193|176|166/)
  const policy = await read('policy.json')
  assert.equal(policy.scope, await page.textContent('#scope'))
  assert.equal(policy.rules.length, 7)
  assert.deepEqual(
    policy.rules.filter((r) => r.to === 'output.extra'),
    [{ from: 3, to: 'output.extra', field: 'result' }],
  )
  const lesson = await read('request.json')
  assert.ok(!lesson.observations && !lesson.policy)
  assert.equal(lesson.sources.length, 3)
  assert.ok(lesson.sources.slice(0, 2).every((s) => /^[0-9a-f]{64}$/.test(s.snapshot)))
  assert.notEqual(lesson.sources[0].snapshot, lesson.sources[1].snapshot)
  await assert.rejects(app.checkBlocked(), /DISCOVER_NO_MATCH/)
  await unpublished()
  await click('new', '#entry:not([hidden])', 'secondStatus')
  assert.deepEqual(await page.locator('#receipts strong').allTextContents(), ['¥176', '¥166'])
  await page.fill('#seen0', '176')
  await page.click('#old')
  await page.waitForSelector('#old[aria-pressed=true]')
  assert.equal(await page.inputValue('#seen0'), '')
  assert.equal(await page.inputValue('#seen1'), '')
  assert.deepEqual(await page.locator('#receipts strong').allTextContents(), ['¥136', '¥193'])
  await screen(page, app, 'ambiguous')
  await page.fill('#seen0', '136')
  await page.fill('#seen1', '166')
  await page.click('#apply')
  await page.waitForSelector('#secondStatus.error', { timeout: 90000 })
  assert.match(await page.innerText('#secondStatus'), /无法同时解释/)
  await unpublished()
  await page.fill('#seen1', '193')
  await click('apply', '#ready:not([hidden])', 'secondStatus')
  assert.equal(await page.innerText('#passed'), '4 组验证通过')
  assert.match(await page.textContent('#choice'), /含费价/)
  assert.equal(app.published.column, 3)
  assert.equal(app.published.source, 1)
  assert.ok((await app.train({ step: 'compare', approved: true })).error)
  assert.ok(!(await readdir(app.root)).some((f) => f.startsWith('.observation-')))
  await click('run', '#result:not([hidden])', 'lastStatus')
  assert.equal(await page.innerText('#amount'), '64')
  await screen(page, app, 'after')
  await page.fill('#original', 'OLD-99')
  assert.equal(await page.textContent('#amount'), '')
  await page.click('#run')
  await page.waitForSelector('#lastStatus.error', { timeout: 90000 })
  assert.ok(!(await page.isVisible('#result')))
  await page.fill('#original', 'OLD-06')
  await page.fill('#replacement', 'NEW-06')
  await click('run', '#result:not([hidden])', 'lastStatus')
  assert.equal(await page.innerText('#amount'), '-46')
}

export async function after(app) {
  const { name, report, config } = app.published
  const saved = JSON.parse(await readFile(join(app.root, 'bundle/mcp.json'), 'utf8')).mcpServers
    .any2mcp
  assert.deepEqual(saved, JSON.parse(JSON.stringify(config)))
  assert.doesNotMatch(JSON.stringify(report), /OLD-0|NEW-0|"136"|"193"|"values":/)
  await using(saved, async ({ client, request, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [name],
    )
    for (const [original, replacement, extra] of [
      ['OLD-01', 'NEW-05', '116'],
      ['OLD-05', 'NEW-03', '118'],
      ['OLD-06', 'NEW-02', '-105'],
    ])
      assert.deepEqual(await call(name, { original, replacement }), { extra })
    const bad = await request(name, { original: 'OLD-05', replacement: 'NEW-05', column: '2' })
    assert.equal(bad.isError, true)
  })
  const summary = {
    name,
    pin: report.pin,
    candidates: 2,
    observedRows: 2,
    examples: report.verification.passed,
    rules: report.discovery.flow.rules,
    blockedFlow: true,
    wrongObservationRefused: true,
    missingRefused: true,
    unexpectedFieldRefused: true,
    window: 2,
    afterRestart: 3,
  }
  await writeFile(join(app.root, 'checks.json'), JSON.stringify(summary, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  console.log(summary)
}
