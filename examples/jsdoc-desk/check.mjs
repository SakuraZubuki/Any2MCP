import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { using } from '../walkthrough/support.mjs'

async function screenshot(page, root, file) {
  for (const width of [320, 390, 768, 965, 1280]) {
    await page.setViewportSize({ width, height: 880 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow ' + width,
    )
  }
  const height = await page.evaluate(() =>
    Math.ceil(document.querySelector('main').getBoundingClientRect().height),
  )
  await page.setViewportSize({ width: 1280, height })
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: join(root, file + '.png') })
}
export const during = (app) => async (page) => {
  const { info, root } = app
  assert.equal(info.bundled, true)
  const group = info.groups[0]
  assert.equal(group.method, 'kebabCase')
  assert.deepEqual(group.lines, [14400, 14403, 14406])
  assert.deepEqual(group.answerLines, [14401, 14404, 14407])
  assert.equal(await page.textContent('#digest'), info.sourceDigest)
  assert.equal(await page.locator('#methods button').count(), 6)
  assert.equal(await page.isEnabled('#learn'), false)
  const answer = '#expected input'
  const arg = '#checks [data-key=arg1]'
  const initial = {
    name: 'js_case',
    approved: true,
    group: group.id,
    sourceDigest: info.sourceDigest,
    args: ['Red Bag'],
    expected: 'red-bag',
  }
  for (const edit of [
    { approved: false },
    { sourceDigest: '0'.repeat(64) },
    { group: 'unknown' },
    { args: ['Foo Bar'] },
  ]) {
    assert.ok((await app.train({ ...initial, ...edit })).error)
  }
  const absent = async () => {
    assert.ok(!app.published)
    assert.ok((await readdir(root)).every((name) => name === 'before.png'))
  }
  await absent()
  await page.fill(answer, 'red-bag')
  await page.check('#agree')
  await page.click('[data-method=camelCase]')
  assert.equal(await page.isChecked('#agree'), false)
  assert.equal(await page.inputValue(answer), '')
  assert.match(await page.textContent('#examples'), /L14238/)
  await page.click('[data-method=kebabCase]')
  assert.equal(await page.inputValue(arg), 'Red Bag')
  assert.deepEqual(await page.locator('.piece span').allTextContents(), [
    'L14400',
    'L14401',
    'L14403',
    'L14404',
    'L14406',
    'L14407',
  ])
  assert.deepEqual(
    await page.locator('.piece code').allTextContents(),
    group.rows.flatMap((row) => [JSON.stringify(row.args[0]), JSON.stringify(row.expected)]),
  )
  assert.equal(await page.locator('#examples input').count(), 0)
  await screenshot(page, root, 'before')
  const verify = async (value) => {
    await page.fill(answer, value)
    await page.check('#agree')
    await page.click('#learn')
    await page.waitForSelector('#ready:not([hidden]), #status.error', { timeout: 90000 })
  }
  await verify('red_bag')
  assert.match(await page.textContent('#status'), /独立验收未通过/)
  assert.equal(await page.isChecked('#agree'), false)
  assert.equal(await page.textContent('#badge'), '未发布')
  await absent()
  await screenshot(page, root, 'refused')
  await verify('red-bag')
  assert.equal(await page.isVisible('#ready'), true, await page.textContent('#status'))
  assert.deepEqual(app.published.proof.lines, group.lines)
  assert.equal(await page.textContent('#pin'), app.published.proof.pin)
  assert.equal(await page.isEnabled('[data-method=snakeCase]'), false)
  const run = async (expected) => {
    await page.click('#run')
    await page.waitForSelector('#answer:not([hidden]), #runStatus.error', { timeout: 90000 })
    assert.equal(await page.textContent('#value'), expected, await page.textContent('#runStatus'))
  }
  await run('spring-festival')
  await screenshot(page, root, 'after')
  await page.fill('#trial input', 'North_Shore')
  assert.equal(await page.textContent('#value'), '')
  await run('north-shore')
  assert.ok((await app.train(initial)).error)
  assert.ok(!(await readdir(root)).some((f) => f.startsWith('.lesson-')))
}

export async function after(app) {
  const { root, info, published } = app
  const { proof, config } = published
  const { name } = proof
  const manifest = await readFile(join(root, 'bundle/tools/js_case.json'), 'utf8')
  assert.doesNotMatch(manifest, /Red Bag|red-bag|Foo Bar|foo-bar|lodash\.js|"expected"|"rows"/)
  const c = JSON.parse(manifest).contract
  assert.equal(c.sourceDigest, info.sourceDigest)
  assert.equal(c.method, 'kebabCase')
  assert.equal(c.training, 3)
  assert.equal(c.heldOut, 1)
  assert.deepEqual(c.lines, info.groups[0].lines)
  assert.deepEqual(c.answerLines, info.groups[0].answerLines)
  const saved = JSON.parse(await readFile(join(root, 'bundle/mcp.json'), 'utf8')).mcpServers.any2mcp
  assert.deepEqual(saved, config)
  assert.deepEqual(saved.args.filter((v) => v.startsWith('--allow-')).sort(), [
    '--allow-export',
    '--allow-jsdoc',
  ])
  assert.equal(saved.args[saved.args.indexOf('--allow-export') + 1], 'kebabCase')
  await using(saved, async ({ client, request, call }) => {
    const list = await client.listTools()
    assert.deepEqual(
      list.tools.map((t) => t.name),
      ['js_case'],
    )
    assert.equal(list.tools[0].annotations?.readOnlyHint, true)
    assert.deepEqual(await call(name, { arg1: 'WestCoast' }), { result: 'west-coast' })
    assert.deepEqual(await call(name, { arg1: '__NIGHT TRAIN__' }), { result: 'night-train' })
    assert.equal((await request(name, { arg1: 'field', method: 'snakeCase' })).isError, true)
    assert.equal((await request(name, { arg1: '' })).isError, true)
    assert.equal((await request(name, { arg1: 'a'.repeat(1025) })).isError, true)
  })
  const summary = {
    ...proof,
    sourceDigest: info.sourceDigest,
    answerLines: c.answerLines,
    blocks: info.blocks,
    parsed: info.examples,
    displayedGroups: info.groups.length,
    window: 2,
    afterRestart: 2,
    badHoldoutRefused: true,
    duplicateRefused: true,
    wrongDigestRefused: true,
    unexpectedFieldRefused: true,
    invalidInputRefused: true,
  }
  await writeFile(join(root, 'checks.json'), JSON.stringify(summary, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  })
  console.log(summary)
}
