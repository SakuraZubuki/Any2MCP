import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { using } from '../walkthrough/support.mjs'

const name = 'poster_cut'
const parameters = [
  { alias: 'rim', name: 'hem', type: 'int' },
  { alias: 'high', name: 'height', type: 'int' },
  { alias: 'base', name: 'width', type: 'int' },
]
const fields = [
  { alias: 'across', key: 'cut_width', type: 'int' },
  { alias: 'drop', key: 'cut_height', type: 'int' },
]
async function screenshot(page, root, file) {
  for (const width of [320, 390, 768, 950, 1280]) {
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
  assert.equal(app.info.synthetic, true)
  const absent = async () => {
    assert.ok(!app.published)
    assert.deepEqual(
      await readdir(app.root).then((files) =>
        files.filter((v) => v === 'bundle' || v.startsWith('.lesson-')),
      ),
      [],
    )
  }
  const learn = async () => {
    await page.check('#agree')
    await page.click('#learn')
    await page.waitForSelector('#ready:not([hidden]), #status.error', { timeout: 160000 })
  }
  const invoke = async () => {
    await page.click('#run')
    await page.waitForSelector('#answer:not([hidden]), #runStatus.error', { timeout: 60000 })
  }
  assert.deepEqual(await page.locator('#methods code').allTextContents(), [
    'full_margin',
    'compact_margin',
  ])
  assert.equal(await page.textContent('#digest'), app.info.sourceDigest)
  assert.equal(await page.textContent('#source'), app.info.source)
  assert.equal(await page.isEnabled('#learn'), false)
  await page.click('#review summary')
  assert.ok(await page.isVisible('#source'))
  await page.click('#review summary')
  await page.check('#agree')
  await page.uncheck('#methods input[value=compact_margin]')
  assert.equal(await page.isChecked('#agree'), false)
  await page.check('#methods input[value=compact_margin]')
  await page.click('#add')
  assert.equal(await page.locator('#rows tr').count(), 5)
  assert.equal(await page.isEnabled('#agree'), false)
  await page.click('#remove')
  await absent()
  await screenshot(page, app.root, 'before')
  await learn()
  assert.match(await page.textContent('#status'), /多种算法/)
  assert.equal(await page.isVisible('#clarify'), true)
  await absent()
  await screenshot(page, app.root, 'ambiguous')
  await page.click('#supplement')
  assert.equal(await page.locator('#rows tr').count(), 5)
  assert.equal(await page.isChecked('#agree'), false)
  const held = page.locator('#rows tr:last-child input').last()
  assert.equal(await held.inputValue(), '388')
  await held.fill('387')
  await learn()
  assert.match(await page.textContent('#status'), /验收未通过/)
  await absent()
  await held.fill('388')
  await learn()
  assert.equal(await page.isVisible('#ready'), true, await page.textContent('#status'))
  assert.equal(await page.textContent('#method'), 'full_margin')
  assert.deepEqual(app.published.parameters, parameters)
  assert.deepEqual(app.published.fields, fields)
  assert.equal(app.published.candidates, 12)
  assert.equal(app.published.name, name)
  assert.equal(await page.textContent('#pin'), app.published.pin)
  assert.deepEqual(await page.locator('#inputs .mapping').allTextContents(), [
    'rim→1. hem',
    'high→2. height',
    'base→3. width',
  ])
  assert.deepEqual(await page.locator('#outputs .mapping').allTextContents(), [
    'cut_width→across',
    'cut_height→drop',
  ])
  await invoke()
  assert.deepEqual(JSON.parse(await page.textContent('#raw')), { across: '320', drop: '442' })
  await screenshot(page, app.root, 'after')
  const rim = page.locator('#trial [data-key=rim]')
  await rim.fill('020')
  assert.equal(await page.textContent('#raw'), '')
  await invoke()
  assert.equal(await page.isVisible('#answer'), false)
  await rim.fill('14')
  await invoke()
  assert.deepEqual(JSON.parse(await page.textContent('#raw')), { across: '308', drop: '430' })
}
export async function after(app) {
  const { published, root, info } = app
  const { pin, method, candidates, training, heldOut } = published
  const config = JSON.parse(await readFile(join(root, 'bundle/mcp.json'), 'utf8')).mcpServers
    .any2mcp
  assert.deepEqual(config, published.config)
  assert.deepEqual(config.args.filter((v) => v.startsWith('--allow-')).sort(), [
    '--allow-function',
    '--allow-python',
  ])
  const manifest = JSON.parse(await readFile(join(root, 'bundle/tools', name + '.json'), 'utf8'))
  assert.equal(manifest.contract.sourceDigest, info.sourceDigest)
  assert.equal(manifest.contract.result, 'record')
  assert.deepEqual(manifest.contract.reviewed, ['compact_margin', 'full_margin'])
  assert.equal(manifest.contract.replayed, 1)
  assert.doesNotMatch(JSON.stringify(manifest), /"examples":|"offcut"|"388"|poster\.py/)
  assert.ok(!(await readdir(root)).some((v) => v.startsWith('.lesson-')))
  await using(config, async ({ client, call, request }) => {
    const list = await client.listTools()
    assert.deepEqual(
      list.tools.map((t) => t.name),
      [name],
    )
    assert.equal(list.tools[0].annotations?.readOnlyHint, true)
    const args = { base: '310', high: '395', rim: '16' }
    assert.deepEqual(await call(name, args), { across: '342', drop: '439' })
    assert.deepEqual(await call(name, { base: '455', high: '247', rim: '7' }), {
      across: '469',
      drop: '273',
    })
    assert.equal((await request(name, { ...args, method: 'compact_margin' })).isError, true)
    assert.equal((await request(name, { ...args, rim: '1000000' })).isError, true)
    // Only modify the private copy of the bundled synthetic fixture.
    const module = join(root, 'poster.py')
    const source = await readFile(module, 'utf8')
    assert.equal(source, info.source)
    await writeFile(module, source + '\n# Updated synthetic module.\n')
    try {
      assert.equal((await request(name, args)).isError, true)
      assert.ok((await app.ask(args)).error)
    } finally {
      await writeFile(module, source)
    }
    assert.deepEqual(await call(name, args), { across: '342', drop: '439' })
  })
  const summary = {
    name,
    method,
    pin,
    sourceDigest: info.sourceDigest,
    candidates,
    parameters,
    fields,
    training,
    heldOut,
    replayed: manifest.contract.replayed,
    window: 2,
    afterRestart: 2,
    ambiguityRefused: true,
    badHoldoutRefused: true,
    invalidInputRefused: true,
    unexpectedFieldRefused: true,
    changedProgramRefused: true,
    restored: true,
  }
  await writeFile(join(root, 'checks.json'), JSON.stringify(summary, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  console.log(summary)
}
