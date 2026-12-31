import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { using } from '../walkthrough/support.mjs'
import { startSite } from './site.mjs'

async function shot(page, root, name) {
  for (const width of [320, 390, 768, 950, 1280]) {
    await page.setViewportSize({ width, height: 880 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow ' + width,
    )
  }
  await page.evaluate(async () => Promise.all(Array.from(document.images, (i) => i.decode())))
  const height = await page.evaluate(() =>
    Math.ceil(document.querySelector('main').getBoundingClientRect().height),
  )
  await page.setViewportSize({ width: 1280, height })
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: join(root, name + '.png') })
}
export const during = (app) => async (page) => {
  const { site, root } = app
  assert.equal(app.info.synthetic, true)
  assert.equal(await page.textContent('#url'), site.url)
  assert.equal(await page.isEnabled('#learn'), false)
  await page.click('#add')
  assert.equal(await page.isEnabled('#agree'), false)
  await page.click('#remove')
  await page.check('#agree')
  await shot(page, root, 'before')
  const held = page.locator('#rows tr:last-child input').last()
  assert.equal(await held.inputValue(), '25000')
  await held.fill('25001')
  assert.equal(await page.isChecked('#agree'), false)
  assert.equal(site.stats.reads, 0)
  const learn = async () => {
    await page.check('#agree')
    await page.click('#learn')
    await page.waitForSelector('#ready:not([hidden]), #status.error', { timeout: 150000 })
  }
  await learn()
  assert.match(await page.textContent('#status'), /验收未通过/)
  assert.equal(site.stats.reads, 1)
  assert.ok(!(await readdir(root)).includes('bundle'))
  await held.fill('25000')
  await learn()
  assert.equal(await page.isVisible('#ready'), true, await page.textContent('#status'))
  assert.equal(site.stats.reads, 2)
  const { proof } = app.published
  assert.deepEqual(proof.steps, [
    { fields: ['pictures'], button: 1 },
    { fields: ['fps'], button: 0 },
  ])
  assert.equal(proof.output, 1)
  assert.equal(proof.training, 3)
  assert.equal(proof.heldOut, 1)
  assert.equal(proof.candidates, 8)
  assert.deepEqual(proof.survivors, [2, 1, 1])
  assert.deepEqual(await page.locator('#stats strong').allTextContents(), ['8', '2', '1', '1'])
  assert.deepEqual(await page.locator('#route h3').allTextContents(), [
    '第 1 屏双帧曝光',
    '第 2 屏保留原长',
    '结果片长（毫秒）',
  ])
  assert.equal(await page.locator('#route img').count(), 3)
  assert.equal(await page.textContent('#digest'), proof.documentDigest)
  assert.equal(await page.textContent('#pin'), proof.pin)
  assert.equal(await page.textContent('#restart'), app.info.restart)
  const run = async () => {
    await page.click('#run')
    await page.waitForSelector('#answer:not([hidden]),#runStatus.error', { timeout: 75000 })
  }
  await run()
  assert.equal(await page.textContent('#value'), '37000', await page.textContent('#runStatus'))
  await shot(page, root, 'after')
  const fps = page.locator('[data-key=fps]')
  await fps.fill('60')
  assert.equal(await page.textContent('#value'), '')
  await run()
  assert.equal(await page.isVisible('#answer'), false)
  await fps.fill('30')
  await page.fill('[data-key=pictures]', '282')
  await run()
  assert.equal(await page.textContent('#value'), '18800')
  assert.equal(site.stats.rejected, 0)
  assert.equal(site.stats.reads, 5)
  assert.ok(!(await readdir(root)).some((name) => name.startsWith('.lesson-')))
}

export async function after(app) {
  const { proof, config } = app.published
  const { site, root } = app
  const saved = JSON.parse(await readFile(join(root, 'bundle/mcp.json'), 'utf8')).mcpServers.any2mcp
  assert.deepEqual(saved, config)
  assert.deepEqual(
    saved.args.filter((k) => k.startsWith('--allow-')),
    ['--allow-origin'],
  )
  assert.equal(saved.args[saved.args.indexOf('--allow-origin') + 1], new URL(site.url).origin)
  assert.equal((await readFile(join(root, 'restart.txt'), 'utf8')).trim(), app.info.restart)
  const manifest = await readFile(join(root, 'bundle/tools/clip_time.json'), 'utf8')
  assert.doesNotMatch(manifest, /双帧曝光|原画张数|保留原长|"4000"|"25000"|"expected"/)
  let copy = await startSite(site.port)
  try {
    await using(saved, async ({ client, request, call }) => {
      const list = await client.listTools()
      assert.deepEqual(
        list.tools.map((t) => t.name),
        ['clip_time'],
      )
      assert.equal(list.tools[0].annotations?.readOnlyHint, true)
      const args = { pictures: '168', fps: '24' }
      assert.deepEqual(await call(proof.name, args), { result: '14000' })
      assert.deepEqual(await call(proof.name, { pictures: '101', fps: '30' }), { result: '6733' })
      assert.equal((await request(proof.name, { ...args, step: '1' })).isError, true)
      assert.equal((await request(proof.name, { ...args, pictures: '0' })).isError, true)
      assert.equal(copy.stats.rejected, 0)
      await copy.close()
      copy = await startSite(site.port, true)
      assert.equal((await request(proof.name, args)).isError, true)
      assert.equal(copy.stats.reads, 1)
      await copy.close()
      copy = await startSite(site.port)
      assert.deepEqual(await call(proof.name, args), { result: '14000' })
    })
  } finally {
    await copy.close()
  }
  const summary = {
    ...proof,
    badHoldoutRefused: true,
    window: 2,
    afterRestart: 2,
    invalidInputRefused: true,
    unexpectedFieldRefused: true,
    changedPageRefused: true,
    restored: true,
    siteRestarted: true,
    port: site.port,
  }
  await writeFile(join(root, 'checks.json'), JSON.stringify(summary, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  })
  console.log(summary)
}
