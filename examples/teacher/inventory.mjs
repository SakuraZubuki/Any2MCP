import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { learned, saveTool } from '../../dist/capability.js'
import { teacherConfig } from '../../dist/trace/index.js'
import { withDesk } from '../../dist/trace/ui.js'
import { learnDataset } from '../../dist/dataset/index.js'
import { showHeadless } from '../../dist/show/index.js'
import { fixture } from '../show/app.mjs'
import { demonstrate } from '../show/demo.mjs'
import { using } from '../walkthrough/support.mjs'

// The same bindings, UI, stdio server and application as an interactive lesson.
// The driver supplies synthetic gestures. There is no mock tool or output.
async function teach(page, inspect) {
  const requests = []
  page.on('request', (r) => requests.push(r.url()))
  page.setDefaultTimeout(30000)
  const id = (key) => page.locator('#' + key)
  const fill = (key, v) => id(key).fill(v)
  const click = (key) => id(key).click()
  const choose = (key, ref) => id(key).selectOption(ref)
  await fill('input-key-0', 'sku')
  await inspect(page, 'start')
  for (const sku of ['A17', 'B38']) {
    await fill('input-value-0', sku)
    await click('begin')
    if (sku === 'A17') {
      await choose('tool', 'balances')
      await choose('arg-key', 'input.sku')
    }
    await click('step')
    if (sku === 'A17') {
      await id('output-key-0').waitFor()
      await choose('tool', 'available')
      await choose('arg-field1', 'step1.value_1')
      await choose('arg-field2', 'step1.value_2')
      await inspect(page, 'connect')
    }
    await id('arg-field2').waitFor()
    await click('step')
    await id('finish').waitFor()
    if (sku === 'A17') {
      await page.waitForFunction(
        () => document.getElementById('output-value-0')?.value === 'step2.result',
      )
      await fill('output-key-0', 'remaining')
    }
    await click('finish')
    await id('begin').waitFor()
  }
  await click('preview')
  await fill('name', 'free_stock')
  await fill('holdout-in-sku', 'C12')
  await fill('holdout-out-remaining', '39 件')
  await inspect(page, 'preview')
  await click('publish')
  await fill('run-in-sku', 'D64')
  await click('run')
  await page.getByText('52 件', { exact: true }).first().waitFor()
  await inspect(page, 'result')
  assert.deepEqual(requests, [])
}

export async function inventory(inspect = async () => {}) {
  const app = await fixture()
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-inventory-'))
  const tools = join(root, 'tools'),
    home = join(root, 'tasks'),
    data = join(root, 'balances.csv')
  try {
    const widget = await showHeadless(app.url, demonstrate)
    await saveTool(tools, learned({ name: 'available', ...widget }))
    await writeFile(
      data,
      'sku,stock,reserved\nA17,48,12\nB38,82,19\nC12,56,17\nD64,89,37\nE01,71,18\n',
      { mode: 0o600 },
    )
    const sheet = await learnDataset(data, 'balances', { key: 'sku' })
    await saveTool(tools, learned({ ...sheet, origin: 'file:dataset', path: '/balances' }))
    const cfg = await teacherConfig(tools, home, {
      allowOrigin: [app.origin],
      allowDataset: [data],
      allowWrite: [],
      confirmSamples: true,
    })
    await withDesk(cfg.mcpServers.any2mcp_teacher, true, (page) => teach(page, inspect))
    const read = async (f) => JSON.parse(await readFile(join(home, 'free_stock', f), 'utf8'))
    const report = await read('report.json')
    assert.equal(report.mode, 'team')
    assert.equal(report.verification.passed, 3)
    assert.equal(report.recording.recordedCalls, 4)
    assert.doesNotMatch(JSON.stringify(report), /A17|B38|C12|D64| 件/)
    const consumer = (await read('mcp.json')).mcpServers.any2mcp
    await using(consumer, async ({ call, request, client }) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ['free_stock'],
      )
      assert.deepEqual(await call('free_stock', { sku: 'E01' }), { remaining: '53 件' })
      app.page.html += '\n<!-- new revision -->'
      assert.equal((await request('free_stock', { sku: 'E01' })).isError, true)
    })
    return {
      selected: report.selected.map((t) => t.name),
      mode: report.mode,
      verification: report.verification,
      desk: '52 件',
      consumer: '53 件',
      changedPageRejected: true,
    }
  } finally {
    app.close()
    await rm(root, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await inventory(), null, 2))
