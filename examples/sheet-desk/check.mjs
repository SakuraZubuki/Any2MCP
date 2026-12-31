import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { using } from '../walkthrough/support.mjs'
import { writeStage } from './stage.mjs'

async function shot(page, root, name) {
  for (const width of [320, 390, 768, 950, 1280]) {
    await page.setViewportSize({ width, height: 900 })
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
  await page.screenshot({ path: join(root, name + '.png') })
}
const hash = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex')
const inputs = [
  { name: 'days', column: 'C' },
  { name: 'fixtures', column: 'B' },
  { name: 'rate', column: 'A' },
]
const outputs = [
  { name: 'cases', column: 'G' },
  { name: 'daily', column: 'E' },
  { name: 'total', column: 'F' },
]
export const during = (app) => async (page) => {
  const { root, info } = app
  assert.equal(info.demo, true)
  const file = join(root, 'stage.xlsx')
  const absent = async () => {
    assert.ok(!app.published)
    assert.ok(!(await readdir(root)).some((v) => v.startsWith('.lesson-') || v === 'bundle'))
    assert.equal(await hash(file), info.sourceDigest)
  }
  const learn = async () => {
    await page.check('#agree')
    await page.click('#learn')
    await page.waitForSelector('#ready:not([hidden]), #status.error', { timeout: 180000 })
  }
  assert.equal(await page.isEnabled('#learn'), false)
  assert.equal(await page.textContent('#digest'), info.sourceDigest)
  assert.equal(await page.locator('#columns .col').count(), 8)
  assert.equal(await page.locator('#rows tr').count(), 4)
  await page.check('#agree')
  await page.click('#add')
  assert.equal(await page.isChecked('#agree'), false)
  await page.click('#remove')
  await absent()
  await shot(page, root, 'before')
  await learn()
  assert.equal(await page.isVisible('#clarify'), true, await page.textContent('#status'))
  assert.match(await page.textContent('#matches'), /^2 /)
  assert.deepEqual(await page.locator('#choices code').allTextContents(), [
    'fixtures → A 或 B',
    'rate → A 或 B',
  ])
  assert.equal(await page.locator('#columns .maybe').count(), 2)
  await absent()
  await shot(page, root, 'ambiguous')
  await page.click('#extend')
  assert.equal(await page.isChecked('#agree'), false)
  assert.deepEqual(
    await page
      .locator('#rows tr td:last-child input')
      .evaluateAll((list) => list.map((i) => i.value)),
    info.cases,
  )
  const held = page.locator('#rows tr:last-child td:last-child input')
  await held.fill('4')
  await learn()
  assert.match(await page.textContent('#status'), /验收未通过/)
  await absent()
  await held.fill('3')
  await learn()
  assert.equal(await page.isVisible('#ready'), true, await page.textContent('#status'))
  const { proof } = app.published
  assert.deepEqual(proof.inputs, inputs)
  assert.deepEqual(proof.outputs, outputs)
  assert.equal(proof.training, 3)
  assert.equal(proof.heldOut, 1)
  assert.equal(await page.textContent('#pin'), proof.pin)
  assert.deepEqual(
    await page
      .locator('#columns .inactive')
      .evaluateAll((list) => list.map((v) => v.dataset.column)),
    ['D', 'H'],
  )
  const run = async (expected) => {
    await page.click('#run')
    await page.waitForSelector('#answer:not([hidden]),#runStatus.error', { timeout: 120000 })
    assert.equal(await page.isVisible('#answer'), true, await page.textContent('#runStatus'))
    assert.deepEqual(JSON.parse(await page.textContent('#raw')), expected)
  }
  await run({ cases: '6', daily: '1550', total: '9300' })
  await shot(page, root, 'after')
  await page.fill('#trial [data-key=fixtures]', '013')
  assert.equal(await page.isEnabled('#run'), false)
  assert.equal(await page.textContent('#raw'), '')
  await page.fill('#trial [data-key=fixtures]', '13')
  await page.fill('#trial [data-key=days]', '3')
  await page.fill('#trial [data-key=rate]', '80')
  await run({ cases: '3', daily: '1040', total: '3120' })
  assert.equal(await hash(file), info.sourceDigest)
}

export async function after(app) {
  const { root, published } = app
  const { proof, config } = published
  const { name, sourceDigest } = proof
  const saved = JSON.parse(await readFile(join(root, 'bundle/mcp.json'), 'utf8')).mcpServers.any2mcp
  assert.deepEqual(saved, config)
  assert.deepEqual(saved.args.filter((v) => v.startsWith('--allow-')).sort(), [
    '--allow-sheet',
    '--allow-sheet-tool',
  ])
  assert.equal(saved.args[saved.args.indexOf('--allow-sheet-tool') + 1], name)
  const manifest = await readFile(join(root, 'bundle/tools/stage_quote.json'), 'utf8')
  assert.doesNotMatch(manifest, /单灯日租|灯具数量|配送费|ROUNDUP|stage\.xlsx|"5184"/)
  const file = join(root, 'stage.xlsx')
  const backup = join(root, '.original.xlsx')
  await using(saved, async ({ client, request, call }) => {
    const list = await client.listTools()
    assert.deepEqual(
      list.tools.map((t) => t.name),
      ['stage_quote'],
    )
    assert.equal(list.tools[0].annotations?.readOnlyHint, true)
    const args = { days: '7', fixtures: '23', rate: '35' }
    const answer = { cases: '4', daily: '805', total: '5635' }
    assert.deepEqual(await call(name, args), answer)
    assert.deepEqual(await call(name, { days: '2', fixtures: '6', rate: '95' }), {
      cases: '1',
      daily: '570',
      total: '1140',
    })
    for (const extra of [
      { mileage: '12' },
      { days: '03' },
      { fixtures: '1000000' },
      { days: '999999', fixtures: '999999', rate: '999999' },
    ])
      assert.equal((await request(name, { ...args, ...extra })).isError, true)
    assert.equal(await hash(file), sourceDigest)
    // Only the generated demo is ever swapped. Its revision is also a valid
    // template but has eight lights per case, so the old grant must stop.
    await rename(file, backup)
    try {
      await writeStage(file, true)
      assert.notEqual(await hash(file), sourceDigest)
      assert.equal((await request(name, args)).isError, true)
      assert.ok((await app.ask(args)).error)
    } finally {
      await rename(backup, file)
    }
    assert.deepEqual(await call(name, args), answer)
  })
  assert.equal(await hash(file), sourceDigest)
  assert.ok(!(await readdir(root)).some((v) => v.startsWith('.lesson-')))
  const summary = {
    ...proof,
    ambiguousRefused: true,
    badHoldoutRefused: true,
    excludedColumns: ['D', 'H'],
    window: 2,
    afterRestart: 2,
    unknownInputRefused: true,
    invalidNumberRefused: true,
    overflowRefused: true,
    changedWorkbookRefused: true,
    restored: true,
  }
  await writeFile(join(root, 'checks.json'), JSON.stringify(summary, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  console.log(summary)
}
