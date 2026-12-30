import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, appendFile } from 'node:fs/promises'
import { foundry } from '../site/app.mjs'
import { commands, verifyPlugin, using, lesson, records, consume } from './support.mjs'

const root = await mkdtemp(join(tmpdir(), 'any2mcp-handoffs-'))
const site = await foundry()
const { run, save, read } = commands(root)
try {
  site.pages['/parcels'] =
    '<html><head><meta charset="utf-8"></head><body><table><caption>Packages</caption><tr><th>SKU</th><th>Outbound</th><th>Grams</th><th>Returns</th><th>Backweight</th></tr>' +
    records
      .map((row) => '<tr>' + row.map((value) => '<td>' + value + '</td>').join('') + '</tr>')
      .join('') +
    '</table></body></html>'
  const listing = await run(
    'learn-site',
    site.origin + '/parcels',
    '--confirm-read',
    '--tools',
    'tools',
  )
  assert.equal(listing.files.length, 1)
  const flags = await verifyPlugin(root, run)
  const studio = (
    await run(
      'studio-config',
      '--tools',
      'tools',
      '--workspace',
      'tasks',
      '--allow-origin',
      site.origin,
      '--confirm-samples',
      ...flags,
    )
  ).mcpServers.any2mcp_studio
  const result = await using(studio, async ({ call, request }) => {
    const blind = await request('a2m_learn', {
      ...lesson,
      examples: lesson.examples.map(({ input, output }) => ({ input, output })),
    })
    assert.equal(blind.isError, true)
    assert.equal(blind.content[0].text, 'GENERATE_AMBIGUOUS')
    const trained = await call('a2m_learn', lesson)
    assert.equal(trained.mode, 'team')
    assert.equal(trained.verification.passed, 3)
    assert.deepEqual(
      trained.plan.steps.slice(1).map((s) => s.tool),
      ['delivery_zone', 'freight_cost'],
    )
    assert.equal(trained.search.observations.links, 2)
    return trained
  })
  await save('receipt.json', result)
  assert.doesNotMatch(JSON.stringify(result), /BOX-10|H-10|H-20/)
  const cfg = await read('tasks/' + result.config)
  const out = await consume(cfg)
  // Both aliases are removed when their reviewed service file changes.
  await appendFile(join(root, 'delivery.mjs'), '\n// changed\n')
  const service = cfg.mcpServers.any2mcp
  await assert.rejects(run('list', ...service.args.slice(2)), (e) =>
    String(e.stderr).includes('Each --only'),
  )
  await assert.rejects(
    using({ ...service, stderr: 'ignore' }, async ({ client }) => client.listTools()),
  )
  console.log(
    JSON.stringify(
      {
        noObservations: 'GENERATE_AMBIGUOUS',
        observations: result.search.observations,
        steps: result.plan.steps,
        verification: result.verification.passed,
        newParcels: out.length,
        changedServiceRejected: true,
      },
      null,
      2,
    ),
  )
} finally {
  site.close()
  await rm(root, { recursive: true, force: true })
}
