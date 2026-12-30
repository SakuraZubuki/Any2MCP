import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { learned, saveTool } from '../../dist/capability.js'
import { showHeadless } from '../../dist/show/index.js'
import { refresh } from '../../dist/generate/refresh.js'
import { fixture } from '../show/app.mjs'
import { demonstrate } from '../show/demo.mjs'
import { commands, using } from '../walkthrough/support.mjs'

const rows = [
  ['item1', 'held1', '48', '12'],
  ['item2', 'held2', '82', '19'],
  ['item3', 'held3', '56', '17'],
  ['item4', 'held4', '89', '37'],
  ['item5', 'held5', '71', '18'],
]
const sample = ([item, held, quantity, used]) => ({
  input: { item, held },
  output: { available: String(Number(quantity) - Number(used)) + ' 件' },
})
function move(html) {
  const lines = html.split('\n')
  for (const type of ['label', 'button', 'output']) {
    const i = lines.findIndex((l) => l.trim().startsWith('<' + type))
    assert.ok(i > 0 && lines[i + 1].trim().startsWith('<' + type))
    ;[lines[i], lines[i + 1]] = [lines[i + 1], lines[i]]
  }
  return lines
    .join('\n')
    .replace('[stock, held]', '[held, stock]')
    .replace('[sum, difference]', '[difference, sum]')
    .replace('[total, available]', '[available, total]')
}
export async function upgrade() {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-moving-'))
  const app = await fixture()
  const tools = join(root, 'tools')
  const data = join(root, 'counts.csv')
  const { run, read } = commands(root)
  try {
    const start = app.page.html
    const widget = learned({ name: 'calculate', ...(await showHeadless(app.url, demonstrate)) })
    await saveTool(tools, widget)
    await writeFile(
      data,
      'id,quantity\n' +
        rows.flatMap(([a, b, x, y]) => [a + ',' + x, b + ',' + y]).join('\n') +
        '\n',
      { mode: 0o600 },
    )
    await run('learn-dataset', 'counts.csv', '--name', 'counts', '--tools', 'tools')
    const args = [
      '--confirm-samples',
      '--allow-dataset',
      'counts.csv',
      '--allow-origin',
      app.origin,
    ]
    const config = await run(
      'teacher-config',
      '--tools',
      'tools',
      '--workspace',
      'tasks',
      '--keep-examples',
      ...args,
    )
    const task = await using(config.mcpServers.any2mcp_teacher, async ({ call }) => {
      for (const row of rows.slice(0, 2)) {
        const { input, output } = sample(row)
        await call('a2m_begin', { input })
        const lookup = async (key) =>
          (await call('a2m_step', { tool: 'counts', input: { key } })).output.value
        const { output: observed } = await call('a2m_step', {
          tool: 'calculate',
          input: { field1: await lookup(input.item), field2: await lookup(input.held) },
        })
        assert.equal(observed.result, output.available)
        await call('a2m_finish', { output: { available: observed.result } })
      }
      const { workflow } = await call('a2m_preview', {})
      assert.deepEqual(
        workflow.steps.map((s) => s.tool),
        ['counts', 'counts', 'calculate'],
      )
      return call('a2m_publish', { name: 'available_units', holdout: sample(rows[2]) })
    })
    const file = join(root, 'tasks', task.exampleFile)
    const bundle = join(root, 'tasks', task.name)
    const old = (await read('tasks/' + task.config)).mcpServers.any2mcp
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.deepEqual(
      (await read('tasks/' + task.exampleFile)).examples,
      rows.slice(0, 3).map(sample),
    )
    const policy = {
      allowDataset: [data],
      allowOrigin: [app.origin],
      allowWrite: [],
      pin: task.pin,
      confirmSamples: true,
      recorded: true,
    }
    const healthy = await refresh(file, bundle, policy)
    assert.equal(healthy.status, 'healthy')
    const candidate = join(root, 'updated')
    app.page.html = move(start)
    const drift = await refresh(file, bundle, policy)
    assert.equal(drift.status, 'drift')
    assert.deepEqual(drift.diagnosis.interrupted, ['step3'])
    assert.deepEqual(drift.impact[0].consumers, [
      { name: task.name, steps: ['step3'], outputs: ['available'] },
    ])
    await assert.rejects(refresh(file, bundle, policy, candidate), /REFRESH_CONFIRM_WIDGET/)
    const changed = app.page.html
    app.page.html = changed.replace(
      'Number(stock.value) - Number(held.value)',
      'Number(stock.value) + Number(held.value)',
    )
    await assert.rejects(
      refresh(file, bundle, { ...policy, confirmWidget: true }, candidate),
      /REFRESH_REVIEW_RESULT/,
    )
    assert.ok(!(await readdir(root)).includes('updated'))
    app.page.html = changed
    const fixed = await run(
      'refresh',
      'tasks/' + task.exampleFile,
      '--bundle',
      'tasks/' + task.name,
      '--recorded',
      '--pin',
      task.pin,
      '--confirm-widget',
      '--out',
      'updated',
      ...args,
    )
    assert.equal(fixed.status, 'refreshed')
    assert.notEqual(fixed.pin, task.pin)
    assert.equal(fixed.verification.passed, 3)
    assert.deepEqual(
      await read('updated/tools/counts.json'),
      await read('tasks/' + task.name + '/tools/counts.json'),
    )
    assert.deepEqual(
      await read('updated/' + task.name + '.json'),
      await read('tasks/' + task.name + '/' + task.name + '.json'),
    )
    const next = (await read('updated/tools/calculate.json')).contract.route
    assert.deepEqual(next, { fields: [1, 0], button: 0, output: 0 })
    assert.doesNotMatch(JSON.stringify(fixed), /item1|held1|36 件|库存数量/)
    await using(old, async ({ request }) =>
      assert.equal((await request(task.name, sample(rows[3]).input)).isError, true),
    )
    const fresh = (await read('updated/mcp.json')).mcpServers.any2mcp
    const test = async (config) =>
      using(config, async ({ call }) => {
        const output = []
        for (const row of rows.slice(3)) {
          const item = sample(row)
          const actual = await call(task.name, item.input)
          assert.deepEqual(actual, item.output)
          output.push(actual.available)
        }
        return output
      })
    const results = await test(fresh)
    app.page.html = start
    assert.deepEqual(await test(old), results)
    return {
      task: task.name,
      before: widget.contract.route,
      after: next,
      interrupted: drift.diagnosis.interrupted,
      relearned: fixed.maintenance.rounds[0].relearned,
      wrongFormulaRejected: true,
      verified: fixed.verification,
      results,
      oldRecovered: true,
    }
  } finally {
    app.close()
    await rm(root, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await upgrade(), null, 2))
