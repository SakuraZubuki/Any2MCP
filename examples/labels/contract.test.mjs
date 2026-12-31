import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile, readdir, readFile } from 'node:fs/promises'
import { session } from './session.mjs'
import { withDesk } from './desk.mjs'
import { using } from '../walkthrough/support.mjs'

test('a custom input can be corrected after a failed holdout, then published once without exporting the examples', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-custom-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'birds.csv')
  const out = join(root, 'user')
  const names = ['知更鸟', '啄木鸟', '蓝鹊', '喜鹊', '丹顶鹤', '麻雀']
  await writeFile(file, '物种,编号\n' + names.map((v, i) => v + ',P0' + i).join('\n') + '\n')
  await assert.rejects(session({ out, file, check: true }), /LABELS_OPTIONS/)
  const app = await session({ file, out })
  t.after(() => app.close())
  assert.equal(app.server, undefined)
  assert.equal(app.info.values, undefined)
  await assert.rejects(app.train({ file: 'stock.csv', name: 'bird', rows: [] }), /LESSON_FIELDS/)
  await withDesk(app, async (page) => {
    for (const [id, value] of Object.entries({ name: 'bird', input: 'id', output: 'species' }))
      await page.fill('#' + id, value)
    for (let i = 0; i < 4; i++) {
      await page.fill('#key-' + i, 'P0' + i)
      await page.fill('#value-' + i, i === 3 ? '画眉' : names[i])
    }
    await page.click('#generate')
    await page.waitForSelector('#status[data-state=error]')
    assert.match(await page.innerText('#status'), /验收/)
    assert.deepEqual(await readdir(out), [])
    await page.fill('#value-3', names[3])
    await page.click('#generate')
    await page.waitForSelector('#ready:not([hidden]),#status[data-state=error]')
    assert.equal(await page.innerText('#signature'), 'bird(id) → species')
    await page.fill('#key', 'P04')
    await page.click('#run')
    await page.waitForSelector('#answer:not([hidden]),#callStatus[data-state=error]')
    assert.equal(await page.textContent('#answer'), names[4])
  })
  await assert.rejects(app.train({}), /LABELS_PUBLISHED/)
  assert.deepEqual((await readdir(out)).sort(), ['bundle', 'task.json'])
  const config = JSON.parse(await readFile(join(out, 'task.json'), 'utf8')).mcpServers
    .any2mcp_labels
  assert.equal(config.args.includes(file), true)
  await using(config, async ({ client, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['bird'],
    )
    assert.deepEqual(await call('bird', { id: 'P05' }), { species: names[5] })
  })
})
