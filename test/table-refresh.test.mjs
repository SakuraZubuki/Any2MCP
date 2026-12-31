import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, writeFile, realpath, readFile, rm } from 'node:fs/promises'
import { refresh } from '../dist/generate/refresh.js'
import { generate } from '../dist/generate/index.js'
import { fixture } from '../examples/table-examples/app.mjs'
import { using } from '../examples/walkthrough/support.mjs'

test('inline table projection requires approvals, is bound to a caption and can relearn a reordered page', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'table-project-')))
  const app = await fixture()
  t.after(async () => {
    app.close()
    await rm(dir, { recursive: true, force: true })
  })
  const file = join(dir, 'task.json'),
    tools = join(dir, 'tools'),
    bundle = join(dir, 'bundle'),
    next = join(dir, 'candidate')
  const source = JSON.parse(
    await readFile(new URL('../examples/table-examples/samples.json', import.meta.url), 'utf8'),
  )
  const project = {
    version: 1,
    name: 'amount',
    maxSteps: 1,
    sources: [{ kind: 'table', url: app.url, name: 'offer', examples: source }],
    examples: [
      ['D40', '80'],
      ['A10', '42'],
      ['E50', '51'],
    ].map(([sku, cny]) => ({ input: { sku }, output: { cny } })),
  }
  await writeFile(file, JSON.stringify(project))
  const grants = {
    allowOrigin: [app.origin],
    allowWrite: [],
    confirmRead: true,
    confirmSamples: true,
  }
  for (const patch of [{ confirmRead: false }, { allowOrigin: [] }, { allowWrite: ['offer'] }]) {
    await assert.rejects(generate(file, tools, bundle, { ...grants, ...patch }), /GENERATE_/)
    assert.deepEqual(app.requests, [])
  }
  const report = await generate(file, tools, bundle, grants)
  assert.equal(report.verification.passed, 3)
  const options = { ...grants, pin: report.pin }
  const changed = app.page.html.replace(/<tr>[\s\S]*?<\/tr>/g, (row) => {
    const cells = row.match(/<t[hd]>[^<]*<\/t[hd]>/g)
    return cells?.length === 5 ? '<tr>' + cells.reverse().join('') + '</tr>' : row
  })
  app.page.html = changed
  const d = await refresh(file, bundle, options)
  assert.equal(d.status, 'drift')
  assert.deepEqual(d.diagnosis.interrupted, ['offer'])
  await assert.rejects(
    refresh(file, bundle, { ...options, confirmRead: false }, next),
    /CONFIRM_READ/,
  )
  app.page.html = changed.replace('现货报价', '新季度报价')
  await assert.rejects(refresh(file, bundle, options, next), /INTERFACE_CHANGED/)
  app.page.html = changed
  const result = await refresh(file, bundle, options, next)
  assert.notEqual(result.pin, report.pin)
  assert.equal(result.status, 'refreshed')
  assert.equal(result.verification.passed, 3)
  const service = JSON.parse(await readFile(join(next, 'mcp.json'), 'utf8')).mcpServers.any2mcp
  await using(service, async ({ call }) =>
    assert.deepEqual(await call('amount', { sku: 'B20' }), { cny: '63' }),
  )
  assert.doesNotMatch(JSON.stringify(result), /West|North|D40/)
})
