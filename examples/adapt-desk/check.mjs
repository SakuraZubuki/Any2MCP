import assert from 'node:assert/strict'
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { using } from '../walkthrough/support.mjs'
import { samples } from './samples.mjs'

const mappings = { csv: [1, 2, 3], sqlite: [3, 4, 1], xlsx: [3, 2, 4] }
async function replace(app, i, action) {
  // Only the generated shows are touched. Swap in a second, valid table whose
  // sole difference is the running time of SKY-08, absent from all examples.
  assert.equal(app.info.demo, true)
  const temp = await mkdtemp(join(app.root, '.replace-'))
  const file = app.files[i],
    backup = join(temp, 'original')
  try {
    const files = await samples(temp, app.load, true)
    assert.equal(files.length, app.files.length)
    await rename(file, backup)
    try {
      await rename(files[i], file)
      await action()
    } finally {
      await rename(backup, file)
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function capture(page, root, file) {
  for (const width of [320, 390, 768, 960, 1280]) {
    await page.setViewportSize({ width, height: 850 })
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      'overflow at ' + width,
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
  const click = (id) => page.locator('#' + id).click()
  const ready = async (selector) => {
    await page
      .locator(selector + ', #notice.error')
      .first()
      .waitFor()
    assert.equal(await page.locator('#notice.error').count(), 0, await page.textContent('#notice'))
  }
  const preview = async () => {
    await click('preview')
    await ready('#approve:visible')
    assert.ok(await page.isDisabled('#publish'))
    assert.ok(!(await page.isChecked('#approve')))
  }
  const publish = async () => {
    await page.check('#approve')
    await click('publish')
  }
  const query = async (value, expected) => {
    await page.fill('#query', value)
    await click('call')
    if (expected) {
      await ready('#answer strong')
      assert.deepEqual(await page.locator('#answer strong').allTextContents(), expected)
    } else {
      await page.waitForSelector('#notice.error')
      assert.equal(await page.textContent('#answer'), '')
    }
  }
  const noBundle = () => assert.rejects(lstat(join(app.root, 'bundle')), { code: 'ENOENT' })
  await capture(page, app.root, 'before')
  await click('more')
  assert.equal(await page.isDisabled('#preview'), true)
  await click('less')
  await click('add')
  assert.equal(await page.isDisabled('#preview'), true)
  await click('drop')
  await preview()
  await page.check('#approve')
  await page.locator('input.hold').last().fill('36')
  assert.ok(await page.isHidden('#gate'))
  await preview()
  await publish()
  await page.waitForSelector('#notice.error')
  assert.match(await page.textContent('#notice'), /验收/)
  await noBundle()
  await page.locator('input.hold').last().fill('35')
  await preview()
  await replace(app, 0, async () => {
    await publish()
    await page.waitForSelector('#notice.error')
    assert.match(await page.textContent('#notice'), /旧预览作废/)
    await noBundle()
  })
  for (const i of app.files.keys()) {
    if (i) await page.locator('#files button').nth(i).click()
    assert.ok(await page.isHidden('#done'))
    assert.equal(await page.textContent('#answer'), '')
    await preview()
    if (i === 1) {
      assert.match(await page.textContent('#diff'), /示范相同/)
      await capture(page, app.root, 'preview')
    }
    await publish()
    await ready('#call:visible')
    assert.ok(!(await page.isEditable('#name')))
    const item = app.saved.get(i)
    assert.deepEqual(item.positions, mappings[item.format])
    assert.equal(item.passed, 4)
    assert.deepEqual(await page.locator('#map code').allTextContents(), ['show', 'hall', 'minutes'])
    await query('SKY-05', ['银河厅', '48'])
    if (i === 0) await query('SKY-99')
  }
  await capture(page, app.root, 'after')
  await page.locator('#files button').first().click()
  assert.equal(await page.textContent('#answer'), '')
  await query('SKY-06', ['星云厅', '32'])
}

export async function after(app) {
  const items = [...app.saved.values()]
  assert.ok(items.length >= 2)
  assert.equal(items.length, app.files.length)
  assert.equal(new Set(items.map((x) => x.lessonDigest)).size, 1)
  for (const field of ['pin', 'runtimePin', 'sourceDigest'])
    assert.equal(new Set(items.map((x) => x[field])).size, items.length)
  for (const item of items) {
    const { name, index, bundle } = item
    const config = await app.transport(item)
    const report = await readFile(join(app.root, bundle, 'report.json'), 'utf8')
    assert.doesNotMatch(report, /SKY-0[1-8]|银河厅|星云厅/)
    await using(config, async ({ client, call, request }) => {
      const { tools } = await client.listTools()
      assert.deepEqual(
        tools.map((t) => t.name),
        [name],
      )
      assert.deepEqual(Object.keys(tools[0].inputSchema.properties), ['show'])
      assert.deepEqual(await call(name, { show: 'SKY-07' }), { hall: '极光厅', minutes: '16' })
      assert.equal((await request(name, { key: 'SKY-08' })).isError, true)
      assert.equal((await request(name, { show: 'SKY-08', other: '1' })).isError, true)
      await replace(app, index, async () => {
        const denied = await request(name, { show: 'SKY-08' })
        assert.equal(denied.isError, true)
        assert.equal(denied.structuredContent, undefined)
      })
      assert.deepEqual(await call(name, { show: 'SKY-08' }), { hall: '月球厅', minutes: '27' })
    })
  }
  const summary = {
    name: items[0].name,
    lessonDigest: items[0].lessonDigest,
    rejected: {
      wrongHoldout: true,
      stalePreview: true,
      missingKey: true,
      wrongField: true,
      extraField: true,
      liveReplacement: true,
    },
    versions: items.map(({ bundle, format, pin, runtimePin, sourceDigest, positions, passed }) => ({
      bundle,
      format,
      pin,
      runtimePin,
      sourceDigest,
      positions,
      passed,
      afterRestart: 2,
    })),
  }
  await writeFile(join(app.root, 'checks.json'), JSON.stringify(summary, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  })
  console.log('验收通过', items.map((x) => x.format).join(' / '))
}
