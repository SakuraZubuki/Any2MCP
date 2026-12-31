import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, access, writeFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { workspace, show } from './window.mjs'
import { using } from '../walkthrough/support.mjs'

const route = (name) => resolve('examples/routes', name)
async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-routes-ui-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
test('two custom files in reverse order, real MCP, no demo answers, no unapproved browser arguments', async (t) => {
  const root = await folder(t)
  const file = [route('sections.tsv'), route('tickets.csv')],
    out = join(root, 'user')
  await assert.rejects(workspace({ out, file, check: true }), /ROUTE_OPTIONS/)
  const app = await workspace({ out, file })
  assert.equal(app.info.initial, undefined)
  assert.equal(app.info.suggest, false)
  assert.equal(app.info.demo, false)
  const rows = [
    ['T16', 'H42'],
    ['T27', 'H32'],
    ['T38', 'H27'],
    ['T49', 'H08'],
  ].map(([key, value]) => ({ key, value }))
  const draft = { name: 'room', input: 'code', output: 'id', rows }
  await assert.rejects(app.train({ ...draft, sources: [] }), /DISCOVER_FIELDS/)
  await show(app, async (page) => {
    assert.equal(await page.inputValue('#key-0'), '')
    for (const k of ['name', 'input', 'output']) await page.fill('#' + k, draft[k])
    for (const [i, row] of rows.entries())
      for (const k of ['key', 'value']) await page.fill('#' + k + '-' + i, row[k])
    await page.click('#find')
    await page.waitForSelector('#done:not([hidden]),#status[data-error=true]', { timeout: 60000 })
    assert.ok(await page.isVisible('#done'), await page.innerText('#status'))
    assert.equal(await page.innerText('#signature'), 'room(code) → id')
    assert.deepEqual(await page.locator('#path b').allTextContents(), [
      'tickets.csv',
      'sections.tsv',
    ])
    assert.equal(await page.inputValue('#key'), '')
    await page.fill('#key', 'T83')
    await page.click('#run')
    await page.waitForSelector('#answer:not([hidden]),#feedback[data-error=true]')
    assert.equal(await page.textContent('#answer'), 'H82')
  })
  await assert.rejects(app.train(draft), /LABELS_PUBLISHED/)
  await assert.rejects(access(join(out, 'bundle/evidence')), { code: 'ENOENT' })
  await using(app.published.service, async ({ call }) =>
    assert.deepEqual(await call('room', { code: 'T72' }), { id: 'H19' }),
  )
})
test('source revision is pinned when the window opens. A changed file cannot be selected even if the examples still work', async (t) => {
  const root = await folder(t)
  const stock = join(root, 'rows.csv')
  const text = await readFile(route('tickets.csv'), 'utf8')
  await writeFile(stock, text)
  const app = await workspace({ out: join(root, 'user'), file: [stock] })
  await writeFile(stock, text.replace('tree-house', 'new-value'))
  await assert.rejects(
    app.train({
      name: 'area',
      input: 'ticket',
      output: 'section',
      rows: [
        ['T16', 'east-wing'],
        ['T27', 'river-side'],
        ['T38', 'ink-lane'],
        ['T50', 'star-park'],
      ].map(([key, value]) => ({ key, value })),
    }),
    /DISCOVER_DATASET_REQUIRED/,
  )
  assert.equal(app.published, undefined)
})
